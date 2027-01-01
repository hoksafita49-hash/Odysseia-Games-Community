import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { OAuthTransaction, SessionWrite } from "@odysseia/core/server";

export const maxSessionSeconds = 7 * 24 * 3600;

export interface WebConfig {
  clientId: string;
  redirectUri: string;
  appOrigin: string;
  policyVersion: number;
  /** 普通准入的复核周期和最长期限，单位秒。0 秒有效期要求每次重新核验。 */
  qualificationRefreshSeconds?: number;
  qualificationMaxSeconds?: number;
  /** 登录绝对上限，同时受 Discord 实际授权期约束。 */
  sessionMaxSeconds?: number;
  rules: readonly { guildId: string; roleIds: readonly string[] }[];
  /** 仅本机回环测试可用，远程入口不接受开发者例外。 */
  developerId?: string;
  /** 仅允许指定回环地址使用 HTTP。 */
  loopback?: boolean;
}

export const random = () => randomBytes(32).toString("base64url");
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const inviteRef = (s: unknown): s is string =>
  typeof s === "string" && /^[a-zA-Z0-9_-]{22,128}$/.test(s);
export const opaque = (s: unknown): s is string =>
  typeof s === "string" && /^[a-zA-Z0-9_-]{43}$/.test(s);

// 关联数据区分授权事务与登录会话，防止不同用途或记录之间交换密文。
export const transactionData = (tx: Omit<OAuthTransaction, "verifierBox">) =>
  JSON.stringify([
    "oauth-1",
    tx.binding,
    tx.stateHash,
    tx.preSessionHash,
    tx.destination,
    tx.invitationRef ?? null,
    tx.expiresAt,
  ]);
export const sessionData = (binding: string, id: string, s: Omit<SessionWrite, "payloadBox">) =>
  JSON.stringify(["session-1", binding, id, s.sessionHash, s.idleUntil, s.expiresAt]);
export function secretBox(material: Uint8Array) {
  if (!(material instanceof Uint8Array) || material.byteLength !== 32)
    throw Error("认证密钥配置无效");
  const key = Buffer.from(material);
  function seal(text: string, aad: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  }
  function open(box: string, aad: string) {
    const data = Buffer.from(box, "base64url");
    if (data.length <= 28 || data.toString("base64url") !== box) throw Error("凭据不可用");
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  }
  return { seal, open };
}

// 仍为 32 字节不记名句柄。截止时间只区分新授权前已到期的残留值，绝不作为登录证明。
// 6 字节毫秒、12 字节随机数、14 字节认证码。密钥与载荷加密分离，按应用绑定。
export function sessionHandles(material: Uint8Array, binding: string) {
  const macKey = Buffer.from(hkdfSync("sha256", material, binding, "od-session-deadline-v1", 32));
  const tag = (header: Buffer) =>
    createHmac("sha256", macKey).update(header).digest().subarray(0, 14);
  function deadline(value: string) {
    const bytes = Buffer.from(value, "base64url");
    if (
      bytes.length !== 32 ||
      bytes.toString("base64url") !== value ||
      !timingSafeEqual(bytes.subarray(18), tag(bytes.subarray(0, 18)))
    )
      return null;
    return bytes.readUIntBE(0, 6);
  }
  return {
    create(idleUntil: number) {
      const header = randomBytes(18);
      header.writeUIntBE(idleUntil, 0, 6);
      return Buffer.concat([header, tag(header)]).toString("base64url");
    },
    // 仅判签发归属。旧摘要的显式注销仍须交存储追及同源后继。
    owns(value: string) {
      return deadline(value) !== null;
    },
    expiredAtStart(value: string, startedAt: number) {
      const expires = deadline(value);
      return expires !== null && expires <= startedAt;
    },
  };
}

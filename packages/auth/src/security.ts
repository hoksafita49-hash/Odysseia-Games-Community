import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebOAuthAdapter } from "@odysseia/core/server";
import { Denial } from "./discord.js";
import { opaque, random } from "./ports.js";

type Callback = Parameters<WebOAuthAdapter["complete"]>[0];
export const newPreSession = random;
/** 仅解析固定回调路由的原始查询，不能先转成会合并重复字段的对象。 */
export function parseCallback(query: URLSearchParams, preSession: string): Callback | null {
  for (const k of query.keys()) {
    if (
      !["code", "state", "iss", "error", "error_description"].includes(k) ||
      query.getAll(k).length !== 1
    )
      return null;
  }
  const state = query.get("state"),
    code = query.get("code");
  // URLSearchParams 已解码一次。发行方只作精确核验，不解析或规范化为地址。
  if (!opaque(preSession) || !opaque(state) || query.get("iss") !== "https://discord.com")
    return null;
  if (query.has("error")) {
    if (query.has("code") || query.get("error") !== "access_denied") return null;
    return { preSession, state, result: { cancelled: true } };
  }
  if (query.has("error_description") || !validCode(code)) return null;
  return { preSession, state, result: { code } };
}
export function validCode(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,2048}$/.test(value);
}

// 与服务器的 bootstrap 一致。签名密钥独立于会话加密密钥，预会话须先通过签名与时限检查。
export function csrfToken(preSession: string, key: Uint8Array) {
  if (!opaque(preSession) || key.byteLength !== 32) throw new Denial("UNAUTHORIZED");
  return createHmac("sha256", key).update(`csrf:${preSession}`).digest("base64url");
}
export function validWrite(
  expectedOrigin: string,
  origin: string | undefined,
  csrf: string | undefined,
  preSession: string,
  key: Uint8Array,
) {
  return (
    origin === expectedOrigin &&
    opaque(csrf) &&
    opaque(preSession) &&
    key.byteLength === 32 &&
    timingSafeEqual(Buffer.from(csrf), Buffer.from(csrfToken(preSession, key)))
  );
}

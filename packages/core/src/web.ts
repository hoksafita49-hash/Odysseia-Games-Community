import type { Destination } from "./index.js";
import type { AuthDecision, AuthDenial, SessionContext, WebOAuthAdapter } from "./server.js";

/** 仅供服务端。摘要统一为 SHA-256 小写十六进制，时间均为 Unix 毫秒。密文由认证模块加密并管理密钥。 */
export interface OAuthTransaction {
  /** 消费时由存储返回的事务发起序号，十进制正整数。不得采信浏览器或调用方插入的值。 */
  authorizationOrder?: string;
  stateHash: string;
  preSessionHash: string;
  verifierBox: string;
  binding: string;
  destination: Destination;
  invitationRef?: string;
  expiresAt: number;
}
export interface AccountSnapshot {
  accountId: string;
  authVersion: number;
  banned: boolean;
}
export interface SessionWrite {
  sessionHash: string;
  idleUntil: number;
  expiresAt: number;
  /** 短期身份与必要凭据的密文，不含明文令牌。 */
  payloadBox: string;
}
export interface StoredSession extends SessionContext, SessionWrite {
  /** 仅服务端使用。重签或续期沿用数据库中的同一行，独立登录各有一行。 */
  sessionId: string;
  discordId: string;
}
export interface AuthStore {
  insertTransaction(tx: OAuthTransaction): Promise<void>;
  consumeTransaction(stateHash: string, preSessionHash: string): Promise<OAuthTransaction | null>;
  account(discordId: string): Promise<AccountSnapshot | null>;
  /** 仅供服务端消费新授权事务、换码并核验本人及角色后调用一次，续期使用 rotate。
   * expected 是此次核验后的最新账户快照，null 表示当时账户不存在。版本冲突一律拒绝。
   * previousHash 必须命中未到期当前链。若链版本落后，仅允许相同账户以新授权替换。
   * 失败不可省略摘要重试，成功须保留原摘要的显式注销能力。
   */
  issue(input: {
    discordId: string;
    expected: AccountSnapshot | null;
    previousHash?: string;
    /** 仅传已消费且完整核验的本次事务序号。上游撤权后，须同户同版本且严格晚于撤权。 */
    authorizationOrder?: string;
    session: SessionWrite;
  }): Promise<"BANNED" | "SESSION_EXPIRED" | SessionContext>;
  read(sessionHash: string): Promise<StoredSession | null>;
  rotate(currentHash: string, next: SessionWrite): Promise<boolean>;
  /** 仅上游明确撤权时按当前摘要失效，清空凭据，保留至旧空闲截止的并发判据。 */
  revokeUpstream?(currentHash: string): Promise<boolean>;
  /** 显式注销返回实际删除的会话编号和当前摘要，无匹配时返回 null。 */
  revoke(sessionHash: string): Promise<Pick<StoredSession, "sessionId" | "sessionHash"> | null>;
}
export type CookieInstruction =
  { kind: "set"; value: string; expiresAt: number } | { kind: "clear" };
export type SessionReply = { decision: AuthDecision; cookie?: CookieInstruction };
export type FinishReply =
  | {
      decision: Extract<AuthDecision, { ok: true }>;
      cookie: Extract<CookieInstruction, { kind: "set" }>;
    }
  | { decision: AuthDenial; cookie?: { kind: "clear" } };
/** Web HTTP 使用专门的交接方法；保留原有 complete/session 供既有调用者。 */
export interface WebAuthBridge extends WebOAuthAdapter {
  finish(
    input: Parameters<WebOAuthAdapter["complete"]>[0] & {
      cookie: string | undefined;
      requestId: string;
    },
  ): Promise<FinishReply>;
  inspect(input: Parameters<WebOAuthAdapter["session"]>[0]): Promise<SessionReply>;
  logout(input: Parameters<WebOAuthAdapter["session"]>[0]): Promise<void>;
}

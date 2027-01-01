import { isId } from "./config.js";

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type Rest = ReturnType<typeof discordRest>;

export class Declined extends Error {}
// 仅表示 Discord 明确确认指定消息不存在，处理方式由调用者按消息用途决定。
export class RetryLater extends Declined {}
export class MemberNotFound extends Declined {}
export class MessageNotFound extends Declined {}
// 供用户服务区分永久配置拒绝和暂时断线。限流、网关重连仍沿用原退避。
export class BotConfigurationError extends Declined {
  readonly code = "BOT_CONFIG";
}

// 普通 REST 调用仍无成员写权限。小游戏结算入口仅能指定一个成员的昵称或限时禁言。
const adjustments = new WeakSet<object>();
export function applyGameEffect(
  rest: Rest,
  guild: string,
  user: string,
  value: string | null | Date,
) {
  if (
    !isId(guild) ||
    !isId(user) ||
    (typeof value === "string" && (!value.trim() || [...value].length > 32))
  )
    throw Error("无效的游戏效果");
  const body =
    value instanceof Date ? { communication_disabled_until: value.toISOString() } : { nick: value };
  adjustments.add(body);
  return rest("PATCH", "/guilds/" + guild + "/members/" + user, body);
}

export function discordRest(token: string, send: typeof fetch, stop: AbortSignal) {
  const blocked = new Map<string, number>();
  return async (
    method: "GET" | "PATCH" | "POST" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<unknown> => {
    const scope = path.split("/")[1];
    const callback = scope === "interactions";
    const webhook = callback || scope === "webhooks";
    const multipart = body instanceof FormData;
    if (scope === "applications") {
      const route = /^\/applications\/(\d+)\/guilds\/(\d+)\/commands(?:\/(\d+))?$/.exec(path);
      if (
        !route ||
        !isId(route[1]) ||
        !isId(route[2]) ||
        (route[3] !== undefined
          ? !isId(route[3]) || method !== "PATCH"
          : method !== "GET" && method !== "POST")
      )
        throw new Declined("只允许核对指定服指令或逐名更新。");
    }
    if (
      multipart &&
      !(
        (method === "POST" && /^\/channels\/\d+\/messages$/.test(path)) ||
        (method === "PATCH" && /^\/channels\/\d+\/messages\/\d+$/.test(path))
      )
    ) {
      throw Error("此路径不能上传附件。");
    }
    const guildRead =
      method === "GET" &&
      body === undefined &&
      /^\/guilds\/[1-9]\d{0,19}(?:\/members\/[1-9]\d{0,19})?$/.test(path);
    const direct =
      method === "POST" &&
      path === "/users/@me/channels" &&
      record(body) &&
      Object.keys(body).length === 1 &&
      isId(body.recipient_id);
    if (
      method === "DELETE" &&
      (!/^\/channels\/[1-9]\d{0,19}\/messages\/[1-9]\d{0,19}$/.test(path) || body !== undefined)
    )
      throw Error("只允许清理已绑定的消息。");
    if (
      !scope ||
      (!webhook &&
        !guildRead &&
        !(method === "PATCH" && scope === "guilds" && record(body) && adjustments.delete(body)) &&
        !direct &&
        scope !== "channels" &&
        scope !== "applications")
    ) {
      throw Error("Discord 路径不受支持。");
    }
    const until = Math.max(blocked.get("*") ?? 0, blocked.get(scope) ?? 0);
    if (until > performance.now()) throw new RetryLater("Discord 请求限流中。");
    try {
      const response = await send(`https://discord.com/api/v10${path}`, {
        method,
        headers: {
          ...(webhook ? {} : { Authorization: `Bot ${token}` }),
          // FormData 的边界与请求头均由 fetch 生成。
          ...(body === undefined || multipart ? {} : { "Content-Type": "application/json" }),
        },
        redirect: "error",
        signal: AbortSignal.any([stop, AbortSignal.timeout(callback ? 2500 : 8000)]),
        ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }),
      });
      if (response.status === 429) {
        const data: unknown = await response.json().catch(() => null);
        const global =
          response.headers.get("X-RateLimit-Global") === "true" ||
          (record(data) && data.global === true);
        const key = global ? "*" : scope;
        const wait = Math.max(
          Number(response.headers.get("Retry-After")) || 0,
          record(data) && typeof data.retry_after === "number" ? data.retry_after : 0,
        );
        blocked.set(key, Math.max(blocked.get(key) ?? 0, performance.now() + (wait || 1) * 1000));
      }
      if (
        response.status === 404 &&
        (method === "GET" || method === "DELETE" || method === "PATCH") &&
        /^\/channels\/\d+\/messages\/\d+$/.test(path)
      ) {
        const detail: unknown = await response.json().catch(() => null);
        if (record(detail) && detail.code === 10008) throw new MessageNotFound("原消息已不存在。");
      }
      if (response.status === 404 && guildRead && path.includes("/members/")) {
        const detail: unknown = await response.json().catch(() => null);
        if (record(detail) && detail.code === 10007) throw new MemberNotFound("成员已不在本服。");
      }
      if (!response.ok && !response.bodyUsed) await response.body?.cancel().catch(() => {});
      if (scope === "applications" && [400, 401, 403, 404].includes(response.status))
        throw new BotConfigurationError("请核对指定服与应用的指令权限。");
      if (response.status === 429) throw new RetryLater("Discord 已拒绝请求。");
      if ([400, 401, 403, 404].includes(response.status))
        throw new Declined("Discord 已拒绝请求。");
      if (!response.ok) throw Error();
      return response.status === 204 ? undefined : await response.json();
    } catch (error) {
      if (error instanceof Declined) throw error;
      // 请求地址含交互令牌，禁止把原始异常、响应或地址带到上层。
      throw Error("Discord 请求未能确认，请稍后再试。");
    }
  };
}

import { sha } from "./ports.js";

// Discord 的两种等待值均为秒。先排除无法构成安全期限的值，再取较晚者。
function delayMs(value: unknown, now: number) {
  if (typeof value !== "number" || !(value > 0)) return 0;
  const ms = Math.ceil(value * 1000);
  return Number.isSafeInteger(ms) && now + ms < 8.64e15 ? ms : 0;
}
function decimal(value: string | null) {
  return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : 0;
}

type Target = {
  actor: string;
  route: string;
  guild?: string;
};

export const memberRoute = "GET /users/@me/guilds/:guild/member";

// 每个应用实例一份。主体是实际请求的授权摘要，Basic 由全应用共享，Bearer 不按页面或席位拆分。
export function rateLimits(now: () => number, guilds: readonly string[]) {
  const deadlines = new Map<string, number>();
  // 仅有固定的请求方法与路由模板。桶不含主要资源，匹配时另加服务器。
  const buckets = new Map<string, string>();
  let sweepAt = Infinity;
  function extend(key: string, until: number) {
    const end = Math.max(until, deadlines.get(key) ?? 0);
    deadlines.set(key, end);
    sweepAt = Math.min(sweepAt, end);
  }
  function sweep() {
    const time = now();
    if (time >= sweepAt) {
      sweepAt = Infinity;
      for (const [key, end] of deadlines) {
        if (end <= time) deadlines.delete(key);
        else sweepAt = Math.min(sweepAt, end);
      }
    }
    return time;
  }
  function routes({ route, guild }: Target) {
    const major = guild ?? "-";
    const ids = [`route:${route}:${major}`];
    const bucket = buckets.get(route);
    if (bucket) ids.push(`bucket:${bucket}:${major}`);
    return ids;
  }
  function deadline(target: Target) {
    const { actor } = target;
    let end = deadlines.get(actor) ?? 0;
    if (target.guild) end = Math.max(end, deadlines.get(`check:${actor}`) ?? 0);
    for (const id of routes(target)) {
      end = Math.max(end, deadlines.get(`${actor}:${id}`) ?? 0, deadlines.get(id) ?? 0);
    }
    return end;
  }
  // 同一服的限制取最晚截止，多服取或，任一服可查即有机会完成核验。
  function firstAvailable(actor: string, candidates: readonly string[]) {
    let first = Infinity;
    for (const guild of candidates) {
      first = Math.min(first, deadline({ actor, route: memberRoute, guild }));
      if (!first) break;
    }
    return first;
  }
  function remaining(target: Target, fullCheck = false) {
    const time = sweep();
    let end = deadline(target);
    if (fullCheck && guilds.length) end = Math.max(end, firstAvailable(target.actor, guilds));
    return {
      seconds: Math.max(0, end - time) / 1000,
      local:
        !!target.guild && !deadlines.has(target.actor) && !deadlines.has(`check:${target.actor}`),
    };
  }
  function retryMembers(actor: string, blocked: readonly string[], remember: boolean) {
    const time = sweep();
    const end = firstAvailable(actor, blocked);
    // 其余服均明确不符时，重复完整核验也无法成功。原席只查本人，不受此等待影响。
    if (remember && end > time) extend(`check:${actor}`, end);
    return Math.max(0.001, (end - time) / 1000);
  }
  async function observe(target: Target, response: Response) {
    const headers = response.headers;
    const bucket = headers.get("x-ratelimit-bucket");
    if (bucket) buckets.set(target.route, sha(bucket));
    if (response.status !== 429) return;
    const time = now();
    const scope = headers.get("x-ratelimit-scope");
    const global = scope === "global" || headers.get("x-ratelimit-global") === "true";
    const ids = routes(target);
    const known = scope === "user" || scope === "shared";
    function block(wait: number, isGlobal: boolean, shared: boolean) {
      const until = time + wait;
      if (isGlobal) {
        extend(target.actor, until);
      } else {
        // 范围不明时按共享处理，限制相同路由或已知同桶及相同主要资源，不冻结无关路径。
        for (const id of ids) extend(shared ? id : `${target.actor}:${id}`, until);
      }
      if (target.guild && !isGlobal && !known) extend(`check:${target.actor}`, until);
    }
    // 先执行已知的等待指令。即使流式响应体延迟，也按接收响应头的时刻计时。
    const header = delayMs(decimal(headers.get("retry-after")), time);
    // 范围头缺失时先挡住当前授权，等正文确认是否为该主体的全局限制。
    if (header) block(header, global, scope === "shared");
    const body: unknown = await response.json().catch(() => null);
    const data = body && typeof body === "object" ? body : {};
    const wait = Math.max(header, delayMs("retry_after" in data ? data.retry_after : null, time));
    const isGlobal = global || ("global" in data && data.global === true);
    // 仅在两项重试提示都不可用时参考桶重置，仍未知则保守等待 30 秒，不自动重试。
    block(
      wait || delayMs(decimal(headers.get("x-ratelimit-reset-after")), time) || 30_000,
      isGlobal,
      scope !== "user",
    );
    return known && !isGlobal ? "local" : "stop";
  }
  return { remaining, observe, retryMembers };
}

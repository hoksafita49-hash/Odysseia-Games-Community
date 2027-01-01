// 仅在正式站装配。不得在预览分支配置 INTERNAL 绑定。
export const site = "https://games.example.invalid";
const callback = "/api/v1/auth/discord/callback";
const socket = "/socket.io/";
const reads = new Set(["/api/v1/session", callback]);
const entryChecks = new Set(["/api/v1/session", "/api/v1/auth/bootstrap", "/api/v1/auth/discord/begin"]);
const writes = new Set([
  "/api/v1/auth/bootstrap",
  "/api/v1/auth/discord/begin",
  "/api/v1/auth/logout",
  "/api/v1/invitations/locate",
  "/api/v1/invitations/restore",
]);
const safe = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

export function unavailable(status = 503) {
  return new Response(null, { status, headers: safe });
}

function callbackNavigation(headers) {
  const dest = headers.get("sec-fetch-dest");
  if (dest !== null) return dest === "document";
  // 旧浏览器只接受明确支持 HTML 的请求。q=0 表示不接受该类型。
  return (headers.get("accept") ?? "").split(",").some((range) => {
    const [type, ...params] = range.trim().toLowerCase().split(/\s*;\s*/);
    return type === "text/html" && params.every((param) => {
      const [name, value] = param.split(/\s*=\s*/);
      return name !== "q" || (Number(value) > 0 && Number(value) <= 1);
    });
  });
}

// 仅在已放行的顶层回调导航出错时显示。清掉地址栏参数，刷新只访问首页。
function callbackInterrupted() {
  const html = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>暂时无法确认登录 · Odysseia Games</title>
<script>history.replaceState(null,"","/")</script>
<style>*{box-sizing:border-box}
body{margin:0;padding:1.25rem;background:#f7f5ec;color:#153c34;display:grid;place-items:center;min-height:100vh;min-height:100svh;font:1rem/1.7 system-ui,sans-serif}
main{width:min(100%,26rem);text-align:center}
aside{margin:auto;display:grid;place-items:center;border:1px solid #b99656;outline:1px solid #b99656;outline-offset:4px;border-radius:50%;width:3rem;height:3rem;font:bold 1.65rem serif;color:#964329;background:#fff9e6;transform:rotate(-10deg)}
h1{margin:1.4rem 0 .65rem;font:700 clamp(1.35rem,6vw,1.85rem)/1.4 system-ui,sans-serif}
p{margin:.5rem auto;color:#466058;max-width:21em;text-wrap:pretty}
a{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:.65rem 2.5rem;margin-top:1rem;background:#13594c;border-radius:.8rem;color:white;font-weight:650;text-decoration:none}
a:hover{background:#104339}
a:focus-visible{outline:3px solid #984424;outline-offset:4px}
@media(max-height:420px){aside{display:none}h1{margin-top:0}}</style></head>
<body><main><aside aria-hidden="true">相</aside>
<h1>暂时无法确认登录</h1>
<p>游戏服务暂时不可用。请稍后返回首页，查看 Discord 登录状态。</p>
<p>如果你是受邀玩家，请重新打开原邀请。</p>
<a href="/">返回首页</a></main></body></html>`;
  return new Response(html, { status: 503, headers: {
    ...safe,
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "content-security-policy": [
      "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
      "script-src 'sha256-4yQlCA6sut83myo/n+J0YG9sdFWm5qA32W2S+0f011U='",
      "style-src 'sha256-NVEXuAH+5oF0tGKvedxFVGi4W9EwP7SaeYqsZmixOdY='",
    ].join("; "),
  } });
}

// API 仅放行项目已实现的方法。顶层 OAuth 回调由本机核 state、预会话及签发者。
export function accepted(request) {
  const url = new URL(request.url);
  const { pathname, searchParams: query } = url;
  const origin = request.headers.get("origin");
  const upgrade = request.headers.get("upgrade");
  if (url.origin !== site || url.username || url.password || url.hash) return false;
  if (pathname === socket) {
    return request.method === "GET" && origin === site &&
      upgrade?.toLowerCase() === "websocket" && query.get("EIO") === "4" &&
      query.get("transport") === "websocket" && (query.size === 2 ||
        (query.size === 3 && /^[a-zA-Z0-9_-]{1,64}$/.test(query.get("t") ?? "")));
  }
  if (upgrade !== null || (pathname !== callback && url.search)) return false;
  if (request.method === "POST") return writes.has(pathname) && origin === site;
  return request.method === "GET" && reads.has(pathname) &&
    (pathname === callback || origin === null || origin === site);
}

function followsPolicy(line) {
  const parts = line.toLowerCase().split(";").map((item) => item.trim());
  return /^od_(session|notice|pre)=/.test(parts[0]) &&
    ["httponly", "secure", "path=/", "samesite=lax"].every((flag) => parts.includes(flag)) &&
    !parts.some((p) => /^domain\s*=/.test(p));
}

async function limitedBody(request) {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(16384);
  let used = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return used ? bytes.subarray(0, used) : undefined;
    if (used + value.length > bytes.length) {
      void reader.cancel().catch(() => {});
      return null;
    }
    bytes.set(value, used);
    used += value.length;
  }
}

function outgoing(request) {
  const headers = new Headers();
  for (const key of ["origin", "content-type", "x-csrf-token", "x-invitation-ref", "upgrade"]) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  const cookies = (request.headers.get("cookie") ?? "").split(";")
    .map((item) => item.trim()).filter((item) => /^od_(pre|notice|session)=/.test(item));
  if (cookies.length) headers.set("cookie", cookies.join("; "));
  return headers;
}

function filtered(response, url) {
  if (url.pathname === socket)
    return response.status === 101 && response.webSocket ? response : unavailable();
  const headers = new Headers(safe);
  if (url.pathname === callback) {
    const location = response.headers.get("location");
    if (response.status !== 303 || ![site + "/", site + "/invite"].includes(location))
      return unavailable();
    headers.set("location", location);
  } else {
    if ((response.status >= 300 && response.status < 400) ||
        !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? ""))
      return unavailable();
    for (const key of ["content-type", "x-session-checked", "retry-after", "x-request-id"]) {
      const value = response.headers.get(key);
      if (value !== null) headers.set(key, value);
    }
  }
  const lines = response.headers.getSetCookie?.() ?? response.headers.getAll("Set-Cookie");
  for (const line of lines) {
    if (!followsPolicy(line)) return unavailable();
    headers.append("set-cookie", line);
  }
  return new Response(url.pathname === callback ? null : response.body, {
    status: response.status, headers,
  });
}

export default {
  async fetch(request, env) {
    let onFailure = unavailable;
    try {
      const url = new URL(request.url);
      if (!/^\/(?:api|socket\.io)(?:\/|$)/.test(url.pathname)) return env.ASSETS.fetch(request);
      if (!accepted(request)) return unavailable(403);
      if (url.pathname === callback && callbackNavigation(request.headers))
        onFailure = callbackInterrupted;
      if (env.COMMUNITY_OPEN !== "approved") {
        const closed = onFailure();
        // 只标记未转发的身份检查。邀请受理、退出和任何上游错误沿用原语义。
        if (entryChecks.has(url.pathname)) closed.headers.set("X-Odysseia-Community", "closed");
        return closed;
      }
      if (!env.INTERNAL) return onFailure();
      if (request.headers.has("content-encoding")) return unavailable(415);
      const body = await limitedBody(request);
      if (body === null) return unavailable(413);
      if (body && !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? ""))
        return unavailable(415);
      const clean = new Request(request.url, {
        method: request.method, headers: outgoing(request), body, redirect: "manual",
      });
      const response = filtered(await env.INTERNAL.fetch(clean), url);
      if (url.pathname === callback && response.status === 503) return onFailure();
      return response;
    } catch {
      // 断网、绑定缺失或回调不合约时，不回显 URL、身份或上游错误。
      return onFailure();
    }
  },
};

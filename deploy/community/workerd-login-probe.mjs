// 仅 workerd test 的合成浏览器。授权链接只在内存解析，不发给外部提供方。
const site = "https://games.example.invalid";
const callback = "/api/v1/auth/discord/callback";
const invite = "/api/v1/invitations/";
const scenarioStatus = new Map([
  ["home", 200],
  ["invite", 200],
  ["nonmember", 403],
  ["role", 403],
]);

function check(ok, step) {
  if (!ok) throw Error(step);
}

async function login(env, chess = false, locator) {
  const status = scenarioStatus.get(env.CASE);
  check(status, "场景");
  const invited = env.CASE === "invite";
  if (chess) check(invited ? /^[\w-]{22,128}$/.test(locator) : env.CASE === "home", "象棋入口");
  const jar = new Map();
  let csrf;
  let ref;
  async function visit(path, expected, codes, method = "POST", data, reference) {
    const headers = new Headers();
    if (jar.size) headers.set("Cookie", [...jar.values()].join("; "));
    if (method === "POST") {
      headers.set("Origin", site);
      if (csrf) headers.set("X-CSRF-Token", csrf);
    }
    if (reference) headers.set("X-Invitation-Ref", reference);
    if (data) headers.set("Content-Type", "application/json");
    const response = await env.PAGES.fetch(
      new Request(site + path, {
        method,
        headers,
        redirect: "manual",
        body: data ? JSON.stringify(data) : undefined,
      }),
    );
    // 只用常量标记失败位置，不在错误中拼接动态路径、头或响应。
    check(
      response.status === expected && response.headers.get("cache-control") === "no-store",
      path.startsWith(callback) ? "回调" : path,
    );
    const lines = response.headers.getSetCookie?.() ?? response.headers.getAll("Set-Cookie");
    const names = [];
    for (const line of lines) {
      const [pair, ...flags] = line.split(/;\s*/);
      const [name, value] = pair.split("=");
      const opts = flags.map((f) => f.toLowerCase());
      check(
        ["secure", "httponly", "samesite=lax", "path=/"].every((f) => opts.includes(f)) &&
          !opts.some((f) => f.startsWith("domain=")),
        "Cookie 属性",
      );
      names.push(name);
      if (value) jar.set(name, pair);
      else jar.delete(name);
    }
    check(names.sort().join(",") === codes, "Cookie 数量或名称");
    if (expected === 303) {
      check(response.headers.get("location") === site + (invited ? "/invite" : "/"), "落点");
      check((await response.text()) === "", "回调内容");
      return;
    }
    const result = await response.json();
    check(result.ok === (expected === 200), "响应类型");
    return result;
  }
  async function bootstrap() {
    const pre = await visit("/api/v1/auth/bootstrap", 200, "od_pre");
    check(pre.restoreWithSession && /^[\w-]{43}$/.test(pre.csrfToken), "预会话");
    csrf = pre.csrfToken;
  }
  const restore = (code, reference) =>
    visit(invite + "restore", code, "", "POST", undefined, reference);
  await bootstrap();
  if (invited) {
    const located = await visit(invite + "locate", 200, "", "POST", {
      version: 1,
      locator: chess ? locator : "a".repeat(43),
    });
    ref = located.invitationRef;
    check(/^[\w-]{43}$/.test(ref), "邀请定位");
    check((await restore(401, ref)).error.code === "UNAUTHORIZED", "登录前保留邀请");
  }
  const begin = await visit(
    "/api/v1/auth/discord/begin",
    200,
    "od_notice",
    "POST",
    { version: 1, destination: invited ? "invite" : "home" },
    ref,
  );
  const auth = new URL(begin.authorizationUrl);
  const state = auth.searchParams.get("state");
  check(
    auth.origin + auth.pathname === "https://discord.com/oauth2/authorize" &&
      auth.searchParams.get("redirect_uri") === site + callback &&
      /^[\w-]{43}$/.test(state) &&
      (!ref || !auth.href.includes(ref)),
    "授权参数",
  );
  const code = chess ? (invited ? "sample-guest" : "sample-host") : "sample-code";
  const query = new URLSearchParams({ code, state, iss: "https://discord.com" });
  await visit(
    callback + "?" + query,
    303,
    status === 200 ? "od_notice,od_session" : "od_notice",
    "GET",
  );
  const seat = chess && invited;
  const current = await visit(
    "/api/v1/session",
    status,
    seat ? "od_pre" : "",
    "GET",
    undefined,
    seat ? "seat" : undefined,
  );
  let intent = current.invitationIntent;
  check(seat ? /^[\w-]{43}$/.test(intent) : intent === undefined, "查座绑定");
  if (status === 200) {
    check(
      current.user.displayName === (chess ? (invited ? "棋友" : "棋主") : "隔离玩家") &&
        current.user.avatarUrl === null &&
        jar.has("od_session"),
      "合成会员",
    );
  } else {
    check(
      !jar.has("od_session") &&
        current.error.code === "ROLE_REQUIRED",
      "身份拒绝",
    );
  }
  async function join() {
    await bootstrap();
    const proof = intent ? `${ref}.${intent}` : ref;
    await restore(200, proof);
    check((await restore(403, proof)).error.code === "ROOM_UNAVAILABLE", "邀请只受理一次");
    intent = undefined;
  }
  async function logout() {
    await visit("/api/v1/auth/logout", 200, "od_notice,od_pre,od_session");
    check(jar.size === 0, "退出清理");
  }
  if (!chess) {
    if (invited) await join();
    return logout();
  }
  // 每个合成浏览器仅保有自己的临时数据，经当前站点主动发起连接。
  return {
    join,
    logout,
    async open() {
      await bootstrap();
      const response = await env.PAGES.fetch(site + "/socket.io/?EIO=4&transport=websocket", {
        redirect: "manual",
        headers: { Origin: site, Cookie: [...jar.values()].join("; "), Upgrade: "websocket" },
      });
      check(response.status === 101 && response.webSocket, "象棋连接");
      return {
        channel: response.webSocket,
        handshake: JSON.stringify({ csrfToken: csrf, invitationIntent: intent }),
      };
    },
  };
}

export function chessLogin(pages, locator) {
  return login({ PAGES: pages, CASE: locator === undefined ? "home" : "invite" }, true, locator);
}

export default {
  async test(_ctx, env) {
    await login(env);
    return true;
  },
};

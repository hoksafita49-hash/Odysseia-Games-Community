import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { webPaths as api } from "../../packages/core/src/index.ts";
import pages, { site } from "./pages/_worker.js";
import origin from "./origin.js";

const ws = "/socket.io/?EIO=4&transport=websocket";
const connect = { headers: { origin: site, upgrade: "websocket" } };
const post = { method: "POST", headers: { origin: site } };
const flags = "; Path=/; HttpOnly; Secure; SameSite=Lax";
function lab(reply = () => Response.json({ ok: true })) {
  const sent = [];
  const GAME = { async fetch(request) { sent.push(request); return reply(); } };
  const env = {
    COMMUNITY_OPEN: "approved",
    INTERNAL: { fetch: request => origin.fetch(request, { GAME }) },
  };
  const entry = (path, init, overrides) =>
    pages.fetch(new Request(site + path, init), { ...env, ...overrides });
  return { sent, env, entry };
}

test("未开测、预览域和任一缺失绑定均不回源", async () => {
  const { entry, sent, env } = lab();
  for (const overrides of [{ COMMUNITY_OPEN: undefined }, { INTERNAL: undefined },
    { INTERNAL: { fetch: request => origin.fetch(request, {}) } }])
    assert.equal((await entry(api.session, {}, overrides)).status, 503);
  for (const alt of ["https://other.games.example.invalid", "http://games.example.invalid"]) {
    const response = await pages.fetch(new Request(alt + api.session), env);
    assert.equal(response.status, 403);
  }
  assert.equal(sent.length, 0);
});

test("入口主动关闭才给身份检查停服标记，转发失败和上游同名头不能代替", async () => {
  const marker = "x-odysseia-community";
  const { entry, sent } = lab(() => Response.json({}, { status: 503, headers: { [marker]: "closed" } }));
  const closed = { COMMUNITY_OPEN: undefined };
  for (const path of Object.values(api)) {
    const init = [api.session, api.callback].includes(path) ? {} : post;
    const res = await entry(path, init, closed);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(await res.text(), "");
    assert.equal(res.headers.get(marker), [api.session, api.bootstrap, api.begin].includes(path) ? "closed" : null);
  }
  for (const res of [
    await entry(ws, connect, closed),
    await entry(api.session, post, closed),
    await entry(api.session, {}, { INTERNAL: undefined }),
    await entry(api.session, {}, { INTERNAL: { fetch() { throw Error("中断"); } } }),
  ]) assert.equal(res.headers.get(marker), null);
  assert.equal(sent.length, 0);
  assert.equal((await entry(api.session)).headers.get(marker), null);
  assert.equal(sent.length, 1);
});

test("仅七条接口及约定方法，静态请求和管理路径不送到隧道", async () => {
  const { entry, sent } = lab();
  for (const path of Object.values(api)) {
    const read = [api.session, api.callback].includes(path);
    assert.equal((await entry(path, read ? post : {})).status, 403);
    if (path !== api.callback) assert.equal((await entry(path, read ? {} : post)).status, 200);
  }
  assert.equal(sent.length, 6);
  for (const path of ["/api/v1/admin", "/api", api.session + "?route=/ready", "/socket.io/"])
    assert.equal((await entry(path)).status, 403);
  for (const path of ["/", "/invite", "/ready", "/health", "/assets/game.js"])
    assert.equal((await entry(path, {}, { ASSETS: { fetch: () => new Response("static") } })).status, 200);
  assert.equal(sent.length, 6);
});

test("同源、预会话及邀请引用按需转发，写入限长且去除无关头", async () => {
  const { entry, sent } = lab();
  const headers = { origin: site, "content-type": "application/json", "x-csrf-token": "sample",
    "x-invitation-ref": "example", "x-forwarded-for": "test", authorization: "unused",
    cookie: "other=skip; od_pre=sample; od_session=example" };
  assert.equal((await entry(api.begin, { ...post, headers, body: "{}" })).status, 200);
  const [request] = sent;
  assert.equal(request.url, "http://127.0.0.1:3061" + api.begin);
  assert.equal(request.redirect, "manual");
  assert.equal(await request.text(), "{}");
  assert.equal(request.headers.get("cookie"), "od_pre=sample; od_session=example");
  for (const key of ["origin", "x-csrf-token", "x-invitation-ref"])
    assert.equal(request.headers.get(key), headers[key]);
  for (const key of ["authorization", "x-forwarded-for"]) assert.equal(request.headers.has(key), false);
  assert.equal((await entry(api.begin, { ...post, headers: {} })).status, 403);
  assert.equal((await entry(api.begin, { ...post, body: "text" })).status, 415);
  assert.equal((await entry(api.begin, { ...post, headers, body: "x".repeat(16385) })).status, 413);
  assert.equal(sent.length, 1);
});

test("Discord 回调保留原始查询和两份独立 Cookie，只返回固定站点", async () => {
  const path = api.callback + "?state=sample&code=sample&iss=https%3A%2F%2Fdiscord.com";
  const { entry, sent } = lab(() => new Response(null, { status: 303, headers: [
    ["location", site + "/invite"], ["set-cookie", "od_session=sample" + flags],
    ["set-cookie", "od_notice=" + flags + "; Max-Age=0"],
  ] }));
  const response = await entry(path);
  assert.equal(sent[0].url, "http://127.0.0.1:3061" + path);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), site + "/invite");
  assert.equal(response.headers.getSetCookie().length, 2);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await lab(() => Response.redirect("https://example.invalid",303)).entry(path)).status, 503);
  for (const cookie of ["od_session=sample", "od_pre=sample" + flags + "; Domain=example.invalid"])
    assert.equal((await lab(() => Response.json({}, {headers:{"set-cookie":cookie}})).entry(api.session)).status,503);
});

test("Discord 返回途中停服或中断，浏览器能安全返回首页且不重发回调", async () => {
  const path = api.callback + "?state=sample-state&code=sample-code";
  const page = { headers: { accept: "text/html,application/xhtml+xml", "sec-fetch-dest": "document" } };
  const good = () => new Response(null, { status: 303, headers: { location: site + "/" } });
  for (const [reply, overrides, calls] of [
    [good, { COMMUNITY_OPEN: undefined }, 0],
    [good, { INTERNAL: undefined }, 0],
    [good, { INTERNAL: { fetch() { throw Error("sample-binding"); } } }, 0],
    [() => { throw Error("sample-origin"); }, {}, 1],
    [() => Response.redirect("https://example.invalid/sample-location", 303), {}, 1],
    [() => new Response(null, { status: 303, headers: {
      location: site + "/", "set-cookie": "od_pre=sample-cookie",
    } }), {}, 1],
  ]) {
    const { entry, sent } = lab(reply);
    const res = await entry(path, page, overrides);
    assert.equal(sent.length, calls);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.has("location"), false);
    assert.equal(res.headers.has("set-cookie"), false);
    const html = await res.text();
    assert.match(html, /暂时无法确认登录/);
    assert.match(html, /href="\/">返回首页/);
    assert.doesNotMatch(html, /sample-|example\.invalid|http-equiv|<form|<img|src=|fetch\(/i);
    assert.doesNotMatch(JSON.stringify([...res.headers]), /sample-|example\.invalid/);
    const script = html.match(/<script>(.*?)<\/script>/s)?.[1];
    assert.equal(script, 'history.replaceState(null,"","/")');
    const csp = res.headers.get("content-security-policy");
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    const css = html.match(/<style>(.*?)<\/style>/s)?.[1];
    for (const [type, code] of [["script", script], ["style", css]]) {
      const digest = createHash("sha256").update(code).digest("base64");
      assert.ok(csp.split("; ").includes(type + "-src 'sha256-" + digest + "'"));
    }
  }
  const { entry, sent } = lab(good);
  const success = await entry(path, page);
  assert.equal(success.status, 303);
  assert.equal(success.headers.get("location"), site + "/");
  assert.equal(await success.text(), "");
  const closed = { COMMUNITY_OPEN: undefined };
  const legacy = await entry(path, { headers: { accept: "text/html,application/xhtml+xml" } }, closed);
  assert.equal(legacy.status, 503);
  assert.match(await legacy.text(), /返回首页/);
  const low = await entry(path, { headers: { accept: "application/json, text/html; q=0.2" } }, closed);
  assert.match(await low.text(), /返回首页/);
  for (const [route, init, status] of [
    [path, { headers: { accept: "application/json, text/html; q=0.000, */*" } }, 503],
    [path, { headers: { accept: "text/html;q=0" } }, 503],
    [path, { headers: { ...page.headers, "sec-fetch-dest": "empty" } }, 503],
    [path, { headers: { ...page.headers, "sec-fetch-dest": "iframe" } }, 503],
    [path, post, 403], [path, {}, 503], [api.session, page, 503], [ws, connect, 503],
  ]) {
    const res = await entry(route, init, closed);
    assert.equal(res.status, status);
    assert.equal(await res.text(), "");
  }
  assert.equal(sent.length, 1);
});

test("Socket.IO 仅限同源 WebSocket 握手，双层转发保留升级响应", async () => {
  const upgrade = { status: 101, webSocket: {} };
  const { entry, sent } = lab(() => upgrade);
  for (const path of [ws, ws + "&t=abc123"]) assert.equal(await entry(path, connect), upgrade);
  assert.equal(sent[0].headers.get("upgrade"), "websocket");
  for (const path of [ws + "&EIO=4", ws + "&other=1", "/socket.io/?EIO=4&transport=polling"])
    assert.equal((await entry(path, connect)).status, 403);
  assert.equal((await entry(ws, {headers:{upgrade:"websocket"}})).status,403);
  assert.equal((await entry(api.session, connect)).status,403);
  assert.equal(sent.length,2);
  assert.equal((await lab().entry(ws,connect)).status,503);
});

test("源站不可用不暴露错误，页面兜底不冒充认证成功", async () => {
  for (const reply of [() => { throw Error("sample"); }, () => new Response("<html>")]) {
    const response = await lab(reply).entry(api.session);
    assert.equal(response.status,503);
    assert.equal(await response.text(),"");
  }
});

// 只模拟进入 Pages 前已有的外层身份信息。两次绑定均在内存中，未连接远程认证服务。
test("外层身份不进内部绑定和游戏服务，关闭时两层均零调用", async () => {
  const outside = {
    "CF-Access-Jwt-Assertion": "external",
    "CF-Access-Authenticated-User-Email": "example@outside.invalid",
    "CF-Access-Client-Id": "external",
    "CF-Access-Client-Secret": "external",
    authorization: "Bearer external",
    "proxy-authorization": "Bearer external",
    "x-forwarded-user": "external",
  };
  const callback = api.callback + "?state=fixture&code=fixture";
  const pre = "od_pre=pre";
  const session = pre + "; od_session=game";
  const csrf = { origin: site, "x-csrf-token": "csrf" };
  const proof = { ...csrf, "x-invitation-ref": "invitation" };
  const locator = JSON.stringify({ version: 1, locator: "a".repeat(43) });
  const located = { version: 1, requestId: "fixture", ok: true, invitationRef: "b".repeat(43) };
  const cleared = ["od_session", "od_notice", "od_pre"].map(name => name + "=" + flags + "; Max-Age=0");
  const begin = JSON.stringify({ version: 1, destination: "invite" });
  const routes = [
    [api.bootstrap, "POST", { origin: site }],
    [api.begin, "POST", { ...proof, cookie: pre, "content-type": "application/json" }, begin],
    [callback, "GET", { cookie: pre }],
    [api.session, "GET", { cookie: session + "; od_notice=notice" }],
    [api.logout, "POST", { ...csrf, cookie: session }],
    [api.locate, "POST", { ...csrf, cookie: pre, "content-type": "application/json" }, locator],
    [api.restore, "POST", { ...proof, cookie: session }],
    [ws, "GET", { ...connect.headers, cookie: session }],
  ];
  const paths = routes.map(([path]) => path.split("?")[0]);
  assert.deepEqual(paths.sort(), [...Object.values(api), "/socket.io/"].sort());
  for (const [path, method, keep, body] of routes) {
    const { entry, env, sent } = lab(() => {
      if (path === ws) return { status: 101, webSocket: {} };
      if (path === callback) return Response.redirect(site + "/invite", 303);
      if (path === api.locate) return Response.json(located);
      if (path === api.logout)
        return Response.json({ ok: true }, { headers: cleared.map(line => ["set-cookie", line]) });
      if (path === api.bootstrap)
        return Response.json({ ok: true, csrfToken: "csrf" }, { headers: { "set-cookie": pre + flags } });
      return Response.json({ ok: true });
    });
    const first = [];
    const INTERNAL = {
      fetch(request) {
        first.push(request.clone());
        return env.INTERNAL.fetch(request);
      },
    };
    const cookie = ["CF_Authorization=external", keep.cookie, "CF_Binding=external",
      "cf_clearance=external", "od_external=external"].filter(Boolean).join("; ");
    const init = { method, body, headers: { ...outside, ...keep, cookie } };
    const closed = await entry(path, init, { INTERNAL, COMMUNITY_OPEN: "closed" });
    assert.equal(closed.status, 503);
    assert.equal(first.length + sent.length, 0);

    const response = await entry(path, init, { INTERNAL });
    assert.equal(response.status, path === ws ? 101 : path === callback ? 303 : 200);
    if (path === api.bootstrap) {
      assert.deepEqual(response.headers.getSetCookie(), [pre + flags]);
      assert.equal((await response.json()).csrfToken, csrf["x-csrf-token"]);
    } else if (path === api.logout) {
      assert.deepEqual(response.headers.getSetCookie(), cleared);
    } else if (path === api.locate) {
      assert.deepEqual(await response.json(), located);
      assert.deepEqual(response.headers.getSetCookie(), []);
    }
    for (const [calls, base] of [[first, site], [sent, "http://127.0.0.1:3061"]]) {
      assert.equal(calls.length, 1);
      const [request] = calls;
      assert.equal(request.method, method);
      assert.equal(request.redirect, "manual");
      assert.ok(request.url === base + path);
      assert.deepEqual([...request.headers.keys()], Object.keys(keep).sort());
      for (const [key, value] of Object.entries(keep)) assert.ok(request.headers.get(key) === value);
      assert.equal(await request.text(), body ?? "");
    }
  }
});

test("外部认证跳转或 HTML 不能作为本人会话，也不下发游戏 Cookie", async () => {
  const user = { displayName: "合成席位", avatarUrl: null };
  const session = { version: 1, requestId: "fixture", ok: true, user, returnTo: "/" };
  const headers = { "set-cookie": "od_session=outside" + flags, "x-session-checked": "1" };
  for (const reply of [
    () => Response.json(session, {
      status: 302, headers: { ...headers, location: "https://login.invalid/" },
    }),
    () => new Response("<html>外部认证</html>", {
      headers: { ...headers, "content-type": "text/html" },
    }),
  ]) {
    const { entry, sent } = lab(reply);
    const response = await entry(api.session);
    assert.equal(sent.length, 1);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    for (const key of ["location", "set-cookie", "x-session-checked", "x-odysseia-community"])
      assert.equal(response.headers.has(key), false);
    assert.equal(await response.text(), "");
  }
});

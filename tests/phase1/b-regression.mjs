import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { webPaths as path } from "@odysseia/core";
import { authorize, fixture, random } from "./b-fixture.mjs";
import { site } from "./loopback.mjs";

const lab = await fixture();
const { client, state, advance, present } = lab;
const checks = [];
function check(name, run) {
  checks.push({ name, run });
}
async function signed() {
  const user = await client();
  await user.login();
  state.calls = [];
  return user;
}
function limited(value, scope = "global", body = {}) {
  const headers = { "x-ratelimit-scope": scope };
  if (value !== undefined) headers["retry-after"] = String(value);
  return Response.json(body, { status: 429, headers });
}
function waitValue(res) {
  const value = res.headers()["retry-after"];
  return value === undefined ? -1 : Number(value);
}
check("B1 长等待", async () => {
  const user = await signed();
  state.respond = () => limited(120);
  const rows = [];
  for (const ms of [0, 1000, 30000, 60000, 29000]) {
    advance(ms);
    const res = await user.session();
    rows.push([res.status(), waitValue(res), state.calls.length]);
    state.respond = null;
  }
  console.log("B1 状态/等待秒/累计读取", JSON.stringify(rows));
  assert.deepEqual(rows, [
    [429, 120, 1],
    [429, 119, 1],
    [429, 89, 1],
    [429, 29, 1],
    [200, -1, 4],
  ]);
});
check("B2 并发重放", async () => {
  const user = await signed();
  const { ref, locator } = await user.locate();
  assert.ok(await present(locator));
  const replies = await Promise.all(Array.from({ length: 16 }, () => user.restore(ref)));
  console.log("B2 并发16 尝试/命中/读取", state.attempts, state.hits, state.calls.length);
  assert.equal(state.hits, 1);
  assert.ok(!(await present(locator)));
  for (const reply of [...replies, await user.restore(ref)]) assert.equal(reply.status(), 403);
  assert.equal(state.hits, 1);
});
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor();
const action = (page) => page.locator("button.action");
const invite = (locator) => `${site}/invite#locator=${locator}`;
async function start(page, locator) {
  await page.goto(locator ? invite(locator) : site);
  await heading(page, locator ? "接受房间邀请" : "欢迎入席");
  await action(page).tap();
  await page.waitForURL(`${authorize}**`);
}
check("B2 乙服回跳", async () => {
  const user = await client(),
    page = await user.ctx.newPage(),
    locator = random();
  await start(page, locator);
  assert.ok(await present(locator));
  const reads = [];
  page.on("request", (req) => {
    const u = new URL(req.url());
    if ([path.session, path.restore].includes(u.pathname)) reads.push(u.pathname);
  });
  await page.goto(user.callback(page.url()));
  await heading(page, "邀请不可用或无权加入");
  console.log(
    "B2 回调后 本人/恢复/换码/总读取/命中",
    reads.filter((x) => x === path.session).length,
    reads.filter((x) => x === path.restore).length,
    state.exchanges,
    state.calls.length,
    state.hits,
  );
  const after = state.calls.map((c) => c.index);
  assert.equal(state.hits, 1);
  assert.ok(!(await present(locator)));
  await action(page).tap();
  await heading(page, "已登录");
  assert.equal(page.url(), `${site}/`);
  assert.deepEqual(reads, [path.restore, path.session]);
  assert.deepEqual(after, [0, 1, 2, 0, 1, 2]);
});
for (const current of [true, false]) {
  check(current ? "B3 当前邀请取消" : "B3 旧取消后新邀请", async () => {
    const user = await client(),
      page = await user.ctx.newPage();
    await start(page, current ? random() : null);
    await page.goto(user.callback(page.url(), true));
    await heading(page, "已取消授权");
    if (!current) await page.goto(invite(random()));
    await page.locator("button.action:not(:disabled)").waitFor();
    const cancel = (await page.locator("h1").innerText()) === "已取消授权";
    console.log("B3 显示取消/换码/命中", Number(cancel), state.exchanges, state.hits);
    await heading(page, current ? "已取消授权" : "接受房间邀请");
    assert.equal(
      (await action(page).innerText()).trim(),
      current ? "重新授权" : "使用 Discord 登录",
    );
    assert.equal(user.views(), 1);
    assert.equal(state.exchanges, 0);
  });
}

for (const [name, header, body, ms] of [
  ["短整秒", 2, {}, 2000],
  ["小数", 1.25, {}, 1250],
  ["仅正文", undefined, { retry_after: 2.4 }, 2400],
  ["异常", "NaN", {}, 30000],
  ["头短正文长", 1, { retry_after: 3.5 }, 3500],
  ["负数", -3, {}, 30000],
  ["缺失", undefined, {}, 30000],
]) {
  check(`B1 ${name}`, async () => {
    const user = await signed();
    state.respond = () => limited(header, "global", body);
    const start = await user.session();
    state.respond = null;
    advance(ms - 1);
    const last = await user.session();
    advance(1);
    const end = await user.session();
    console.log(
      "B1",
      name,
      "初始/末秒/恢复/读取",
      waitValue(start),
      waitValue(last),
      end.status(),
      state.calls.length,
    );
    assert.deepEqual(
      [
        start.status(),
        waitValue(start),
        last.status(),
        waitValue(last),
        end.status(),
        state.calls.length,
      ],
      [429, Math.ceil(ms / 1000), 429, 1, 200, 4],
    );
  });
}
for (const scope of ["user", "shared", "global", "unknown"]) {
  check(`B1 范围 ${scope}`, async () => {
    const a = await signed(),
      b = await signed();
    state.respond = () => limited(2, scope);
    const first = await a.session();
    state.respond = null;
    const repeat = await a.session(),
      other = await b.session();
    const count = (user) => state.calls.filter((c) => c.id === user.id).length;
    console.log("B1", scope, "甲乙读取/乙状态", count(a), count(b), other.status());
    assert.equal(first.status(), 429);
    assert.equal(repeat.status(), 429);
    assert.equal(count(a), 1);
    assert.equal(other.status(), ["user", "global"].includes(scope) ? 200 : 429);
    assert.equal(count(b), ["user", "global"].includes(scope) ? 3 : 0);
    advance(2000);
    assert.equal((await a.session()).status(), 200);
    assert.equal((await b.session()).status(), 200);
  });
}
for (const first of [3, 8]) {
  check(`B1 乱序先到${first}`, async () => {
    const a = await signed(),
      b = await signed();
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    let n = 0;
    state.respond = () => gates[n++].promise;
    const pending = [a.session(), b.session()];
    let responses;
    try {
      for (let i = 0; i < 100 && n < 2; i++) await delay(15);
      assert.equal(n, 2);
      gates[1].resolve(limited(first, "shared"));
      const fastest = await Promise.race(pending);
      advance(1000);
      gates[0].resolve(limited(11 - first, "shared"));
      responses = await Promise.all(pending);
      assert.equal(fastest.status(), 429);
    } finally {
      for (const gate of gates) gate.resolve(limited(1));
      await Promise.allSettled(pending);
    }
    state.respond = null;
    assert.ok(responses.every((r) => r.status() === 429));
    const mid = await a.session();
    advance(first === 8 ? 7000 : 8000);
    const recovered = await b.session();
    console.log(
      "B1 乱序",
      first,
      "剩余/恢复/读取",
      waitValue(mid),
      recovered.status(),
      state.calls.length,
    );
    assert.deepEqual(
      [mid.status(), waitValue(mid), recovered.status(), state.calls.length],
      [429, first === 8 ? 7 : 8, 200, 5],
    );
  });
}

async function terminal(res) {
  const { requestId, ...body } = await res.json();
  const headers = res.headers();
  assert.equal(res.status(), 403);
  assert.equal(body.error.code, "ROOM_UNAVAILABLE");
  assert.ok(requestId && headers["x-request-id"] === requestId);
  assert.equal(headers["cache-control"], "no-store");
  delete headers["x-request-id"];
  delete headers.date;
  return { body, headers };
}
check("B2 绑定、过期和统一反馈", async () => {
  const user = await signed(),
    other = await signed();
  const a = await user.locate(),
    b = await user.locate(),
    c = await other.locate();
  const refused = await user.restore(a.ref, random());
  assert.equal(refused.status(), 401);
  assert.equal(refused.headers()["x-session-checked"], undefined);
  assert.equal(state.calls.length, 0);
  const bad = await other.begin(a.ref);
  assert.equal(bad.status(), 403);
  const unknown = await terminal(await user.restore(random()));
  assert.deepEqual(await terminal(await other.restore(a.ref)), unknown);
  assert.equal(state.hits, 0);
  assert.ok(await present(a.locator));
  await lab.expire(b.locator);
  await delay(30);
  assert.ok(!(await present(b.locator)));
  assert.deepEqual(await terminal(await user.restore(b.ref)), unknown);
  assert.deepEqual(await terminal(await user.restore(a.ref)), unknown);
  assert.deepEqual(await terminal(await user.restore(a.ref)), unknown);
  assert.ok(!(await present(a.locator)) && (await present(c.locator)));
  assert.equal(state.hits, 1);
});
check("B2 未登录与错误预会话", async () => {
  const a = await client(),
    b = await client();
  const { ref, locator } = await a.locate();
  for (const user of [a, b]) {
    const res = await user.restore(ref);
    assert.equal(res.status(), 401);
    assert.equal(res.headers()["x-session-checked"], "1");
  }
  assert.equal((await b.begin(ref)).status(), 403);
  await a.login(ref);
  assert.ok(await present(locator));
  assert.equal(state.hits, 0);
  await terminal(await a.restore(ref));
  assert.equal(state.hits, 1);
});
for (const mode of ["撤组", "封禁"]) {
  check(`B2 ${mode}`, async () => {
    const user = await signed(),
      { ref, locator } = await user.locate();
    const unknown = await terminal(await user.restore(random()));
    if (mode === "封禁") await user.ban();
    else state.revoked = true;
    const res = await user.restore(ref);
    if (mode === "封禁" && res.status() === 401) {
      assert.equal((await res.json()).error.code, "SESSION_EXPIRED");
      assert.equal(res.headers()["x-session-checked"], "1");
    } else assert.deepEqual(await terminal(res), unknown);
    assert.equal(state.hits, 0);
    assert.ok(await present(locator));
    const session = await user.session();
    assert.equal(session.status(), mode === "封禁" ? 401 : 403);
    assert.equal(
      (await session.json()).error.code,
      mode === "封禁" ? "SESSION_EXPIRED" : "ROLE_REQUIRED",
    );
  });
}
for (const mode of ["限流", "超时", "服务异常", "读库失败", "缓存未发出", "消费后故障"]) {
  check(`B2 ${mode}`, async () => {
    const user = await signed(),
      { ref, locator } = await user.locate();
    if (mode === "限流") state.respond = () => limited(1.25);
    if (mode === "超时")
      state.respond = () => {
        throw new DOMException("超时", "TimeoutError");
      };
    if (mode === "服务异常") state.respond = () => new Response(null, { status: 503 });
    if (mode === "读库失败") state.fault = "read";
    if (mode === "缓存未发出") state.fault = "before";
    const consumed = mode === "消费后故障";
    if (consumed) state.fault = "after";
    const res = await user.restore(ref);
    const hits = state.hits,
      retained = await present(locator);
    state.fault = null;
    state.respond = null;
    advance(1600);
    const again = await user.restore(ref);
    console.log(
      "B2",
      mode,
      "状态/初次命中/保留/重试后总命中",
      res.status(),
      hits,
      Number(retained),
      state.hits,
    );
    assert.equal(hits, Number(consumed));
    assert.equal(retained, !consumed);
    assert.equal(state.hits, 1);
    await terminal(again);
    assert.equal(res.status(), consumed ? 500 : mode === "限流" ? 429 : 503);
    assert.equal(
      (await res.json()).error.code,
      consumed ? "INTERNAL" : mode === "限流" ? "RATE_LIMITED" : "AUTH_UNAVAILABLE",
    );
    if (mode === "限流") assert.equal(waitValue(res), 2);
  });
}

const held = (page) =>
  page.evaluate(
    () => JSON.parse(sessionStorage.getItem("odysseia.web.invitation") ?? "null")?.ref ?? null,
  );
const visibility = (page, hidden) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
const double = (page) =>
  action(page).evaluate((button) => {
    button.click();
    button.click();
  });
function watch(page) {
  const trace = { refs: [], locates: 0, sessions: 0, begins: 0 };
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === path.restore) trace.refs.push(req.headers()["x-invitation-ref"]);
    if (url.pathname === path.locate) trace.locates++;
    if (url.pathname === path.session) trace.sessions++;
    if (url.pathname === path.begin) trace.begins++;
  });
  return trace;
}
check("B1 双页后台和通知", async () => {
  const user = await signed();
  const a = await user.ctx.newPage(),
    b = await user.ctx.newPage();
  await user.ctx.clock.install();
  state.respond = () => limited(120);
  await a.goto(site);
  await heading(a, "请求过于频繁");
  state.respond = null;
  await b.goto(site);
  await heading(b, "请求过于频繁");
  for (const p of [a, b]) {
    await p.bringToFront();
    await double(p);
    assert.ok(await action(p).isDisabled());
  }
  await visibility(a, true);
  advance(91000);
  await user.ctx.clock.fastForward(91000);
  await b.evaluate(() => {
    const channel = new BroadcastChannel("odysseia.session.v1");
    channel.postMessage("recheck");
    channel.postMessage("invalidate");
    channel.close();
  });
  await visibility(a, false);
  await heading(a, "请求过于频繁");
  const seconds = Number((await action(a).innerText()).match(/\d+/)?.[0]);
  assert.ok(seconds >= 27 && seconds <= 29);
  assert.equal(state.calls.length, 1);
  advance(30000);
  await user.ctx.clock.fastForward(30000);
  await a.locator("button.action:enabled").waitFor();
  assert.equal(user.views(), 0);
  assert.equal(state.calls.length, 1);
  await double(a);
  await heading(a, "已登录");
  console.log("B1 双页恢复 上游读取/自动授权", state.calls.length, user.views());
  assert.equal(user.views(), 0);
  assert.ok([4, 7].includes(state.calls.length));
});
for (const mode of ["限流", "不可用"]) {
  check(`B2 页面重试 ${mode}`, async () => {
    const user = await signed(),
      page = await user.ctx.newPage(),
      locator = random();
    const trace = watch(page);
    await user.ctx.clock.install();
    state.respond = () => (mode === "限流" ? limited(8) : new Response(null, { status: 503 }));
    await page.goto(invite(locator));
    await heading(page, mode === "限流" ? "请求过于频繁" : "暂时无法核验");
    const ref = await held(page);
    assert.ok(ref && trace.refs[0] === ref && (await present(locator)));
    assert.equal(state.hits, 0);
    state.respond = null;
    await visibility(page, true);
    advance(9000);
    await user.ctx.clock.fastForward(9000);
    await visibility(page, false);
    await page.locator("button.action:enabled").waitFor();
    assert.equal(trace.refs.length, 1);
    await double(page);
    await heading(page, "邀请不可用或无权加入");
    console.log("B2", mode, "定位/恢复/命中", trace.locates, trace.refs.length, state.hits);
    assert.ok(trace.refs.length === 2 && trace.refs[1] === ref);
    assert.equal(trace.locates, 1);
    assert.equal(trace.sessions, 0);
    assert.equal(trace.begins, 0);
    assert.equal(state.hits, 1);
    assert.equal(await held(page), null);
    assert.ok(!(await present(locator)));
  });
}
for (const fault of ["after", "once", "drop", "partial", 429, 503]) {
  check(`B2 结果未知 ${fault}`, async () => {
    const user = await signed(),
      page = await user.ctx.newPage(),
      locator = random();
    const trace = watch(page);
    // 区分应用调用、Chromium 网络层重送、服务端消费和 Redis 的真实命中。
    await page.addInitScript((url) => {
      const send = window.fetch;
      window.restoreCalls = 0;
      window.fetch = (...args) => {
        if (new URL(args[0].url ?? args[0], location.href).pathname === url) window.restoreCalls++;
        return send(...args);
      };
    }, path.restore);
    // 每个浏览器请求事件单独编号，区分同一事件的传输重送与应用重放。
    let sequence = 0;
    if (fault === "once" || fault === "drop") {
      await page.route(site + path.restore, (route) =>
        route.continue({
          headers: { ...route.request().headers(), "x-qa-attempt": String(++sequence) },
        }),
      );
    }
    state.fault = fault;
    await page.goto(invite(locator));
    await page.locator("button.action:enabled").waitFor();
    assert.equal(state.hits, 1);
    assert.equal(await held(page), null);
    assert.ok(!(await present(locator)));
    const settled = state.wire;
    state.fault = null;
    await visibility(page, true);
    await visibility(page, false);
    await page.locator("button.action:enabled").waitFor();
    await action(page).tap();
    await page.locator("button.action:enabled").waitFor();
    assert.equal(trace.locates, 1);
    assert.equal(trace.refs.length, 1);
    assert.equal(trace.begins, 0);
    const calls = await page.evaluate(() => window.restoreCalls);
    console.log(
      "B2",
      fault,
      "应用/请求事件/代理/尝试/命中",
      calls,
      trace.refs.length,
      state.wire,
      state.attempts,
      state.hits,
    );
    assert.equal(calls, 1);
    assert.equal(state.wire, state.attempts);
    assert.equal(state.wire, settled);
    if (fault === "once" || fault === "drop") {
      assert.equal(sequence, 1);
      assert.ok(settled >= 1);
      assert.deepEqual(state.deliveries, Array(settled).fill("1"));
      // 只丢首个响应时，后续如有传输重送就能收到明确拒绝。持续断链时不预设连接池大小。
      if (fault === "once") assert.ok(settled <= 2);
    } else assert.equal(state.wire, 1);
    assert.equal(state.hits, 1);
    await terminal(await user.restore(trace.refs[0]));
    assert.equal(state.hits, 1);
  });
}
check("B3 同页替换", async () => {
  const user = await signed(),
    page = await user.ctx.newPage(),
    old = random(),
    next = random();
  const trace = watch(page);
  state.respond = () => new Response(null, { status: 503 });
  await page.goto(invite(old));
  await heading(page, "暂时无法核验");
  assert.ok(await held(page));
  state.respond = null;
  await page.goto(invite(next));
  await heading(page, "邀请不可用或无权加入");
  assert.ok((await present(old)) && !(await present(next)));
  assert.ok(trace.refs.length === 2 && trace.refs[0] !== trace.refs[1]);
  assert.equal(state.hits, 1);
  assert.equal(await held(page), null);
});
check("B1 乙服成员限流与共享范围", async () => {
  const a = await signed(),
    b = await signed();
  const { ref, locator } = await a.locate();
  state.respond = (_id, index) => (index === 2 ? limited(120, "shared") : null);
  const first = await a.restore(ref);
  state.respond = null;
  advance(31000);
  const again = await a.restore(ref),
    other = await b.session();
  const calls = (user) => state.calls.filter((c) => c.id === user.id).map((c) => c.index);
  console.log(
    "B1 乙服共享 甲乙读取/剩余/命中",
    calls(a).length,
    calls(b).length,
    waitValue(again),
    state.hits,
  );
  assert.ok(await present(locator));
  assert.deepEqual(calls(a), [0, 1, 2]);
  assert.deepEqual(
    [first.status(), again.status(), other.status(), waitValue(again), state.hits],
    [429, 429, 429, 89, 0],
  );
  advance(89000);
  await terminal(await a.restore(ref));
  assert.equal(state.hits, 1);
  assert.equal((await b.session()).status(), 200);
});
check("B1 双页并发同会话", async () => {
  const user = await signed();
  const tabs = await Promise.all([user.ctx.newPage(), user.ctx.newPage()]);
  await Promise.all(
    tabs.map(async (page) => {
      await page.route(`${site}/probe`, (r) =>
        r.fulfill({ contentType: "text/html", body: "<title>同一会话</title>" }),
      );
      await page.goto(`${site}/probe`);
    }),
  );
  const gate = Promise.withResolvers();
  state.reads = 0;
  state.respond = async (_id, index) => {
    if (index === 0) await gate.promise;
  };
  const pending = Promise.all(
    tabs.map((p) => p.evaluate(async (url) => (await fetch(url)).status, path.session)),
  );
  try {
    for (let i = 0; i < 100 && state.reads < 2; i++) await delay(15);
    assert.equal(state.reads, 2);
    await delay(40);
  } finally {
    gate.resolve();
  }
  assert.deepEqual(await pending, [200, 200]);
  console.log(
    "B1 双页并发 资料/甲服/乙服",
    ...[0, 1, 2].map((i) => state.calls.filter((c) => c.index === i).length),
  );
  assert.deepEqual(
    state.calls.map((c) => c.index),
    [0, 1, 2],
  );
  assert.equal(state.exchanges, 1);
});
let failures = 0;
try {
  for (const { name, run } of checks) {
    try {
      await run();
      console.log(name, "通过");
    } catch (error) {
      failures++;
      // 禁止输出异常正文，Playwright 通常会附带 URL 和 Cookie。
      const location = error.stack?.match(/b-(?:regression|fixture)\.mjs:\d+:\d+/g);
      console.log(name, "失败", location?.join(" ") ?? "无行号");
    } finally {
      await lab.reset();
    }
  }
} finally {
  await lab.close();
}
if (failures) process.exitCode = 1;
else console.log("B 专项通过", checks.length);

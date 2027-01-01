import assert from "node:assert/strict";
import { webPaths } from "@odysseia/core";

const cancelled = { code: "CANCELLED", status: 400 };
const limited = (wait) => ({ code: "RATE_LIMITED", status: 429, wait });
const hasRef = (p) => p.evaluate(() => sessionStorage.getItem("odysseia.web.invitation") !== null);
const resume = (p) =>
  p.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
const action = (p) => p.locator(".action");
const title = (p) => p.locator("h1").innerText();

export async function checkRecovery({ open, origin, heading, button, shot, self, guest, invite }) {
  const results = {};
  {
    const { p, state, events } = await open(390, 844);
    const now = Date.UTC(2030, 0, 1);
    await p.clock.setFixedTime(now);
    state.session = limited("120");
    await p.goto(origin);
    await heading(p, "请求过于频繁");
    await button(p, "120 秒后重试").waitFor();
    await shot(p, "b1-wait");
    await p.clock.setFixedTime(now + 90700);
    await resume(p);
    await button(p, "30 秒后重试").waitFor();
    await p.reload();
    await button(p, "30 秒后重试").waitFor();
    await p.clock.setFixedTime(now + 119999);
    await resume(p);
    assert.equal(await button(p, "1 秒后重试").isDisabled(), true);
    await p.clock.setFixedTime(now + 121000);
    state.session = guest;
    await resume(p);
    await p.waitForFunction(() => !document.querySelector(".action").disabled);
    results.恢复后本人请求数 = events.length;
    state.session = limited("2.1");
    await action(p).evaluate((el) => {
      el.click();
      el.click();
    });
    await button(p, "3 秒后重试").waitFor();
    assert.equal(events.length, 2);
    await p.clock.setFixedTime(now + 124000);
    await resume(p);
    state.session = "network";
    await button(p, "重新核验").tap();
    await heading(p, "暂时无法核验");
    state.session = self;
    await button(p, "重试").tap();
    await heading(p, "已登录");
    assert.deepEqual(events, Array(4).fill(webPaths.session));
    await p.close();
  }
  {
    const { p, state, events } = await open(844, 390);
    state.target = "invite";
    await p.goto(origin + invite);
    await button(p, "使用 Discord 登录").tap();
    await p.getByText("隔离的授权端点").waitFor();
    state.session = { ...self, returnTo: "/invite" };
    state.bootstrap = "network";
    await p.goto(`${origin}invite`);
    await heading(p, "暂时无法核验");
    results.恢复前置失败保留引用 = await hasRef(p);
    assert.equal(events.filter((v) => v === webPaths.restore).length, 0);
    state.bootstrap = undefined;
    state.combined = true;
    await button(p, "重试").tap();
    await heading(p, "邀请不可用或无权加入");
    assert.equal(await hasRef(p), false);
    assert.equal(events.filter((v) => v === webPaths.locate).length, 1);
    await p.close();
  }
  {
    const { p, state } = await open(1440, 900);
    state.session = cancelled;
    await p.goto(origin);
    await heading(p, "已取消授权");
    await p.goto(origin + invite);
    await action(p).waitFor({ state: "visible" });
    await p.waitForFunction(() => !document.querySelector(".action").disabled);
    results.取消后新邀请 = await title(p);
    await shot(p, "b3-new");
    await p.goto(`${origin}invite#locator=${"B".repeat(22)}`);
    state.locator = "B".repeat(22);
    await heading(p, "接受房间邀请");
    state.target = "invite";
    await button(p, "使用 Discord 登录").click();
    await p.getByText("隔离的授权端点").waitFor();
    await p.goto(origin);
    await heading(p, "已取消授权");
    await button(p, "重新授权").waitFor();
    assert.equal(await hasRef(p), false);
    await shot(p, "b3-cancel");
    await p.reload();
    await heading(p, "已取消授权");
    for (const fragment of ["", "#locator=bad"]) {
      await p.goto(`${origin}invite${fragment}`);
      await heading(p, "已取消授权");
    }
    for (const [code, name] of [
      ["BANNED", "账号已被封禁"],
      ["ROLE_REQUIRED", "暂未获得资格"],
    ]) {
      state.session = { code, status: 403 };
      await p.goto(origin + invite);
      await heading(p, name);
    }
    await p.close();
  }
  {
    const { p, state, events } = await open(844, 390);
    state.combined = true;
    state.restore = { ...guest, checked: true };
    state.target = "invite";
    await p.goto(origin + invite);
    await heading(p, "接受房间邀请");
    assert.deepEqual(events, [webPaths.bootstrap, webPaths.locate, webPaths.restore]);
    await button(p, "使用 Discord 登录").tap();
    await p.getByText("隔离的授权端点").waitFor();
    state.restore = { code: "AUTH_UNAVAILABLE", status: 503 };
    await p.goto(`${origin}invite`);
    await heading(p, "暂时无法核验");
    await shot(p, "b2-retry");
    assert.equal(await hasRef(p), true);
    const n = events.length;
    await resume(p);
    await p.reload();
    await heading(p, "暂时无法核验");
    assert.equal(events.length, n);
    state.restore = limited("120.1");
    // 以当前时刻为起点，避免让已有的十分钟引用在换钟时过期。
    const start = await p.evaluate(() => Date.now());
    await p.clock.setFixedTime(start);
    await button(p, "重试").tap();
    await button(p, "121 秒后重试").waitFor();
    assert.equal(await hasRef(p), true);
    await p.clock.setFixedTime(start + 121000);
    await resume(p);
    state.restore = "network";
    await button(p, "重新核验").tap();
    await heading(p, "邀请不可用或无权加入");
    assert.equal(await hasRef(p), false);
    await resume(p);
    assert.deepEqual(events.slice(n), [
      webPaths.bootstrap,
      webPaths.restore,
      webPaths.bootstrap,
      webPaths.restore,
    ]);
    assert.equal(events.includes(webPaths.session), false);
    assert.equal(events.filter((v) => v === webPaths.locate).length, 1);
    state.session = self;
    await p.reload();
    await heading(p, "邀请不可用或无权加入");
    await button(p, "返回大厅").tap();
    await heading(p, "已登录");
    assert.deepEqual(events.slice(n + 4), [webPaths.session, webPaths.session]);
    await p.close();
  }
  {
    const { p, state, events } = await open(320, 568);
    await p.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new Error("存储禁用");
        },
      });
      Object.defineProperty(window, "BroadcastChannel", { value: undefined });
    });
    state.combined = true;
    state.session = cancelled;
    state.restore = { ...guest, checked: true };
    await p.goto(origin + invite);
    await heading(p, "接受房间邀请");
    await button(p, "取消邀请").tap();
    await heading(p, "已取消授权");
    assert.deepEqual(events, [
      webPaths.bootstrap,
      webPaths.locate,
      webPaths.restore,
      webPaths.session,
    ]);
    await p.close();
  }
  {
    const { p, state, events } = await open(1440, 900);
    const now = Date.UTC(2030, 0, 1);
    await p.clock.setFixedTime(now);
    const slow = Promise.withResolvers();
    state.sequence = [{ ...limited("2"), hold: slow.promise }, limited("120")];
    const started = p.waitForRequest((req) => new URL(req.url()).pathname === webPaths.session);
    await p.goto(origin);
    await started;
    await resume(p);
    await button(p, "120 秒后重试").waitFor();
    const done = p.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === webPaths.session && res.headers()["retry-after"] === "2",
    );
    slow.resolve();
    await done;
    await resume(p);
    await button(p, "120 秒后重试").waitFor();
    assert.equal(events.length, 2);
    await p.close();
  }
  console.log("B 类复验", results);
  assert.deepEqual(results, {
    恢复后本人请求数: 1,
    恢复前置失败保留引用: true,
    取消后新邀请: "接受房间邀请",
  });
}

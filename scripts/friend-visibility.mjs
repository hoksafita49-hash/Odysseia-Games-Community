// 仅供 friend-four.mjs 的合成身份、隔离回环和同版网页使用。
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { webPaths } from "@odysseia/core";
import { rematch } from "../tests/free-v2-00/rematch.mjs";
import { checkFreeV2, isolatedSite } from "../tests/free-v2-03/rooms.mjs";
import { checkRotation } from "../tests/free-v2-03/rotation.mjs";
import { finish } from "../tests/free-v2-08/finish.mjs";

const board = (page) => page.locator(".club.playing");

// App.vue 只在离开牌桌的身份流程中挂载 .page-shell。即使同一帧插入又移除也记录。
function watchIdentity() {
  const selector = ".page-shell";
  let shown = !!document.querySelector(selector);
  const collect = (records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches(selector) || node.querySelector(selector)))
          shown = true;
      }
    }
  };
  const observer = new MutationObserver(collect);
  observer.observe(document, { childList: true, subtree: true });
  return () => {
    collect(observer.takeRecords());
    observer.disconnect();
    return shown || !!document.querySelector(selector);
  };
}

async function guardIdentity(page) {
  const finish = await page.evaluateHandle(watchIdentity);
  return async () => {
    const shown = await finish.evaluate((stop) => stop());
    await finish.dispose();
    assert.equal(shown, false, "中途出现身份页");
  };
}

async function checkClock(page) {
  const active = board(page).locator(".xv-player.current time");
  const parts = /^(\d+):([0-5]\d)$/.exec((await active.innerText()).trim());
  assert(parts);
  return Number(parts[1]) * 60 + Number(parts[2]);
}

async function network(ctx, step) {
  const [desktop, phone] = ctx.pages;
  assert(ctx.isTouchPage(phone));
  const unchanged = ctx.checkpoint();
  const away = board(desktop).locator(".xv-top .v-offline .v-away");
  const position = (page) => board(page).getByText("2 手 h9 → g7", { exact: true });
  const verify = async () => {
    await away.waitFor({ state: "hidden" });
    await position(phone).waitFor();
    await position(desktop).waitFor();
    assert(Math.abs((await checkClock(desktop)) - (await checkClock(phone))) <= 1);
    unchanged();
  };
  let grants = 0;
  const count = (req) => {
    const url = new URL(req.url());
    if (url.hostname === "discord.com" || url.pathname === webPaths.begin) grants++;
  };
  phone.on("request", count);
  try {
    step("模拟手机短断，不能跳转登录页或离开原桌");
    const verifyIdentity = await guardIdentity(phone);
    try {
      await phone.context().setOffline(true);
      await away.waitFor();
      await delay(1800);
      assert(await away.isVisible());
      assert(!(await phone.locator(".page-shell").isVisible()));
      assert(await position(phone).isVisible());
      unchanged();
    } finally {
      await phone.context().setOffline(false);
    }
    step("模拟手机恢复连线，原局双钟与操作数一致");
    await verify();
    await verifyIdentity();
    step("模拟手机页面重载，自动回到第二手");
    await phone.reload();
    await verify();
    for (const notify of ctx.six ? [true, false] : []) {
      step(notify ? "重载时断网，联网后自动回原席" : "重载首读丢包，没有联网通知也能自动回原席");
      const endpoint = new URL(webPaths.session, phone.url()).href;
      let reads = 0;
      const track = (req) => {
        if (req.url() === endpoint) reads++;
      };
      phone.on("request", track);
      try {
        await phone.route(endpoint, (route) => route.abort("internetdisconnected"), { times: 1 });
        await phone.reload();
        await phone.getByRole("heading", { name: "连接暂时中断" }).waitFor();
        if (notify) {
          await phone.context().setOffline(true);
          await phone.context().setOffline(false);
        }
        await verify();
        assert.equal(reads, 2, "只应自动补读一次会话");
      } finally {
        phone.off("request", track);
      }
    }
    assert.equal(grants, 0);
  } finally {
    phone.off("request", count);
  }
  step("换页后续局至自然终局");
  const result = await finish(ctx);
  assert(result.plies === 23 && result.winner === "red");
  assert.equal(ctx.countActs(phone) + ctx.countActs(desktop), 23);
  step("全员再开且原房仅换局一次");
  await rematch(ctx);
  console.log("短断、重载、自动找回、23 手终局和同桌再开通过");
}

async function switchTabs(ctx, page, step) {
  const device = ctx.isTouchPage(page) ? "模拟手机" : "桌面";
  const status = (s) => step(`${device} · ${s}`);
  status("记录原局与身份读取次数");
  const unchanged = ctx.checkpoint();
  const root = await board(page).elementHandle();
  const verifyIdentity = await guardIdentity(page);
  let reads = 0;
  let connections = 0;
  const read = (req) => {
    const url = new URL(req.url());
    if (url.pathname === webPaths.session || url.hostname === "discord.com") reads++;
  };
  const open = () => connections++;
  page.on("request", read);
  page.on("websocket", open);
  const client = await page.context().newCDPSession(page);
  const events = await page.evaluateHandle(() => {
    const seen = [];
    const note = () => seen.push(document.visibilityState);
    document.addEventListener("visibilitychange", note);
    return { seen, end: () => document.removeEventListener("visibilitychange", note) };
  });
  let other;
  try {
    await page.bringToFront();
    other = await page.context().newPage();
    for (let i = 0; i < 3; i++) {
      status("切换标签页");
      await client.send("Emulation.setFocusEmulationEnabled", { enabled: false });
      await other.bringToFront();
      await delay(80);
      // 无头 Chromium 可能同时显示所有标签页。明确区分真实切换与受控事件。
      const hidden = await page.evaluate(() => document.hidden);
      const emulate = (value) =>
        page.evaluate((inBackground) => {
          if (inBackground) {
            Object.defineProperty(document, "hidden", { configurable: true, value: true });
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: "hidden",
            });
          } else {
            Reflect.deleteProperty(document, "hidden");
            Reflect.deleteProperty(document, "visibilityState");
          }
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      if (!hidden) {
        if (i === 0) console.log(device, "原生无头标签均可见，改用受控可见性事件");
        await emulate(true);
        await delay(80);
      }
      await page.bringToFront();
      await client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      if (!hidden) await emulate(false);
      await delay(80);
      const seen = await events.evaluate((s) => s.seen.splice(0));
      status(`原生已隐藏 ${hidden}，可见性事件 ${seen.join(",") || "空"}`);
      assert(seen.includes("hidden") && seen.at(-1) === "visible");
      const entry = await page.locator(".page-shell").isVisible();
      status(`切屏后身份页面 ${entry}，会话读取 ${reads}，新增连接 ${connections}`);
      assert.equal(entry, false);
      assert(await root.evaluate((node) => node.isConnected));
      status("切屏不重读会话、不另开连接、不提交操作");
      assert.equal(reads, 0);
      assert.equal(connections, 0);
      unchanged();
      if (i === 0 && hidden) console.log(device, "实际切换标签页");
    }
    await verifyIdentity();
  } finally {
    page.off("request", read);
    page.off("websocket", open);
    await events.evaluate((s) => s.end());
    await events.dispose();
    await root.dispose();
    await other?.close();
    await client.detach();
  }
}

export async function checkRound(ctx, step) {
  assert(process.env.NODE_ENV === "test" && ctx.fromDiscord);
  isolatedSite(ctx, ctx.pages.length);
  step("定向入席与准备");
  const opening = await checkFreeV2({ ...ctx, shared: true });
  await switchTabs(ctx, ctx.pages[0], step);
  let tested = false;
  step("选中和横竖屏");
  const first = await checkRotation({
    ...ctx,
    async rotate(page) {
      if (!tested) {
        tested = true;
        await switchTabs(ctx, page, step);
        step("切屏后选择和时钟连续");
      }
      await ctx.rotate(page);
    },
  });
  assert(tested && first.actCountChecked && first.rotations >= 2);
  if (ctx.game === "x1") await network(ctx, step);
  return opening.seats;
}

// 独立长用例。只操作宿主本次创建的浏览器和隔离合成席位。
async function longOffline(ctx, step) {
  isolatedSite(ctx, 2);
  const [desktop, phone] = ctx.pages;
  assert(ctx.isTouchPage(phone));
  const unchanged = ctx.checkpoint();
  const away = board(desktop).locator(".xv-top .v-offline .v-away");
  const root = await board(phone).elementHandle();
  const verifyIdentity = await guardIdentity(phone);
  step("模拟手机网络中断 47 秒，保留原局和原页面");
  try {
    await phone.context().setOffline(true);
    await away.waitFor({ timeout: 12000 });
    await delay(47000);
    assert(await away.isVisible());
    assert(await root.evaluate((node) => node.isConnected));
    assert(!(await phone.locator(".page-shell").isVisible()));
    unchanged();
  } finally {
    await phone.context().setOffline(false);
  }
  step("长断后自动同步原局双钟");
  await away.waitFor({ state: "hidden", timeout: 35000 });
  await board(phone).getByText("2 手 h9 → g7", { exact: true }).waitFor();
  assert(Math.abs((await checkClock(desktop)) - (await checkClock(phone))) <= 1);
  await verifyIdentity();
  unchanged();
}

// 原生窗口专项使用同一回环和空白测试上下文。避免 Playwright 自动为每个受管页面模拟前台。
async function nativeSwitch(step) {
  const { randomUUID } = await import("node:crypto");
  const { withFour } = await import("../tests/free-v2-01/fixture-four.mjs");
  const { peer } = await import("../tests/free-v2-01/play-four.mjs");
  const { loopback, site, api } = await import("../tests/phase1/loopback.mjs");
  const { roomUpgrade } = await import("../tests/y03/socket-proxy.mjs");
  let reads = 0;
  await withFour(
    async (lab) => {
      assert.equal(lab.offers.length, 6);
      const plan = lab.plans.find((p) => p.game === "x1");
      const sockets = [];
      const browser = await lab.front.launch("chromium");
      try {
        step("回环原生浏览器与独立象棋桌");
        const host = await peer({ ...lab, plan }, 0, sockets);
        const { roomId, locator } = await host.send({
          type: "create",
          mode: "free",
          preset: "standard",
          game: "x1",
          actionId: randomUUID(),
        });
        const client = await browser.newBrowserCDPSession();
        const context = await client.send("Target.createBrowserContext", { disposeOnDetach: true });
        const tab = () => client.send("Target.createTarget", { ...context, url: "about:blank" });
        const target = await tab();
        const { sessionId } = await client.send("Target.attachToTarget", {
          ...target,
          flatten: false,
        });
        let sequence = 0;
        let denied = false;
        let grants = 0;
        const pending = new Map();
        const send = async (method, params = {}) => {
          const id = ++sequence;
          const completion = Promise.withResolvers();
          pending.set(id, completion);
          const timer = setTimeout(() => completion.reject(Error("测试浏览器没有响应")), 6000);
          try {
            await client.send("Target.sendMessageToTarget", {
              sessionId,
              message: JSON.stringify({ id, method, params }),
            });
            return await completion.promise;
          } finally {
            clearTimeout(timer);
            pending.delete(id);
          }
        };
        const intercept = async ({ requestId, request }) => {
          const url = new URL(request.url);
          if ([site, api].includes(url.origin)) return send("Fetch.continueRequest", { requestId });
          if (
            url.origin + url.pathname === "https://discord.com/oauth2/authorize" &&
            ++grants === 1
          ) {
            const callback = new URL(lab.issue("x1", 1, request.url));
            assert.equal(callback.origin + callback.pathname, api + webPaths.callback);
            return send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 302,
              responseHeaders: [{ name: "Location", value: callback.href }],
            });
          }
          return send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        };
        client.on("Target.receivedMessageFromTarget", (packet) => {
          if (packet.sessionId !== sessionId) return;
          const { id, method, params, result, error } = JSON.parse(packet.message);
          if (method === "Fetch.requestPaused") {
            void intercept(params).catch(() => {
              denied = true;
            });
          }
          if (error) pending.get(id)?.reject(Error("测试浏览器拒绝指令"));
          else pending.get(id)?.resolve(result);
        });
        const inspect = async (expression) => {
          assert(!denied);
          const r = await send("Runtime.evaluate", { expression, returnByValue: true });
          assert(!r.exceptionDetails);
          return r.result.value;
        };
        const wait = async (condition) => {
          const end = performance.now() + 12000;
          while (performance.now() < end) {
            if (await inspect(condition)) return;
            await delay(100);
          }
          throw Error("等待本机页面超时");
        };
        step("本机授权页面与合成回调");
        await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
        await send("Page.navigate", { url: `${site}/invite#locator=${locator}` });
        const button = (name) =>
          "Array.from(document.querySelectorAll('button:enabled')).find(e=>e.textContent.trim()===" +
          JSON.stringify(name) +
          ")";
        const click = async (name) => {
          await wait(`!!${button(name)}`);
          await inspect(`${button(name)}.click()`);
        };
        await click("使用 Discord 登录");
        step("个人回跳与第二席就绪");
        await wait(`!!${button("准备")}`);
        const { readyEpoch } = await host.send({ type: "sync" });
        await host.send({
          type: "ready",
          roomId,
          gameId: null,
          readyEpoch,
          ready: true,
          actionId: randomUUID(),
        });
        await click("准备");
        await wait("!!document.querySelector('.club.playing .xv2')");
        const records = lab.logs.get(roomId);
        const previous = records.length;
        const baseline = reads;
        await inspect(`{
          window.activeBoard = document.querySelector(".club.playing .xv2");
          window.finishIdentity = (${watchIdentity.toString()})();
          window.observedVisibility = [];
          document.addEventListener("visibilitychange", (event) => {
            if (event.isTrusted) observedVisibility.push(document.visibilityState);
          });
        }`);
        const diagnostic = async (label) => {
          const [state, root, login, visibility] = await inspect(`[
            document.visibilityState,
            window.activeBoard.isConnected,
            !!document.querySelector(".page-shell"),
            observedVisibility.join(",")
          ]`);
          step(
            `${label} · 当前 ${state}，棋盘 ${root}，身份页 ${login}，原生事件 ${visibility || "空"}，新增会话读取 ${reads - baseline}，新增房间记录 ${records.length - previous}`,
          );
          assert.equal(login, false);
          return state;
        };
        const stable = async (label, state) => {
          await delay(240);
          assert.equal(await diagnostic(label), state);
          assert(await inspect("window.activeBoard.isConnected"));
          assert.equal(grants, 1);
          assert.equal(reads, baseline);
          assert.equal(records.length, previous);
        };
        const other = await tab();
        for (let i = 0; i < 3; i++) {
          step("原生切换标签页并核实隐藏");
          await client.send("Target.activateTarget", other);
          await stable("切入后台", "hidden");
          step("前台原棋盘与会话读取次数");
          await send("Page.bringToFront");
          await stable("恢复前台", "visible");
        }
        const transitions = await inspect("observedVisibility.join(',')");
        assert.equal(transitions, Array(3).fill("hidden,visible").join(","));
        console.log("Chromium 原生标签切换 3 次，保持原局，无额外会话读取和房间操作");
        step("原生最小化后返回");
        const { windowId } = await client.send("Browser.getWindowForTarget", target);
        const set = (windowState) =>
          client.send("Browser.setWindowBounds", { windowId, bounds: { windowState } });
        await set("minimized");
        try {
          await stable("最小化", "hidden");
        } finally {
          await set("normal");
        }
        await stable("还原窗口", "visible");
        assert.equal(await inspect("observedVisibility.slice(-2).join(',')"), "hidden,visible");
        console.log("Chromium 最小化及恢复触发原生可见性，原局保留");
        if (process.argv[2] === "--freeze") {
          step("后台冻结、真实休眠事件与超时后自动恢复");
          const before = await host.send({ type: "sync" });
          const self = before.members.find((m) => m.seat !== before.self);
          assert(self?.online && before.phase === "playing");
          await inspect(`{
            window.suspended = [];
            const record = e => e.isTrusted && window.suspended.push(e.type);
            document.addEventListener("freeze", record);
            document.addEventListener("resume", record);
          }`);
          await client.send("Target.activateTarget", other);
          await wait("document.hidden");
          await send("Page.setWebLifecycleState", { state: "frozen" });
          try {
            await delay(47000);
            const paused = await host.send({ type: "sync" });
            step("冻结后的局面与对端状态");
            assert.equal(paused.gameId, before.gameId);
            console.log(
              "冻结后由服务器记录离线",
              paused.members.some((m) => m.seat === self.seat && !m.online),
            );
          } finally {
            await send("Page.setWebLifecycleState", { state: "active" });
            await send("Page.bringToFront");
          }
          await wait("document.visibilityState === 'visible' && suspended.length >= 2");
          assert.deepEqual(await inspect("window.suspended"), ["freeze", "resume"]);
          step("冻结后无需重新授权，服务器仍返回原桌");
          await wait(
            "window.activeBoard.isConnected && !document.querySelector('.page-shell, .v-offline')",
          );
          const until = performance.now() + 12000;
          let after;
          do {
            await delay(300);
            after = await host.send({ type: "sync" });
          } while (!after.members.every((m) => m.online) && performance.now() < until);
          assert(after.members.every((m) => m.online));
          assert.equal(after.gameId, before.gameId);
          assert.equal(after.stateVersion, before.stateVersion);
          assert.equal(grants, 1);
          assert.equal(reads, baseline);
          console.log("Chromium 后台冻结 47 秒，原生休眠与唤醒事件、棋盘及账号连续");
        }
        assert.equal(await inspect("window.finishIdentity()"), false, "中途出现身份页");
      } finally {
        for (const socket of sockets) socket.disconnect();
        await browser.close();
      }
    },
    {
      six: true,
      loopback: (app, _, upgrade) =>
        loopback(
          app,
          (url) => {
            if (url === webPaths.session) reads++;
          },
          upgrade,
          "apps/web/.cache/six-client",
        ),
      roomUpgrade,
    },
  );
}

if (import.meta.main && ["--native", "--freeze"].includes(process.argv[2])) {
  assert(process.env.NODE_ENV === "test" && process.argv.length === 3);
  let stage = "本机原生窗口";
  try {
    await nativeSwitch((name) => {
      stage = name;
    });
  } catch {
    console.error("原生标签页未通过", stage);
    process.exitCode = 1;
  }
} else if (import.meta.main) {
  assert(process.env.NODE_ENV === "test" && process.argv.length === 2);
  const { withX1Phone } = await import("../tests/free-v2-00/players.mjs");
  const { playWithPhone } = await import("../tests/free-v2-08/phone-switch.mjs");
  let stage = "合成象棋双端开局";
  try {
    await withX1Phone(
      async (ctx, openPhone) => {
        assert.equal(ctx.six, true);
        let verifyIdentity;
        await playWithPhone(ctx, async () => {
          await longOffline(ctx, (name) => {
            stage = name;
          });
          stage = "独立浏览器会话登录、确认接管、短断、将死和再开";
          const next = await openPhone();
          assert.equal(next.six, true);
          verifyIdentity = await guardIdentity(next.pages[0]);
          return next;
        });
        await verifyIdentity();
      },
      "chromium",
      true,
    );
    console.log("六款合成象棋长断网后恢复、换端接管、短断、23 手终局和再开通过");
  } catch (error) {
    const spot = /(?:players|phone-switch|friend-visibility|rooms|fixture-four)\.mjs:\d+:\d+/.exec(
      String(error?.stack),
    )?.[0];
    const testPhase = /^免费私房验收未通过 · ([\u4e00-\u9fa5\d /]+)$/.exec(
      String(error?.message),
    )?.[1];
    console.error("合成象棋长断网未通过", stage, testPhase ?? "", spot ?? "浏览器准备失败");
    process.exitCode = 1;
  }
}

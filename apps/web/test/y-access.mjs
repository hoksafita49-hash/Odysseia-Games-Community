import assert from "node:assert/strict";
import { webPaths } from "@odysseia/core";
import { checkRoomFeedback } from "./y-feedback.mjs";

// 正式 Web 入口 + Playwright 回环夹具。仅模拟 Socket.IO 连接、命令回执和服务端断开，
// 不引入服务端或引擎依赖。真实在线席位互斥和鉴权由组合测试另验。
export async function checkSeatAccess({ open, origin, heading, button, self, shot }) {
  const { p, state, events } = await open(390, 844);
  const attempts = [];
  let conflict = false;
  let refused = false;
  let active;
  let waiting;
  let delayed;
  let feedback;
  const actions = [];
  const confirmations = [];
  const room = {
    roomId: "sample",
    readyEpoch: 1,
    self: 0,
    host: 0,
    gameId: "current",
    version: 2,
    stateVersion: 3,
    eventSeq: 3,
    phase: "playing",
    members: [{ seat: 0, displayName: "本人", ready: false, online: true, reconnectUntil: null }],
    locator: null,
    turnMs: 20000,
    serverTime: 12000,
    deadline: 20000,
    result: null,
    game: {
      round: 2,
      target: 8,
      actor: 0,
      players: [{ seat: 0, count: 1, risk: 10, active: true }],
      hand: [{ id: "first", rank: 8 }],
      legal: ["play"],
      last: null,
      reveal: null,
    },
  };
  const socketPath = /\/socket\.io\//;
  function handleSocket(ws) {
    assert.equal(new URL(ws.url()).host, new URL(origin).host);
    ws.onMessage((data) => {
      if (typeof data !== "string") return;
      if (data.startsWith("40")) {
        const auth = JSON.parse(data.slice(2));
        assert.equal(auth.csrfToken, "sample-csrf");
        attempts.push(auth.takeover);
        if (conflict && auth.takeover !== true) {
          ws.send('44{"message":"原席已在其他端连接"}');
        } else {
          active = ws;
          ws.send('40{"sid":"example"}');
        }
        return;
      }
      const frame = /^42(\d+)(\[.*\])$/.exec(data);
      if (!frame) return;
      const [topic, cmd] = JSON.parse(frame[2]);
      assert.equal(topic, "room:command");
      if (feedback)
        return feedback(cmd, (value) => ws.send("43" + frame[1] + JSON.stringify([value])));
      if (delayed !== undefined) {
        actions.push(cmd.type);
        if (cmd.type === "create") return;
        if (cmd.type === "act") {
          assert.equal(cmd.expectedVersion, delayed.stateVersion);
          assert.deepEqual(cmd.action, { type: "play", cardIds: ["first"] });
          return;
        }
        assert.equal(cmd.type, "sync");
        ws.send("43" + frame[1] + JSON.stringify([{ ok: true, room: delayed }]));
        return;
      }
      if (waiting) {
        const reply = (value) => ws.send("43" + frame[1] + JSON.stringify([value]));
        if (cmd.type === "sync") return reply({ ok: true, room: waiting });
        confirmations.push([cmd.type, cmd.readyEpoch]);
        if (confirmations.length === 1) {
          waiting = {
            ...waiting,
            readyEpoch: 5,
            version: 5,
            members: [
              ...waiting.members,
              { seat: 1, displayName: "新玩家", ready: false, online: true, reconnectUntil: null },
            ],
          };
          ws.send("42" + JSON.stringify(["room:state", waiting]));
          return reply({ ok: false, code: "STALE" });
        }
        if (cmd.type === "ready") {
          waiting = {
            ...waiting,
            version: 6,
            members: waiting.members.map((m) => ({ ...m, ready: m.seat === 0 })),
          };
        }
        return reply({ ok: true, room: waiting });
      }
      assert.equal(cmd.type, "sync");
      ws.send("43" + frame[1] + JSON.stringify([{ ok: true, room: refused ? null : room }]));
    });
    ws.send(
      '0{"sid":"example","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":4096}',
    );
  }
  await p.routeWebSocket(socketPath, handleSocket);
  const original = button(p, "尝试恢复原对局");
  const enter = button(p, "进入大厅");
  const action = button(p, "出牌");
  async function resume() {
    for (const type of ["pagehide", "pageshow"])
      await p.evaluate(
        (t) => window.dispatchEvent(new PageTransitionEvent(t, { persisted: true })),
        type,
      );
  }
  try {
    state.session = self;
    await p.goto(origin);
    await enter.click();
    await action.waitFor();
    conflict = true;
    await resume();
    await p.waitForFunction(() => document.querySelector("h1")?.textContent !== "正在核验身份");
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    const background = events.filter((x) => x.endsWith("/bootstrap")).length;
    state.session = { code: "ROLE_REQUIRED", status: 403 };
    await p.goto(origin);
    await heading(p, "暂未获得资格");
    console.log("后台往返累计引导次数", background, "撤组手动入口数", await original.count());
    assert.equal(background, 1);
    assert.equal(await original.count(), 1);
    assert.deepEqual(attempts, [undefined]);
    await original.click();
    const takeover = button(p, "接管原席");
    await takeover.waitFor();
    await shot(p, "y-conflict");
    assert.deepEqual(attempts, [undefined, undefined]);
    await takeover.click();
    await action.waitFor();
    assert.deepEqual(attempts, [undefined, undefined, true]);
    assert.ok(Number.parseInt(await p.locator("time").innerText(), 10) <= 8);
    await p.locator(".face").click();
    assert(await action.isEnabled());
    active.send("41");
    await p.getByText("无法恢复原对局。请确认资格后再试。").waitFor();
    await button(p, "返回").click();
    assert.equal(attempts.length, 3);
    conflict = false;
    await original.click();
    await action.waitFor();
    assert.equal(attempts.at(-1), undefined);
    await resume();
    await original.waitFor();
    assert.equal(await p.locator(".face").count(), 0);
    refused = true;
    await original.click();
    await p.getByText("无法恢复原对局。请确认资格后再试。").waitFor();
    await button(p, "返回").click();
    refused = false;
    await p.reload();
    await original.click();
    await action.waitFor();
    active.send(
      "42" +
        JSON.stringify([
          "room:state",
          { ...room, version: 3, readyEpoch: 2, phase: "finished", result: { winner: 0 } },
        ]),
    );
    await heading(p, "你赢了");
    assert.equal(await button(p, "再来一局").count(), 0);
    assert.equal(await button(p, "返回大厅").count(), 0);
    assert.equal(await p.locator(".face").count(), 0);
    for (const [code, status, title] of [
      ["BANNED", 403, "账号已被封禁"],
      ["SESSION_EXPIRED", 401, "登录已过期"],
    ]) {
      state.session = { code, status };
      await p.goto(origin);
      await heading(p, title);
      assert.equal(await original.count(), 0);
      assert.equal(await enter.count(), 0);
    }
    state.session = self;
    state.combined = true;
    state.restore = { ok: true, version: 1, requestId: "sample" };
    waiting = { ...room, game: null, gameId: null, phase: "waiting", version: 4, readyEpoch: 4 };
    await p.goto(origin + "invite#locator=" + "V".repeat(22));
    const ready = button(p, "准备");
    await ready.click();
    await p.getByText("座位有变动，请核对名单后重新准备。").waitFor();
    await p.getByText("新玩家").waitFor();
    assert.equal(p.url(), origin);
    assert.deepEqual(confirmations, [["ready", 4]]);
    await ready.click();
    await button(p, "取消准备").waitFor();
    waiting = { ...room, phase: "finished", version: 7, readyEpoch: 6, result: { winner: 0 } };
    active.send("42" + JSON.stringify(["room:state", waiting]));
    await button(p, "再来一局").click();
    await p.waitForFunction(
      () => document.querySelector(".outcome .primary")?.getAttribute("aria-busy") === "false",
    );
    assert.deepEqual(confirmations, [
      ["ready", 4],
      ["ready", 5],
      ["again", 6],
    ]);
    // 同一四席桌四种本人投影依次驱动正式组件，不向任一页提供其他人的手牌。
    const seats = [0, 1, 2, 3];
    for (const [seat, width, height] of [
      [0, 1440, 900],
      [1, 390, 844],
      [2, 844, 390],
      [3, 320, 568],
    ]) {
      await p.setViewportSize({ width, height });
      const version = 10 + seat * 2;
      delayed = {
        ...room,
        version,
        self: seat,
        deadline: 32000,
        members: seats.map((n) => ({
          ...room.members[0],
          seat: n,
          displayName: n === seat ? "本人" : "很长的昵称".repeat(8),
        })),
        game: {
          ...room.game,
          actor: seat,
          players: seats.map((n) => ({ seat: n, count: 5, risk: 10, active: true })),
          hand: ["first", "two", "three", "four", "five"].map((id, i) => ({
            id,
            rank: [7, 8, 8, 9, "wild"][i],
          })),
        },
      };
      active.send("42" + JSON.stringify(["room:state", delayed]));
      await action.waitFor();
      assert.equal(await p.locator(".place").count(), 4);
      assert.equal(await p.locator(".face").count(), 5);
      const card = p.locator(".face").first();
      if (seat === 0) {
        await card.press("Space");
        await action.press("Enter");
      } else {
        await card.tap();
        await action.tap();
      }
      await p.getByText("出牌请求已发送，等待确认…").waitFor();
      assert(await action.isDisabled());
      assert.equal(await p.locator(".face:enabled").count(), 0);
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await shot(p, "yw2-pending-" + width);
      if (seat === 3) {
        const rect = await action.boundingBox();
        assert.ok(rect && rect.height >= 44 && rect.y + rect.height <= height + 1);
      }
      await active.close();
      await heading(p, "操作结果未知");
      await p.getByText(/出牌结果未确认/).waitFor();
      assert.equal(await p.locator(".face").count(), 0);
      delayed = {
        ...delayed,
        version: version + 1,
        stateVersion: 4,
        serverTime: 25000,
        game: {
          ...delayed.game,
          actor: (seat + 1) % 4,
          legal: [],
          hand: delayed.game.hand.slice(1),
        },
      };
      if (seat === 3) await shot(p, "yw2-lost");
      const sync = button(p, "重新同步");
      if (seat === 0) await sync.press("Enter");
      else await sync.tap();
      await p.getByText("等待其他玩家行动").waitFor();
      assert.equal(await p.locator(".face").count(), 4);
      assert.equal(await action.count(), 0);
      assert.ok(Number.parseInt(await p.locator("time").textContent(), 10) <= 7);
      assert.equal(attempts.at(-1), undefined);
    }
    assert.deepEqual(actions, Array(4).fill(["act", "sync"]).flat());
    // 真实计时，不加速客户端。只模拟建房已写入但一直没有回执。
    delayed = null;
    active.send('42["room:state",null]');
    await button(p, "创建房间").tap();
    const create = button(p, "创建免费房间");
    let disconnected = false;
    active.onClose(() => {
      disconnected = true;
    });
    const sentAt = performance.now();
    await create.tap();
    await p.getByText("创建房间请求已发送，等待确认…").waitFor();
    assert(await create.isDisabled());
    await p.getByText(/创建房间结果未确认/).waitFor({ timeout: 15000 });
    const elapsed = Math.round(performance.now() - sentAt);
    assert(elapsed >= 8000);
    await shot(p, "yw2-create");
    assert(disconnected);
    assert.deepEqual(actions.slice(8), ["create"]);
    delayed = { ...room, game: null, gameId: null, phase: "waiting", version: 1 };
    await button(p, "重新同步").tap();
    await ready.waitFor();
    assert.deepEqual(actions.slice(8), ["create", "sync"]);
    assert.equal(attempts.at(-1), undefined);
    console.log("建房未确认到断开提示", elapsed, "毫秒，手动仅同步原桌");
    console.log("四席投影逐席验证：键盘、触控、断链未确认、剩余时间、只同步不重投通过");
    console.log("邀请成功回跳、换人清确认、过期不重投、再开绑定轮次通过");
    console.log("原席限定、非原席拒绝、封禁、失效、后台和显式接管通过");
    await checkRoomFeedback({
      p,
      state,
      origin,
      room,
      button,
      heading,
      shot,
      socket: () => active,
      handle: (fn) => {
        feedback = fn;
      },
    });

    // 仅模拟末席直接收到 UNAUTHORIZED。浏览器无法据此判断是哪一席核验未过。
    for (const [kind, label, code, status, title, reads] of [
      ["ready", "准备", "SESSION_EXPIRED", 401, "登录已过期", 3],
      ["again", "再来一局", "BANNED", 403, "账号已被封禁", 1],
    ]) {
      state.session = self;
      await p.goto(origin);
      await heading(p, "已登录");
      const start = events.length;
      const offset = attempts.length;
      const sent = [];
      const ids = [];
      const finished = kind === "again";
      const view = {
        ...room,
        roomId: "last-" + kind,
        self: 3,
        phase: finished ? "finished" : "waiting",
        gameId: finished ? "G1" : null,
        game: null,
        deadline: null,
        result: finished ? { winner: 3 } : null,
        stateVersion: finished ? 7 : 0,
        eventSeq: finished ? 7 : 0,
        version: 12,
        readyEpoch: 6,
        members: seats.map((seat) => ({
          ...room.members[0],
          seat,
          displayName: "测试席" + seat,
          ready: seat !== 3,
        })),
      };
      feedback = (cmd, reply) => {
        sent.push(cmd.type);
        if (cmd.type === "sync") {
          assert.deepEqual(cmd, { type: "sync" });
          return reply({ ok: true, room: view });
        }
        assert.ok(typeof cmd.actionId === "string" && cmd.actionId.length);
        ids.push(cmd.actionId);
        assert.deepEqual(cmd, {
          type: kind,
          actionId: cmd.actionId,
          roomId: view.roomId,
          gameId: view.gameId,
          readyEpoch: view.readyEpoch,
          ...(finished ? {} : { ready: true }),
        });
        reply({ ok: false, code: "UNAUTHORIZED" });
      };
      const confirm = button(p, label);
      const enterSeat = async () => {
        await enter.click();
        await confirm.waitFor();
        assert(await confirm.isEnabled());
        if (finished) {
          await heading(p, "你赢了");
          await p.getByText("已确认再开 3 / 4 人", { exact: true }).waitFor();
        } else {
          const chairs = p.locator(".chairs li");
          assert.equal(await chairs.nth(3).locator("strong").textContent(), "测试席3（我）");
          assert.equal(await chairs.nth(3).locator("small").textContent(), "未准备");
          assert.equal(
            await chairs
              .locator("small")
              .filter({ hasText: /已准备$/ })
              .count(),
            3,
          );
        }
      };
      await enterSeat();
      const old = active;
      const closed = Promise.withResolvers();
      old.onClose(() => closed.resolve());
      const gate = Promise.withResolvers();
      state.session = { ...self, hold: gate.promise };
      const timer = setTimeout(() => closed.reject(Error("拒绝后旧连接未关闭")), 4000);
      try {
        await Promise.all([
          p.waitForRequest(new URL(webPaths.session, origin).href),
          heading(p, "正在核验身份"),
          closed.promise,
          confirm.click(),
        ]);
        assert.equal(await p.locator(".club,.face,.identity").count(), 0);
      } finally {
        clearTimeout(timer);
        gate.resolve();
      }
      await heading(p, "已登录");
      await enter.waitFor();
      assert.equal(await p.locator(".identity bdi").textContent(), self.user.displayName);
      assert.deepEqual(events.slice(start), [webPaths.bootstrap, webPaths.session]);
      assert.deepEqual(attempts.slice(offset), [undefined]);
      assert.deepEqual(sent, ["sync", kind]);

      // 本人手动重进，服务端仍给原席和同轮未确认状态。只同步，不代点。
      view.version += 2;
      await enterSeat();
      await p.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      assert.notEqual(active, old);
      assert.deepEqual(attempts.slice(offset), [undefined, undefined]);
      assert.deepEqual(sent, ["sync", kind, "sync"]);
      assert.equal(ids.length, 1);

      // 只有第二次明确操作才允许新写。相同拒绝后，本人这次确实失效或封禁。
      state.session = { code, status };
      await confirm.click();
      await heading(p, title);
      assert.equal(await enter.count(), 0);
      assert.equal(await p.locator(".club,.face,.identity").count(), 0);
      assert.deepEqual(sent, ["sync", kind, "sync", kind]);
      assert.equal(ids.length, 2);
      assert.notEqual(ids[0], ids[1]);
      assert.deepEqual(attempts.slice(offset), [undefined, undefined]);
      assert.deepEqual(events.slice(start), [
        webPaths.bootstrap,
        webPaths.session,
        webPaths.bootstrap,
        ...Array(reads).fill(webPaths.session),
      ]);
      console.log("末席", kind, "直接拒绝后手动恢复原席、无重投及", code, "对照通过");
    }
    feedback = undefined;
  } finally {
    await p.close();
  }

  // 查证中不推送 room:state（包括 null）。只有手动同步的成功回执能确定有房或无房。
  const originalRoom = {
    ...room,
    phase: "waiting",
    gameId: null,
    game: null,
    deadline: null,
    stateVersion: 0,
    eventSeq: 0,
    locator: "V".repeat(22),
    members: [{ ...room.members[0], displayName: "原桌房主" }],
  };
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const { p: page, state: sample } = await open(width, height);
    try {
      sample.session = self;
      await page.routeWebSocket(socketPath, handleSocket);
      const activate = (name) => {
        const control = button(page, name);
        return width === 1440 ? control.press("Enter") : control.tap();
      };
      for (const recovered of [null, originalRoom]) {
        const offset = attempts.length;
        const commands = [];
        let ack = Promise.withResolvers();
        feedback = (cmd, reply) => {
          commands.push(cmd);
          ack.resolve(reply);
        };
        conflict = true;
        await page.goto(origin);
        await activate("进入大厅");
        await button(page, "接管原席").waitFor();
        assert.deepEqual(attempts.slice(offset), [undefined]);
        // 记录瞬间挂载又被移除的大厅或牌桌，避免只检查最终画面。
        const scenes = await page.evaluateHandle(() => {
          const seen = [];
          const selector = "main.catalog,main.waiting:not(.recovery),main.felt";
          new MutationObserver((records) => {
            for (const record of records) {
              for (const node of record.addedNodes) {
                if (!(node instanceof Element)) continue;
                const main = node.matches(selector) ? node : node.querySelector(selector);
                if (main) seen.push(main.className);
              }
            }
          }).observe(document.body, { childList: true, subtree: true });
          return seen;
        });
        const within = async (promise, message) => {
          let timer;
          try {
            return await Promise.race([
              promise,
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error(message)), 4000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        };
        const pendingSync = async () => {
          await page.locator(".recovery").getByText("正在同步房间进度…", { exact: true }).waitFor();
          const reply = await within(ack.promise, "接管后未收到同步命令");
          ack = Promise.withResolvers();
          assert.deepEqual(await scenes.jsonValue(), []);
          return reply;
        };
        await activate("接管原席");
        const denySync = await pendingSync();
        assert.deepEqual(attempts.slice(offset), [undefined, true]);
        assert.deepEqual(commands, [{ type: "sync" }]);
        const closed = Promise.withResolvers();
        active.onClose(() => closed.resolve());
        denySync({ ok: false, code: "UNAVAILABLE" });
        await within(closed.promise, "首次同步被拒后未断开连接");
        await heading(page, "连接中断");
        await page.getByText("房间暂不可用，请稍后重试。", { exact: true }).waitFor();
        assert.deepEqual(await page.locator(".club button:enabled").allTextContents(), [
          "重新同步",
          "返回",
        ]);
        assert.deepEqual(await scenes.jsonValue(), []);
        conflict = false;
        await activate("重新同步");
        const confirmSync = await pendingSync();
        assert.deepEqual(attempts.slice(offset), [undefined, true, undefined]);
        confirmSync({ ok: true, room: recovered });
        if (recovered) {
          await button(page, "准备").waitFor();
          await button(page, "邀请好友").waitFor();
          await page.locator(".chairs").getByText("原桌房主（我）", { exact: true }).waitFor();
        } else {
          await button(page, "创建房间").waitFor();
        }
        assert.deepEqual(await scenes.jsonValue(), [recovered ? "waiting" : "catalog"]);
        assert.deepEqual(commands, [{ type: "sync" }, { type: "sync" }]);
        assert.deepEqual(attempts.slice(offset), [undefined, true, undefined]);
        await scenes.dispose();
      }
      console.log(
        "Y-W3",
        width,
        "接管查证中零推送、拒绝后离线、手动仅同步、确认无房及原房恢复通过",
      );
    } finally {
      await page.close();
    }
  }
}

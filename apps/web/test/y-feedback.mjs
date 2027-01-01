import assert from "node:assert/strict";
import { checkHeldChallenge } from "./y-held-challenge.mjs";
import { checkLateDeadline } from "./y-late-deadline.mjs";

// 沿用正式入口的合成身份、同源 HTTP 与 Socket 夹具。阶段跳转是投影样例，不模拟裁决。
export async function checkRoomFeedback({
  p,
  state,
  origin,
  room,
  button,
  heading,
  shot,
  socket,
  handle,
}) {
  const by = (label) => button(p, label);
  const focus = async (locator) => {
    await locator.waitFor();
    assert(await locator.evaluate((el) => document.activeElement === el));
  };
  const fits = async (locator) => {
    await locator.waitFor();
    assert(
      await locator.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          r.height >= 44 &&
          r.left >= 0 &&
          r.right <= innerWidth &&
          r.top >= 0 &&
          r.bottom <= innerHeight &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        );
      }),
    );
  };
  const invite = origin + "invite#locator=" + "V".repeat(22);
  const restored = state.restore;
  const commands = [];
  let sync = Promise.withResolvers();
  let table = null;
  let attempts = 0;
  const push = (view) => {
    table = view;
    socket().send("42" + JSON.stringify(["room:state", table]));
  };
  handle((cmd, reply) => {
    commands.push(cmd.type);
    if (cmd.type === "sync") {
      sync.resolve(reply);
      return;
    }
    if (cmd.type === "ready") {
      assert.equal(cmd.readyEpoch, 6);
      table = { ...room, members: table.members, version: 7, readyEpoch: 7, deadline: 32000 };
    } else if (cmd.type === "act") {
      assert.deepEqual(cmd.action, { type: "play", cardIds: ["first"] });
      table = {
        ...table,
        version: 8,
        phase: "finished",
        readyEpoch: 8,
        game: null,
        result: { winner: 0 },
      };
    } else {
      assert.equal(cmd.type, "again");
      assert.equal(cmd.readyEpoch, 8);
      attempts++;
      if (attempts === 1) return reply({ ok: false, code: "STALE" });
      if (attempts === 2) return;
      table = {
        ...room,
        members: table.members,
        version: 9,
        readyEpoch: 9,
        gameId: "next",
        deadline: 32000,
      };
    }
    reply({ ok: true, room: table });
  });
  const synced = async () => {
    await p.getByText("正在同步房间进度…").waitFor();
    let timer;
    const reply = await Promise.race([
      sync.promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("未收到同步命令")), 4000);
      }),
    ]).finally(() => clearTimeout(timer));
    assert.equal(await by("重新同步").count(), 0);
    sync = Promise.withResolvers();
    reply({ ok: true, room: table });
  };
  await p.setViewportSize({ width: 320, height: 568 });
  state.restore = { code: "ROOM_UNAVAILABLE", status: 403 };
  await p.goto(invite);
  await heading(p, "邀请不可用或无权加入");
  await p.getByText(/确认空位和加入资格/).waitFor();
  await focus(by("返回大厅"));
  await shot(p, "yw3-unavailable");
  assert.equal(await p.locator(".chairs,.face,.identity").count(), 0);
  await p.keyboard.press("Enter");
  await by("进入大厅").tap();
  await synced();
  const join = by("加入房间");
  await join.press("Enter");
  const field = p.getByRole("textbox");
  await field.fill("https://example.invalid/invite");
  await by("接受邀请").press("Enter");
  await p.getByText(/请粘贴完整/).waitFor();
  await focus(field);
  await p.keyboard.press("Escape");
  await p.locator("dialog").waitFor({ state: "detached" });
  await focus(join);
  assert.deepEqual(commands, ["sync"]);
  state.restore = restored;
  const members = [0, 1, 2, 3].map((seat) => ({
    ...room.members[0],
    seat,
    displayName: seat === 0 ? "本人" : "长昵称".repeat(10),
  }));
  table = {
    ...room,
    version: 5,
    readyEpoch: 5,
    phase: "waiting",
    members: members.slice(0, 3),
    gameId: null,
    game: null,
    locator: "V".repeat(22),
  };
  await p.goto(invite);
  await synced();
  await by("邀请好友").tap();
  await p.getByLabel("邀请链接", { exact: true }).waitFor();
  push({ ...table, version: 6, readyEpoch: 6, members });
  await p.getByText(/本桌已满/).waitFor();
  assert.equal(await p.locator("dialog,.club-field").count(), 0);
  await focus(p.locator(".seat-status"));
  await fits(by("准备"));
  await shot(p, "yw3-full");
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.keyboard.press("Tab");
  await focus(by("准备"));
  await p.keyboard.press("Enter");
  const card = p.locator(".face").first();
  await card.waitFor();
  await focus(p.locator(".felt h1"));
  await p.keyboard.press("Tab");
  await focus(card);
  await p.keyboard.press("Space");
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [320, 568],
    [1440, 900],
  ]) {
    await p.setViewportSize({ width, height });
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    assert(
      await card.evaluate(
        (el) =>
          matchMedia("(prefers-reduced-motion: reduce)").matches &&
          getComputedStyle(el).transitionDuration === "0s",
      ),
    );
    await fits(by("出牌"));
    await shot(p, "yw3-turn-" + width);
  }
  await p.keyboard.press("Tab");
  await focus(by("出牌"));
  await p.keyboard.press("Enter");
  await heading(p, "你赢了");
  assert.equal(await card.count(), 0);
  await focus(p.locator(".outcome h1"));
  await p.keyboard.press("Tab");
  await p.keyboard.press("Tab");
  await focus(by("再来一局"));
  await p.keyboard.press("Enter");
  await synced();
  await p.getByText(/再来一局未生效/).waitFor();
  await focus(p.locator(".outcome [role=alert]"));
  await p.setViewportSize({ width: 320, height: 568 });
  await fits(by("再来一局"));
  await shot(p, "yw3-again");
  await by("再来一局").tap();
  await p.getByText("再来一局请求已发送，等待确认…").waitFor();
  await socket().close();
  await heading(p, "操作结果未知");
  assert.equal(await p.locator(".face,.outcome").count(), 0);
  await by("重新同步").tap();
  await synced();
  await fits(by("再来一局"));
  assert.deepEqual(commands, ["sync", "sync", "ready", "act", "again", "sync", "again", "sync"]);
  await by("再来一局").tap();
  await card.waitFor();
  assert.equal(await card.getAttribute("aria-pressed"), "false");
  assert.equal(attempts, 3);
  console.log("Y-W3 邀请、满席、转屏、减弱动画、键盘焦点及再开异常通过");
  await checkHeldChallenge({ p, room, button, socket, handle });

  // 复用已登录页面和连接。两档各用独立合成房号，不沿用上一段的房间版本。
  try {
    for (const [width, height] of [
      [320, 568],
      [1440, 900],
    ]) {
      await p.setViewportSize({ width, height });
      const writes = [];
      let next;
      handle((cmd, reply) => {
        writes.push([cmd.type, cmd.roomId, cmd.gameId, cmd.readyEpoch, cmd.ready]);
        if (!next) return;
        table = next;
        next = undefined;
        reply({ ok: true, room: table });
      });
      const activate = async (label) => {
        const control = by(label);
        await fits(control);
        assert(await control.isEnabled(), label);
        if (width === 320) return control.tap();
        for (let i = 0; i < 10; i++) {
          if (await control.evaluate((el) => el === document.activeElement)) break;
          await p.keyboard.press("Tab");
        }
        await focus(control);
        await p.keyboard.press("Enter");
      };
      const leave = async (message) => {
        await activate("离开");
        const dialog = p.getByRole("dialog", { name: "退出对局", exact: true });
        await dialog.getByText(message, { exact: true }).waitFor();
        assert.deepEqual(await dialog.locator("p").allTextContents(), [message]);
        await fits(by("确认离开"));
        assert(await by("确认离开").isEnabled());
        if (message.includes("停止观战")) await shot(p, "yw4-out-" + width);
        if (width === 320) await by("关闭").tap();
        else await p.keyboard.press("Escape");
        await p.locator("dialog").waitFor({ state: "detached" });
      };
      const roomId = "yw4-" + width;
      const gameId = roomId + "-game";
      const players = members.map(({ seat }) => ({ seat, active: true, count: 1, risk: 10 }));
      push({ ...room, roomId, gameId, members, game: { ...room.game, players } });
      await p.getByText("首手 · 请选择 1～3 张牌", { exact: true }).waitFor();
      await leave("仍在对局时退出视为弃权。");
      push({
        ...table,
        version: 3,
        stateVersion: 4,
        eventSeq: 4,
        game: {
          ...table.game,
          actor: 1,
          hand: [],
          legal: [],
          players: players.map((m) => (m.seat === 0 ? { ...m, active: false, count: 0 } : m)),
        },
      });
      await p.getByText("你已出局 · 仅看公开进度", { exact: true }).waitFor();
      assert.equal(await p.locator(".face,.moves").count(), 0);
      await leave("你已出局，离开后将停止观战。");
      assert.deepEqual(writes, []);

      const status = p.locator(".outcome [role=status]");
      const confirmed = (n) => status.filter({ hasText: `已确认再开 ${n} / 4 人` }).waitFor();
      const waiting = async (n) => {
        await confirmed(n);
        assert.doesNotMatch(await status.innerText(), /还缺|补位|返回等待房/);
        await fits(by("等待其他玩家"));
        assert(await by("等待其他玩家").isDisabled());
      };
      push({
        ...table,
        phase: "finished",
        version: 4,
        readyEpoch: 2,
        game: null,
        deadline: null,
        result: { winner: 2 },
        members: members.map((m) => ({ ...m, ready: m.seat === 1 })),
      });
      await confirmed(1);
      next = { ...table, version: 5, members: members.map((m) => ({ ...m, ready: m.seat < 2 })) };
      await activate("再来一局");
      await waiting(2);
      push({
        ...table,
        version: 6,
        members: table.members.map((m) =>
          m.seat === 1 ? { ...m, online: false, ready: false, reconnectUntil: 72000 } : m,
        ),
      });
      await waiting(1);
      const remaining = members.filter((m) => m.seat !== 1);
      push({ ...table, version: 7, serverTime: 72000, readyEpoch: 3, members: remaining });
      await confirmed(0);
      assert.match(await status.innerText(), /座位有变动，请重新确认是否再来一局。/);
      assert.match(
        await status.innerText(),
        /还缺 1 人。选择「再来一局」将返回等待房。新玩家入座后，全桌需重新准备。/,
      );
      assert.deepEqual(writes, [["again", roomId, gameId, 2, undefined]]);
      await shot(p, "yw4-vacancy-" + width);
      next = {
        ...table,
        version: 8,
        phase: "waiting",
        gameId: null,
        result: null,
        locator: "V".repeat(22),
        members: remaining.map((m) => ({ ...m, ready: m.seat === 0 })),
      };
      await activate("再来一局");
      await by("取消准备").waitFor();
      push({
        ...table,
        version: 9,
        readyEpoch: 4,
        members: members.map((m) => (m.seat === 1 ? { ...m, displayName: "补位玩家" } : m)),
      });
      await p.getByText("座位有变动，请核对名单后重新准备。", { exact: true }).waitFor();
      await p.locator(".chairs").getByText("补位玩家", { exact: true }).waitFor();
      const chairs = await p.locator(".chairs li small").allTextContents();
      assert.equal(chairs.length, 4);
      assert(chairs.every((s) => s.endsWith("未准备")));
      assert.equal(await by("取消准备").count(), 0);
      assert.equal(writes.length, 2);
      next = {
        ...table,
        version: 10,
        members: table.members.map((m) => ({ ...m, ready: m.seat === 0 })),
      };
      await shot(p, "yw4-refill-" + width);
      await activate("准备");
      await by("取消准备").waitFor();
      assert.deepEqual(writes, [
        ["again", roomId, gameId, 2, undefined],
        ["again", roomId, gameId, 3, undefined],
        ["ready", roomId, null, 4, true],
      ]);
      console.log("Y-W4", width, "离席提示、再开确认 2→1→0、离线保座与补席重确通过");
    }
    await checkLateDeadline({
      p,
      room,
      members,
      by,
      push,
      handle,
      previous: table,
    });
  } finally {
    handle(undefined);
  }
}

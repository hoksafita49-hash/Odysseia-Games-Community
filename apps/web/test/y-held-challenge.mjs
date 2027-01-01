import assert from "node:assert/strict";

// 复用正式页面及夹具。只模拟 B 收到的两帧本人投影，不裁决重发首家。
export async function checkHeldChallenge({ p, room, button, socket, handle }) {
  const challenge = button(p, "质疑");
  const messages = [];
  const members = ["A", "B", "C"].map((displayName, seat) => ({
    ...room.members[0],
    displayName,
    seat,
  }));
  function view(version, changed) {
    // D 先离席，B1 C3 A3 B1 C2 A2。B 只可质疑 A。
    // 另一帧跳过重发中间态，A 已离席、C 已出一张，B 可质疑 C。
    const stateVersion = changed ? 10 : 8;
    const counts = changed ? [0, 5, 4, 0] : [0, 3, 0, 0];
    const ranks = changed ? [7, 8, 8, 9, "wild"] : [7, 8, 9];
    return {
      ...room,
      version,
      stateVersion,
      eventSeq: stateVersion,
      gameId: "held-challenge",
      host: 1,
      self: 1,
      members: changed ? members.slice(1) : members,
      serverTime: changed ? 13000 : 12000,
      deadline: changed ? 33000 : 32000,
      game: {
        ...room.game,
        round: changed ? 2 : 1,
        actor: 1,
        players: counts.map((count, seat) => ({
          seat,
          count,
          risk: 10,
          active: seat !== 3 && (!changed || seat !== 0),
        })),
        hand: ranks.map((rank, i) => ({ id: changed ? "2-" + i : "1-" + (7 + i), rank })),
        last: changed ? { seat: 2, count: 1 } : { seat: 0, count: 2 },
        legal: changed ? ["play", "challenge"] : ["challenge"],
      },
    };
  }
  async function show(table, author, status) {
    socket().send("42" + JSON.stringify(["room:state", table]));
    await p.locator(".last").getByText(author, { exact: true }).waitFor();
    await p.getByText(status, { exact: true }).waitFor();
    assert.equal(await p.locator(".face").count(), table.game.hand.length);
    assert(await challenge.isEnabled());
  }
  // 所有写入先扣住回执。若发生误发，正式组件会一直处于 pending，
  // 不能在下一次主动按键之前被即时成功回执掩盖。
  let received = Promise.withResolvers();
  handle((cmd, reply) => {
    messages.push({ cmd, reply });
    received.resolve();
  });
  async function idle(label) {
    await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));
    const enabled = await challenge.isEnabled();
    assert.deepEqual(
      messages.map(({ cmd }) => [cmd.type, cmd.expectedVersion]),
      [],
      label,
    );
    assert(enabled, label + "，质疑按钮应仍然可用");
  }
  async function hold() {
    await challenge.focus();
    assert(await challenge.evaluate((el) => el === document.activeElement));
    await p.keyboard.down("Space");
  }
  async function confirm(table) {
    await p.getByText("质疑请求已发送，等待确认…", { exact: true }).waitFor();
    // 页面可能先渲染等待提示，再由 Playwright 收到命令。
    let timer;
    try {
      await Promise.race([
        received.promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("未收到质疑命令")), 4000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    received = Promise.withResolvers();
    assert.equal(messages.length, 1, "应只发送一次质疑");
    const { cmd, reply } = messages.shift();
    assert.ok(typeof cmd.actionId === "string" && cmd.actionId.length);
    assert.deepEqual(cmd, {
      type: "act",
      actionId: cmd.actionId,
      roomId: table.roomId,
      gameId: table.gameId,
      expectedVersion: table.stateVersion,
      action: { type: "challenge" },
    });
    // 仅确认收包，保持投影不变，便于从同一强制质疑状态比较下一次手势。
    reply({ ok: true, room: table });
    await p.locator(".moves button:enabled").first().waitFor();
    await idle("收到确认后不应重投");
  }
  const before = view(20, false);
  const after = view(22, true);
  try {
    await show(before, "A", "仅你有牌，必须质疑");
    await hold();
    try {
      await idle("同版本按下尚未松开");
      // 让页面真实跳秒，不能因为更新倒计时而销毁仍属于本回合的按钮。
      const second = await p.locator(".felt time").textContent();
      await p.waitForFunction((old) => {
        const clock = document.querySelector(".felt time");
        return clock && clock.textContent !== old;
      }, second);
      assert(await challenge.evaluate((el) => el === document.activeElement), "同回合跳秒保留焦点");
      await idle("同回合跳秒不应自动质疑");
    } finally {
      await p.keyboard.up("Space");
    }
    await confirm(before);
    await hold();
    try {
      await show(after, "C", "跟牌或质疑上一手");
      await idle("更新投影不应自动质疑");
    } finally {
      // 不重新聚焦。允许页面替换按钮或取消旧手势。
      await p.keyboard.up("Space");
    }
    await idle("对 A 按下的空格跨版本松开，不得质疑 C");
    await challenge.press("Space");
    await confirm(after);
    await challenge.press("Enter");
    await confirm(after);
    await challenge.click();
    await confirm(after);
    await challenge.tap();
    await confirm(after);
    console.log("Y 质疑同回合跳秒保焦，Enter、鼠标与触控各一次");
    console.log("Y 质疑键盘检查通过，同版一次、跨版零次、新按键一次");
  } finally {
    handle(undefined);
  }
}

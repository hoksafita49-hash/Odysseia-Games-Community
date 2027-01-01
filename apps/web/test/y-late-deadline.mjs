import assert from "node:assert/strict";

// 仅控制当前文档的单调钟。保留真实 interval、渲染、输入事件和 Socket 回执。
export async function checkLateDeadline({ p, room, members, by, push, handle, previous }) {
  const viewport = p.viewportSize();
  const clock = await p.evaluateHandle(() => {
    const descriptor = Object.getOwnPropertyDescriptor(performance, "now");
    let time = performance.now();
    Object.defineProperty(performance, "now", {
      configurable: true,
      value: () => time,
    });
    return {
      advance(ms) {
        time += ms;
      },
      restore() {
        if (descriptor) Object.defineProperty(performance, "now", descriptor);
        else Reflect.deleteProperty(performance, "now");
      },
    };
  });

  const faces = p.locator(".felt .face");
  const play = by("出牌");
  const timer = p.locator(".felt time");
  const second = (n) => timer.filter({ hasText: new RegExp(`^${n} 秒$`) }).waitFor();
  const pressed = () => p.locator('.felt .face[aria-pressed="true"]').count();

  try {
    for (const [width, height, turnMs, seat] of [
      [320, 568, 20000, 0],
      [320, 568, 40000, 1],
      [1440, 900, 20000, 1],
      [1440, 900, 40000, 0],
    ]) {
      await p.setViewportSize({ width, height });
      const activate = (control) => (width === 320 ? control.tap() : control.press("Enter"));
      const challenge = seat === 1;
      const label = challenge ? "质疑" : "出牌";
      const action = by(label);
      const selected = faces.nth(1);
      const offline = p.locator(challenge ? ".place-1" : ".place-2");
      const pending = p.getByText(`${label}请求已发送，等待确认…`, { exact: true });

      const writes = [];
      const received = Promise.withResolvers();
      handle((cmd, reply) => {
        writes.push({ cmd, reply });
        received.resolve();
      });

      const acquire = async () => {
        let timeout;
        try {
          await Promise.race([
            received.promise,
            new Promise((_, reject) => {
              timeout = setTimeout(() => reject(Error("本次操作未收到对应命令")), 4000);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        assert.equal(writes.length, 1);
      };

      const hand = [7, 8, 8, 9, "wild"].map((rank, i) => ({
        id: `1-${5 * seat + i}`,
        rank,
      }));
      const deadline = 12000 + turnMs;
      const first = {
        ...room,
        roomId: `late-room-${width}-${seat}`,
        gameId: `late-game-${width}-${seat}`,
        version: 20,
        self: seat,
        stateVersion: seat + 1,
        eventSeq: seat + 1,
        turnMs,
        deadline,
        serverTime: deadline - 1000,
        members,
        game: {
          ...room.game,
          round: 1,
          hand,
          actor: seat,
          legal: challenge ? ["play", "challenge"] : ["play"],
          last: challenge ? { seat: 0, count: 1 } : null,
          players: members.map(({ seat }) => ({
            seat,
            active: true,
            count: challenge && seat === 0 ? 4 : 5,
            risk: 10,
          })),
        },
      };

      push(first);
      await second(1);
      assert.equal(await faces.count(), 5);
      await activate(selected);
      assert.equal(await selected.getAttribute("aria-pressed"), "true");
      assert(await action.isEnabled());
      assert(await play.isEnabled());

      // 越过截止 1ms，等待正式组件自己的定时器完成渲染。
      await clock.evaluate((c) => c.advance(1001));
      await second(0);
      assert(await play.isDisabled());
      assert(await action.isDisabled());
      assert.equal(await p.locator(".felt .face:enabled").count(), 0);

      // 旁席离线使房间版本前进，行动版本和原截止不变。
      const late = {
        ...first,
        version: 21,
        serverTime: deadline - 750,
        members: members.map((m) =>
          m.seat === 2
            ? { ...m, online: false, ready: false, reconnectUntil: deadline + 59250 }
            : m,
        ),
      };
      push(late);
      await offline.getByText("离线", { exact: true }).waitFor();

      // 修前若按钮重新开放，实际尝试一次，保留错误写入证据。
      // 扣住回执，避免即时成功掩盖误发。
      const reopened = await action.isEnabled();
      if (reopened) {
        await activate(action);
        await pending.waitFor();
        await acquire();
      }
      await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));
      assert.deepEqual(
        {
          time: await timer.textContent(),
          reopened,
          playDisabled: await play.isDisabled(),
          enabledCards: await p.locator(".felt .face:enabled").count(),
          selected: await pressed(),
          writes: writes.map(({ cmd }) => [cmd.type, cmd.expectedVersion]),
        },
        {
          time: "0 秒",
          reopened: false,
          playDisabled: true,
          enabledCards: 0,
          selected: 0,
          writes: [],
        },
        `${width} 同窗迟到推送不得恢复旧操作 ${label}`,
      );

      // 服务端明确改变截止，剩余 3000ms。原选择不得复活。
      const restored = {
        ...late,
        version: 22,
        serverTime: deadline + 5000,
        deadline: deadline + 8000,
      };
      push(restored);
      await second(3);
      assert.equal(await p.locator(".felt .face:enabled").count(), 5);
      assert.equal(await pressed(), 0);
      assert(await play.isDisabled());
      assert.equal(writes.length, 0);

      // 出牌改选同点数的另一张。质疑不依赖旧选择。
      if (!challenge) {
        await activate(faces.nth(2));
        assert.equal(await selected.getAttribute("aria-pressed"), "false");
        assert.equal(await faces.nth(2).getAttribute("aria-pressed"), "true");
      }
      assert(await action.isEnabled());
      await activate(action);
      await pending.waitFor();
      await acquire();
      const { cmd, reply } = writes[0];
      assert.ok(typeof cmd.actionId === "string" && cmd.actionId.length > 0);
      assert.deepEqual(cmd, {
        type: "act",
        actionId: cmd.actionId,
        roomId: restored.roomId,
        gameId: restored.gameId,
        expectedVersion: restored.stateVersion,
        action: challenge ? { type: "challenge" } : { type: "play", cardIds: [hand[2].id] },
      });
      assert(await play.isDisabled());
      assert(await action.isDisabled());
      // 沿用 held-challenge 的收包对照。只确认收包，不模拟引擎裁决。
      reply({ ok: true, room: restored });
      await p.locator(".felt .face:enabled").first().waitFor();
      assert.equal(writes.length, 1);
      console.log("Y 同窗截止", width, turnMs, label, "迟到零写，恢复后主动操作一次");

      // 独立房间验证主动离席。成功路径不增加原四笔写入。
      const departed = p.locator(challenge ? ".place-2" : ".place-3");
      for (const lag of [0, 751]) {
        const phase = {
          ...first,
          roomId: `depart-${width}-${seat}-${lag}`,
          gameId: `depart-game-${width}-${seat}-${lag}`,
        };
        const sent = [];
        const delivered = Promise.withResolvers();
        handle((cmd) => {
          sent.push([cmd.type, cmd.expectedVersion, cmd.action?.type]);
          delivered.resolve();
        });

        push(phase);
        await second(1);
        await departed.locator("em").waitFor();
        assert.equal(await pressed(), 0);
        await activate(selected);
        assert.equal(await selected.getAttribute("aria-pressed"), "true");
        assert(await play.isEnabled());

        await clock.evaluate((c) => c.advance(250));
        const next = {
          ...phase,
          version: phase.version + 1,
          stateVersion: phase.stateVersion + 1,
          eventSeq: phase.eventSeq + 1,
          serverTime: deadline - 750,
          members: members.filter((m) => m.seat !== 3),
          game: {
            ...phase.game,
            players: phase.game.players.map((m) =>
              m.seat === 3 ? { ...m, active: false, count: 0 } : m,
            ),
          },
        };

        if (lag) {
          await clock.evaluate((c) => c.advance(751));
          await second(0);
          assert.equal(await pressed(), 0);
          assert(await action.isDisabled());
        }

        push(next);
        await departed.getByText("已出局", { exact: true }).waitFor();
        assert.equal(await pressed(), 0, "升游戏版必须清选");

        const enabled = await p.locator(".felt .face:enabled").count();
        if (!lag) {
          // 即时收到新版时，玩家可以重新选择。
          assert.equal(await timer.textContent(), "1 秒");
          assert.equal(enabled, 5);
          assert(await play.isDisabled());
          if (challenge) assert(await action.isEnabled());
          await activate(faces.nth(2));
          assert.equal(await pressed(), 1);
          assert(await play.isEnabled());
          assert.deepEqual(sent, []);
          continue;
        }

        // 修前首手已清选，需要重新选牌才暴露过时出牌。
        // 跟牌席可直接质疑。两者均扣住误发回执。
        const time = await timer.textContent();
        if (!challenge && enabled) await activate(faces.nth(2));
        const reopened = await action.isEnabled();
        if (reopened) {
          await activate(action);
          await pending.waitFor();
          let timeout;
          try {
            await Promise.race([
              delivered.promise,
              new Promise((_, reject) => {
                timeout = setTimeout(() => reject(Error("旁席离开后未收到已发送的命令")), 4000);
              }),
            ]);
          } finally {
            clearTimeout(timeout);
          }
        }
        await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));

        assert.deepEqual(
          { time, enabled, reopened, selected: await pressed(), sent },
          { time: "0 秒", enabled: 0, reopened: false, selected: 0, sent: [] },
          `${width} 旁席离开升游戏版不得重开原截止 ${label}`,
        );
      }
      console.log("Y 旁席离开", width, turnMs, label, "即时清选可重选，迟到零写");
    }

    push(previous);
    await by("取消准备").waitFor();
  } finally {
    handle(undefined);
    try {
      await clock.evaluate((c) => c.restore());
    } finally {
      await clock.dispose();
      if (viewport) await p.setViewportSize(viewport);
    }
  }
}

// NODE_ENV=test ODYSSEIA_FENGHUO_QA=temporary node --test tests/fenghuo/check-players.mjs
// 仅临时七款内存服务和本机真实 WebSocket。房主也使用测试账号，选牌只走该席投影。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { choose, fill } from "./players.mjs";
import { sevenFixture } from "./site.mjs";

test("只按本人投影确认有序目标或观星，错席和无动作禁止生成请求", () => {
  const option = {
    type: "play",
    key: "借刀",
    ids: ["甲"],
    minCards: 1,
    targets: [1, 2],
    minTargets: 2,
    pairs: [[2, 1]],
  };
  const frame = {
    view: {
      seats: 5,
      get players() {
        throw Error("不得取其他席位");
      },
      self: { seat: 3, actions: [option] },
    },
  };
  assert.equal(choose(frame, 1), null);
  assert.deepEqual(choose(frame, 3), { type: "play", key: "借刀", cards: ["甲"], targets: [2, 1] });
  assert.deepEqual(option.targets, [1, 2]);
  frame.view.self.actions = [
    { type: "order", key: "观星", ids: ["乙", "甲"], minCards: 2, targets: [], minTargets: 0 },
  ];
  assert.deepEqual(choose(frame, 3), {
    type: "order",
    key: "观星",
    cards: ["乙", "甲"],
    targets: [],
    split: 2,
  });
  frame.view.self.actions = [];
  assert.equal(choose(frame, 3), null);
  assert.equal(choose({ view: { self: null } }, 3), null);
});
test("补席遇到只能放弃的反制等待服务端收窗，其他可选应答仍照常处理", () => {
  const pass = { type: "pass", key: "pass", ids: [], minCards: 0, targets: [], minTargets: 0 };
  const skip = { type: "pass", key: "pass", cards: [], targets: [] };
  for (const seats of [5, 8]) {
    const self = { seat: 1, actions: [pass] };
    const frame = { view: { seats, stage: "counter", self } };
    assert.equal(choose(frame, 1), null);
    self.actions = [{ ...pass, type: "respond", key: "无懈", ids: ["甲"], minCards: 1 }, pass];
    assert.deepEqual(choose(frame, 1), skip);
    self.actions = [pass];
    frame.view.stage = "respond";
    assert.deepEqual(choose(frame, 1), skip);
  }
});
test("补席只接受本机临时服务、独立合成身份及两个身份桌型", async () => {
  const origin = "http://127.0.0.1:5173";
  const guest = {
    cookies: { od_session: "sample" },
    csrfToken: "synthetic",
    invitationIntent: "synthetic",
  };
  await assert.rejects(
    fill({ url: origin, origin, users: [guest, guest], game: "fh8" }),
    /参数不正确/,
  );
  await assert.rejects(fill({ url: origin, origin, users: [guest], game: "x1" }), /参数不正确/);
  for (const url of [
    "https://other.invalid",
    "http://127.0.0.1:3000/path",
    "http://localhost:3000",
  ]) {
    await assert.rejects(fill({ url, origin, users: [], game: "fh5" }), /仅允许本机/);
  }
});

for (const [game, n, mode] of [
  ["fh5", 5, "public"],
  ["fh8", 8, "friends"],
]) {
  test(`合成补席 ${n} 人 ${mode}，完整开局、终局及原桌再来一局`, async () => {
    const { prepareLocalSeven, cleanup, localSevenConfig } = await sevenFixture();
    const credentials = { postgresPassword: "a".repeat(48), redisPassword: "b".repeat(48) };
    const { app, qa, host } = await prepareLocalSeven(credentials);
    let group, owner;
    try {
      const origin = localSevenConfig(credentials).origin;
      const url = await app.listen({ host, port: 0 });
      const [user, ...users] = await Promise.all(
        Array.from({ length: n }, (_, i) => qa.login(i + (n === 5 ? 1 : 11))),
      );
      const { io } = createRequire(new URL("../../apps/server/package.json", import.meta.url))(
        "socket.io-client",
      );
      owner = io(url, {
        auth: {
          csrfToken: user.csrfToken,
          invitationIntent: user.invitationIntent,
          catalog: "seven",
          publicView: 1,
          d1SeatActions: 1,
        },
        extraHeaders: {
          cookie: Object.entries(user.cookies)
            .map(([name, value]) => `${name}=${value}`)
            .join("; "),
          origin,
        },
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
      });
      await new Promise((resolve, reject) => {
        owner.once("connect", resolve);
        owner.once("connect_error", reject);
      });
      const ask = (name, payload) => owner.timeout(5000).emitWithAck(name, payload);
      const command = async (data) => {
        const r = await ask("room:command", data);
        assert.ok(r.ok, r.code);
        return r.room;
      };
      await command({ type: "sync" });
      const { selected: areaId } = await ask("web:areas", {});
      const state = async (input) => {
        const r = await ask("web:lobby", { areaId, input });
        assert.ok(r.ok, r.code);
        return r.state;
      };
      group = await fill({ url, origin, users, game, fast: true });
      const { seat } = await state({ type: "create", game, mode, actionId: randomUUID() });
      if (mode === "friends") {
        const { results } = await state({ type: "search", query: "合成玩家" });
        const targetIds = results.players.map((p) => p.id);
        assert.equal(targetIds.length, n - 1);
        await state({
          type: "invite",
          via: "web",
          targetIds,
          roomId: seat.roomId,
          actionId: randomUUID(),
        });
      }
      let first,
        finished = false,
        steps = 0;
      let deadline = Date.now() + 150000;
      const hardLimit = deadline + 720000;
      let counterVersion;
      let room = await command({ type: "sync" });
      owner.on("room:state", (update) => {
        room = update;
      });
      while (Date.now() < deadline) {
        await wait(80);
        if (!room) continue;
        const { roomId, gameId, phase, readyEpoch } = room;
        const base = { roomId, gameId, actionId: randomUUID() };
        if (
          phase === "waiting" &&
          room.members.length === n &&
          !room.members.find((p) => p.seat === room.self).ready
        )
          await command({ ...base, type: "ready", readyEpoch, ready: true });
        if (phase === "playing") {
          if (!first) first = gameId;
          if (gameId !== first) {
            assert.ok(finished);
            break;
          }
          // 未自动代答的反制需要等房间走钟，同窗补帧不重复计时。
          if (room.frame.view.stage === "counter" && room.stateVersion !== counterVersion) {
            counterVersion = room.stateVersion;
            deadline = Math.min(hardLimit, deadline + 5000);
          }
          const action = choose(room.frame, room.self);
          if (action) {
            await command({ ...base, type: "act", expectedVersion: room.stateVersion, action });
            steps++;
          }
        }
        if (phase === "finished" && !finished) {
          finished = true;
          await command({ ...base, type: "again", readyEpoch });
        }
      }
      const result = group.status();
      assert.ok(
        finished && room?.phase === "playing" && room.gameId !== first,
        JSON.stringify(result),
      );
      assert.ok(steps);
      assert.equal(new Set(result.map((p) => p.seat)).size, n - 1);
      for (const p of result) {
        assert.equal(p[mode === "friends" ? "accepted" : "joined"], 1);
        assert.ok(
          p.ready > 0 && p.actions > 0 && p.finished === 1 && p.again === 1 && !p.error,
          JSON.stringify(p),
        );
      }
    } finally {
      group?.close();
      owner?.disconnect();
      try {
        await app.close();
      } finally {
        cleanup();
      }
    }
  });
}

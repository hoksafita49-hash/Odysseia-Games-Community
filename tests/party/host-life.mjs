import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import * as chess from "@odysseia/xiangqi";
import { harness, mj, slots, web } from "../free-v2-15/check-support.mjs";

const idle = 30 * 60_000;
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function table(game = "m2") {
  const x = game === "x1";
  const h = harness(
    {
      game,
      count: x ? 2 : 4,
      input: (gameId) =>
        x
          ? { gameId, ruleVersion: "X1", clock: "standard" }
          : { gameId, mode: "free", ruleVersion: "M2-R0.3", timing: "standard" },
    },
    x ? chess : mj,
  );
  const users = slots(5);
  let api = await h.open();
  const player = (i) => users[i].id;
  const view = (i) => api.view(player(i));
  const send = (i, c) => api.command(users[i], c, () => true);
  const origin = await send(0, {
    type: "create",
    actionId: randomUUID(),
    game,
    mode: "free",
    preset: "standard",
  });
  const { roomId, locator } = origin.room;
  const presence = (i, online) => api.presence(player(i), online);
  const act = (i, type, extra = {}) => ({
    type,
    roomId,
    gameId: view(i).gameId,
    actionId: randomUUID(),
    ...(type === "leave" ? {} : { readyEpoch: view(i).readyEpoch }),
    ...extra,
  });
  return {
    h,
    view,
    send,
    act,
    presence,
    player,
    pulse: () => api.pulse(),
    joinOld: (i) => api.joinDigest(users[i], digest(locator)),
    async enter(i, host = 0) {
      assert(await api.joinDigest(users[i], digest(view(host).locator)));
      await presence(i, true);
    },
    async leave(i) {
      const left = await send(i, act(i, "leave"));
      assert(left.ok && left.room === null);
    },
    async restart(at, adjust) {
      await api.pause();
      adjust?.(h.rows.get(roomId).snapshot);
      h.set(at);
      api = await h.open();
      api.assertRestored();
    },
  };
}

test("仅准备状态实变续期，原号、同值、同席重入、心跳及断线恢复均不续期", async () => {
  const t = await table();
  t.h.set(1000);
  const ready = t.act(0, "ready", { ready: true });
  assert((await t.send(0, ready)).ok);
  t.h.set(idle);
  await t.pulse();
  assert(t.view(0));
  await t.presence(0, false);
  await t.presence(0, true);
  assert(await t.joinOld(0));
  assert((await t.send(0, ready)).ok);
  assert((await t.send(0, t.act(0, "ready", { ready: false }))).ok);
  t.h.set(idle + 999);
  assert((await t.send(0, { type: "sync" })).room);
  const late = t.act(0, "ready", { ready: true });
  t.h.set(idle + 1000);
  assert.equal((await t.send(0, late)).code, "STALE");
  assert.equal(await t.h.db.receipt(t.player(0), late.actionId), null);
  assert.equal(t.h.rows.size, 0);
  const reread = await t.send(0, ready);
  assert(reread.ok && reread.room === null);
  assert.equal(await t.joinOld(1), false);
});

test("新成员和主动离开续期，保座到期自动离席不续期，轮询释放剩余席位", async () => {
  const t = await table();
  t.h.set(idle - 1);
  await t.enter(1);
  await t.enter(2);
  t.h.set(2 * idle - 2);
  await t.leave(1);
  await t.presence(2, false);
  t.h.set(3 * idle - 3);
  await t.pulse();
  assert.equal(t.view(0).members.length, 1);
  t.h.set(3 * idle - 2);
  await t.pulse();
  assert.equal(t.h.rows.size, 0);
  assert(t.view(0) === null);
});

test("回收同刻先上线再离席，只有一次全房释放，不能先发布过期房态", async () => {
  const t = await table();
  await t.enter(1);
  t.h.set(idle - 1);
  await t.presence(0, false);
  const leave = t.act(0, "leave");
  const saves = [];
  const save = t.h.db.save;
  t.h.db.save = async (change) => {
    saves.push([change.event.kind, change.members.length, change.receipts.length]);
    await save(change);
  };
  t.h.set(idle);
  const [, answer] = await Promise.all([t.presence(0, true), t.send(0, leave)]);
  assert.equal(answer.code, "STALE");
  assert.deepEqual(saves, [["boundary", 0, 0]]);
  assert(t.view(0) === null && t.view(1) === null);
});

test("退房按加入先后跳过离线席，补入低号席不能插队，最后一人离开立即解散", async () => {
  const t = await table();
  for (const i of [1, 2, 3]) await t.enter(i);
  await t.leave(1);
  await t.enter(4);
  assert.equal(t.view(4).self, 1);
  await t.presence(2, false);
  await t.leave(0);
  assert.equal(t.view(3).host, 3);
  assert(t.view(3).locator);
  assert(t.view(4).locator === null);
  await t.presence(2, true);
  assert.equal(t.view(2).host, 3);
  for (const i of [4, 2, 3]) await t.leave(i);
  assert.equal(t.h.rows.size, 0);
});

test("无人在线时不向离线席发邀请，首位恢复者接任，原普通保座期不延长", async () => {
  const t = await table();
  await t.enter(1);
  await t.enter(2);
  await t.presence(1, false);
  await t.presence(2, false);
  await t.leave(0);
  assert(t.view(1).locator === null);
  await t.restart(86_400_000);
  await t.presence(2, true);
  assert.equal(t.view(2).host, 2);
  assert(web.matchesRoom(t.view(2), t.view(2).epoch));
  t.h.set(86_460_000);
  await t.pulse();
  assert(t.view(1) === null);
  assert(t.view(2).locator);
});

test("房主断线 119999ms 可恢复，重复离线不续，120000ms 同刻先移交再处理上线", async () => {
  const t = await table();
  await t.enter(1);
  await t.enter(2);
  await t.presence(0, false);
  assert.equal(t.view(1).members[0].reconnectUntil, 120000);
  t.h.set(119999);
  await t.presence(0, true);
  assert.equal(t.view(0).host, 0);
  await t.presence(0, false);
  t.h.set(239998);
  await t.presence(0, false);
  await t.presence(1, false);
  assert.equal(t.view(2).host, 0);
  t.h.set(239999);
  await t.presence(0, true);
  assert(t.view(0) === null);
  assert.equal(t.view(2).host, 2);
  assert.equal(await t.joinOld(0), false);
});

test("停点冻结两种剩余时间，重启不重置空闲期限", async () => {
  const t = await table();
  await t.enter(1);
  t.h.set(idle - 150000);
  await t.presence(0, false);
  t.h.set(idle - 50000);
  await t.restart(86_400_000);
  await t.presence(1, true);
  assert.equal(t.view(1).members[0].reconnectUntil, 86_420_000);
  t.h.set(86_420_000);
  await t.pulse();
  assert.equal(t.view(1).host, 1);
  t.h.set(86_449_999);
  await t.pulse();
  assert(t.view(1));
  t.h.set(86_450_000);
  await t.pulse();
  assert.equal(t.h.rows.size, 0);
});

test("旧等待快照仅补一次空闲期限，原有保座截止不被重签", async () => {
  const t = await table();
  await t.enter(1);
  await t.restart(10000, (r) => {
    delete r.waitingUntil;
    r.members[0].until = 30000;
  });
  await t.presence(1, true);
  assert.equal(t.view(1).members[0].reconnectUntil, 40000);
  t.h.set(40000);
  await t.pulse();
  assert.equal(t.view(1).host, 1);
  await t.restart(90000);
  await t.presence(1, true);
  t.h.set(90000 + idle - 30000);
  await t.pulse();
  assert(t.view(1) === null);
});

test("等待截止类型错误或在线房伪造待移交标志时，拒绝发布和自动恢复", async () => {
  for (const fields of [{ waitingUntil: "1000" }, { awaitingHost: true }]) {
    const t = await table();
    await assert.rejects(
      t.restart(10000, (r) => Object.assign(r, fields)),
      /房间未完整恢复/,
    );
    assert(t.view(0) === null);
  }
});

test("象棋开局撤销等待期限，局内断线沿用棋钟；结算回等待房重新计时", async () => {
  const t = await table("x1");
  await t.enter(1);
  assert((await t.send(0, t.act(0, "ready", { ready: true }))).ok);
  t.h.set(idle - 1);
  const started = await t.send(1, t.act(1, "ready", { ready: true }));
  assert.equal(started.room.phase, "playing");
  await t.presence(0, false);
  t.h.set(idle + 120000);
  await t.pulse();
  assert.equal(t.view(0).members[0].reconnectUntil, null);
  assert.equal(t.view(1).frame.clock.deadline, started.room.frame.clock.deadline);
  await t.leave(1);
  assert.equal(t.view(0).phase, "finished");
  assert.equal(t.view(0).members[0].reconnectUntil, idle + 180000);
  await t.presence(0, true);
  assert.equal((await t.send(0, t.act(0, "again"))).room.phase, "waiting");
  t.h.set(2 * idle + 120000);
  await t.pulse();
  assert(t.view(0) === null);
});

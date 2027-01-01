import { randomUUID } from "node:crypto";
import type { RoomCommand } from "@odysseia/core/room";
import type { RoomJournal } from "@odysseia/database/rooms";
import type { Action } from "@odysseia/game-sdk";
import { expect, it } from "vitest";
import { type Player, PrivateRooms } from "../src/rooms.js";

import { engine } from "./room-fixture.js";

function fixture(rules = engine) {
  const data = new Map<string, Parameters<RoomJournal["save"]>[0]>();
  const receipts = new Map<string, string>();
  const journal: RoomJournal = {
    async load() {
      return [...data.values()].map((d) => structuredClone(d.record));
    },
    async receipt(owner, id) {
      return receipts.get(owner + id) ?? null;
    },
    async save(change) {
      const { record, receipts: accepted } = change;
      for (const receipt of accepted)
        receipts.set(receipt.owner + receipt.actionId, receipt.digest);
      data.set(record.id, structuredClone(change));
    },
  };
  let now = 100000;
  const create = () => new PrivateRooms(rules, journal, () => now);
  const users = Array.from({ length: 5 }, (_, i) => ({
    id: randomUUID(),
    displayName: `玩家${i}`,
  }));
  const user = (i: number): Player => {
    const p = users[i];
    if (!p) throw Error("缺席");
    return p;
  };
  return {
    create,
    user,
    tick: (ms: number) => {
      now += ms;
    },
    journal,
    data,
  };
}
async function lobby(rules = engine) {
  const f = fixture(rules),
    r = f.create();
  await r.start();
  const doCmd = (i: number, c: RoomCommand<Action>) => r.command(f.user(i), c);
  const made = await doCmd(0, { type: "create", turnMs: 20000, actionId: randomUUID() });
  if (!made.ok || !made.room?.locator) throw Error("创建失败");
  const { locator, roomId } = made.room;
  for (const i of [1, 2, 3]) {
    expect(await r.join(f.user(i), locator)).toBe(true);
    await r.presence(f.user(i).id, true);
  }
  expect(await r.join(f.user(4), locator)).toBe(false);
  const epoch = () => {
    const view = r.view(f.user(0).id);
    if (!view) throw Error("缺少房间");
    return view.readyEpoch;
  };
  return { ...f, r, doCmd, roomId, locator, epoch };
}
async function table(rules = engine) {
  const f = await lobby(rules),
    { r, doCmd, roomId, epoch } = f;
  for (const i of [0, 1, 2, 3]) {
    const v = await doCmd(i, {
      type: "ready",
      readyEpoch: epoch(),
      actionId: randomUUID(),
      roomId,
      ready: true,
      gameId: null,
    });
    expect(v.ok && v.room?.phase).toBe(i === 3 ? "playing" : "waiting");
  }
  const v = r.view(f.user(0).id);
  if (!v?.gameId) throw Error("未开局");
  const act = {
    type: "act" as const,
    actionId: randomUUID(),
    gameId: v.gameId,
    roomId,
    expectedVersion: v.stateVersion,
    action: { type: "challenge" as const },
  };
  return { ...f, r, v, act, doCmd };
}
it("四人唯一席位、本人投影、迟到与并发动作去重", async () => {
  const { r, user, doCmd, act, v } = await table();
  expect(v.game?.hand[0]?.id).toBe("only-0");
  expect(JSON.stringify(r.view(user(1).id))).not.toContain("only-0");
  expect((await doCmd(1, act)).ok).toBe(false);
  const both = await Promise.all([doCmd(0, act), doCmd(0, act)]);
  expect(both.every((x) => x.ok)).toBe(true);
  expect(r.view(user(0).id)?.stateVersion).toBe(v.stateVersion + 1);
  expect((await doCmd(0, { ...act, expectedVersion: 3 })).ok).toBe(false);
  expect((await doCmd(0, { ...act, actionId: randomUUID() })).ok).toBe(false);
});
it("掉线恢复不重置时钟，平台重启保留剩余时间，恰到截止超时一次", async () => {
  const { r, tick, user, v, act, create } = await table();
  tick(3000);
  await r.presence(user(0).id, false);
  tick(9000);
  await r.presence(user(0).id, true);
  await r.pause();
  tick(30000);
  const resumed = create();
  await resumed.start();
  await resumed.presence(user(0).id, true);
  const restored = resumed.view(user(0).id);
  expect((restored?.deadline ?? 0) - (restored?.serverTime ?? 0)).toBe(8000);
  tick(8000);
  expect((await resumed.command(user(0), act)).ok).toBe(false);
  await resumed.pulse();
  await resumed.pulse();
  expect(resumed.view(user(0).id)?.stateVersion).toBe(v.stateVersion + 1);
});
it("终局四席再确认生成新局，拒绝旧局输入", async () => {
  const { doCmd, r, user, v, act, tick } = await table();
  await doCmd(0, act);
  tick(20000);
  await r.pulse();
  expect(r.view(user(0).id)?.result?.winner).toBe(1);
  for (const i of [0, 1, 2, 3])
    expect(
      (
        await doCmd(i, {
          type: "again",
          readyEpoch: r.view(user(i).id)?.readyEpoch ?? 0,
          actionId: randomUUID(),
          roomId: v.roomId,
          gameId: v.gameId,
        })
      ).ok,
    ).toBe(true);
  expect(r.view(user(0).id)?.gameId).not.toBe(v.gameId);
  expect((await doCmd(0, { ...act, actionId: randomUUID() })).ok).toBe(false);
});

it.each([false, true])("同毫秒离席和操作只裁决一次，离席先到=%s", async (leaveFirst) => {
  const { doCmd, act, r, user, v } = await table();
  const quit = () =>
    doCmd(0, { type: "leave", actionId: randomUUID(), roomId: v.roomId, gameId: v.gameId });
  const move = () => doCmd(0, act);
  const replies = await Promise.all(leaveFirst ? [quit(), move()] : [move(), quit()]);
  expect(replies.every((x) => x.ok)).toBe(true);
  expect(r.view(user(0).id)).toBeNull();
  expect(r.view(user(1).id)?.stateVersion).toBe(v.stateVersion + 1);
  expect(r.view(user(1).id)?.game?.actor).toBe(1);
});
it("平台重叠暂停不重复扣时，恢复截止恰到不得抢回", async () => {
  const { r, user, tick } = await table();
  await r.presence(user(2).id, false);
  tick(7000);
  await r.pause();
  tick(5000);
  await r.pause();
  tick(5000);
  await r.resume();
  const view = r.view(user(0).id);
  expect((view?.deadline ?? 0) - (view?.serverTime ?? 0)).toBe(13000);
  expect(
    (view?.members.find((m) => m.seat === 2)?.reconnectUntil ?? 0) - (view?.serverTime ?? 0),
  ).toBe(53000);
  tick(53000);
  await r.presence(user(2).id, true);
  expect(r.view(user(2).id)).toBeNull();
});
it("同一账户并发兑换两个有效房间仅落一个座，另一个房间仍正常", async () => {
  const { create, user } = fixture(),
    r = create();
  const invite = async (i: number) => {
    const made = await r.command(user(i), {
      type: "create",
      actionId: randomUUID(),
      turnMs: 20000,
    });
    if (!made.ok || !made.room?.locator) throw Error("建房失败");
    return made.room.locator;
  };
  const refs = await Promise.all([invite(0), invite(1)]);
  const joined = await Promise.all(refs.map((ref) => r.join(user(2), ref)));
  expect(joined.filter(Boolean)).toHaveLength(1);
  expect(
    (r.view(user(0).id)?.members.length ?? 0) + (r.view(user(1).id)?.members.length ?? 0),
  ).toBe(3);
});

it("换人清空全部准备，拒绝旧名单和缺少轮次的确认", async () => {
  const { r, user, doCmd, roomId, locator, epoch } = await lobby();
  const initial = epoch();
  const ready = (i: number, readyEpoch = epoch()) =>
    doCmd(i, {
      type: "ready",
      ready: true,
      readyEpoch,
      actionId: randomUUID(),
      roomId,
      gameId: null,
    });
  for (const i of [0, 1, 2]) expect((await ready(i)).ok).toBe(true);
  expect((await doCmd(3, { type: "leave", actionId: randomUUID(), roomId, gameId: null })).ok).toBe(
    true,
  );
  expect(await r.join(user(4), locator)).toBe(true);
  await r.presence(user(4).id, true);
  expect(r.view(user(0).id)?.members.map((m) => m.ready)).toEqual([false, false, false, false]);
  expect(epoch()).toBeGreaterThan(initial);
  expect(await ready(0, initial)).toEqual({ ok: false, code: "STALE" });
  expect(
    await r.command(user(0), {
      type: "ready",
      ready: true,
      actionId: randomUUID(),
      roomId,
      gameId: null,
    }),
  ).toEqual({ ok: false, code: "BAD_COMMAND" });
  expect(await ready(4)).toMatchObject({ ok: true, room: { phase: "waiting" } });
  for (const i of [0, 1, 2]) await ready(i);
  expect(r.view(user(0).id)?.phase).toBe("playing");
});
it("再来一局时有人离席，旧确认全部作废", async () => {
  const { r, user, doCmd, v, act, tick, epoch } = await table();
  await doCmd(0, act);
  tick(20000);
  await r.pulse();
  const readyEpoch = epoch();
  const again = {
    type: "again" as const,
    actionId: randomUUID(),
    gameId: v.gameId,
    roomId: v.roomId,
    readyEpoch,
  };
  expect((await doCmd(0, again)).ok).toBe(true);
  await doCmd(3, { type: "leave", actionId: randomUUID(), roomId: v.roomId, gameId: v.gameId });
  expect(r.view(user(0).id)?.members.every((m) => !m.ready)).toBe(true);
  expect(await doCmd(1, { ...again, actionId: randomUUID() })).toEqual({
    ok: false,
    code: "STALE",
  });
  expect(await doCmd(0, { ...again, actionId: randomUUID(), readyEpoch: epoch() })).toMatchObject({
    ok: true,
    room: { phase: "waiting" },
  });
});
// 只模拟离席人数，便于隔离测试房间的合批与持久化边界。
const ongoing: typeof engine = {
  ...engine,
  leave: (s, seats) => ({ state: { ...s, count: s.count - seats.length }, events: [] }),
  timeout: (s, _timer, x) => ({
    state: { ...s, count: s.count - (x.leaving?.length ?? 0), deadline: x.now + 20000 },
    events: [],
  }),
  timer: (s) => (s.count <= -3 ? null : { deadline: s.deadline, generation: 0 }),
  finish: (s) =>
    s.count === -4
      ? {
          winner: null,
          reason: "all-left",
          placements: [[0, 1, 2, 3]],
          denominator: "1",
          netNumerators: ["0", "0", "0", "0"],
        }
      : s.count === -3
        ? engine.finish({ ...s, count: 2 })
        : null,
};
it.each(["主动", "掉线"])("%s离席只停止投影，重启仍占席至终态提交", async (kind) => {
  const { r, user, v, doCmd, create, tick, data } = await table(ongoing);
  const leave = () => ({
    type: "leave" as const,
    roomId: v.roomId,
    gameId: v.gameId,
    actionId: randomUUID(),
  });
  if (kind === "主动") await doCmd(3, leave());
  else {
    await r.presence(user(3).id, false);
    tick(60000);
    await r.pulse();
  }
  expect(r.view(user(3).id)).toBeNull();
  expect(data.get(v.roomId)?.members).toHaveLength(4);
  const make = () => ({ type: "create" as const, turnMs: 20000 as const, actionId: randomUUID() });
  expect((await doCmd(3, make())).ok).toBe(false);
  await r.pause();
  tick(5000);
  const after = create();
  await after.start();
  expect((await after.command(user(3), make())).ok).toBe(false);
  expect(after.view(user(3).id)).toBeNull();
  for (const i of [0, 2]) await after.presence(user(i).id, true);
  await Promise.all([0, 2].map((i) => after.command(user(i), leave())));
  expect(after.view(user(1).id)?.phase).toBe("finished");
  expect(data.get(v.roomId)?.members).toEqual([{ id: user(1).id, seat: 1 }]);
  expect((await after.command(user(3), make())).ok).toBe(true);
});
it.each(["sync", "presence", "pulse", "reverse", "only"])(
  "第60秒离席、断线窗和行动截止只裁一次，入口 %s",
  async (trigger) => {
    const { r, v, doCmd, user, tick, data } = await table(ongoing);
    const leave = (i: number) =>
      doCmd(i, { type: "leave", actionId: randomUUID(), roomId: v.roomId, gameId: v.gameId });
    await Promise.all([leave(2), leave(3)]);
    await r.presence(user(0).id, false);
    tick(60000);
    const sync = () => doCmd(1, { type: "sync" });
    const other = () =>
      trigger === "presence"
        ? r.presence(user(0).id, true)
        : trigger === "pulse"
          ? r.pulse()
          : trigger === "only"
            ? Promise.resolve()
            : sync();
    const first = trigger === "reverse" ? undefined : other();
    const result = leave(1);
    await Promise.all([first, result, trigger === "reverse" ? sync() : undefined]);
    expect(await result).toEqual({ ok: true, room: null });
    expect(data.get(v.roomId)?.record.snapshot).toMatchObject({
      members: [],
      result: { winner: null, reason: "all-left" },
      stateVersion: 5,
    });
  },
);
it("停机前七秒没有写入，持久停点保留两钟，重叠暂停只计一次", async () => {
  const { r, create, tick, user } = await table();
  await r.presence(user(2).id, false);
  tick(7000);
  await r.pause();
  tick(5000);
  await r.pause();
  tick(5000);
  const next = create();
  await next.start();
  const view = next.view(user(0).id);
  if (!view) throw Error("未能恢复");
  expect((view.deadline ?? 0) - view.serverTime).toBe(13000);
  expect((view.members.find((m) => m.seat === 2)?.reconnectUntil ?? 0) - view.serverTime).toBe(
    53000,
  );
});
it("缺少停点证据的在局快照先隔离，禁止补时间、裁决或重占", async () => {
  const { create, user, tick } = await table();
  tick(7000);
  const next = create();
  await next.start();
  tick(60000);
  await next.pulse();
  expect(next.view(user(0).id)).toBeNull();
  expect(await next.command(user(0), { type: "sync" })).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(
    (await next.command(user(0), { type: "create", turnMs: 20000, actionId: randomUUID() })).ok,
  ).toBe(false);
});

it("终局快照也必须经引擎校验，不兼容时拒绝启动且不覆盖原记录", async () => {
  const { doCmd, act, r, tick, journal } = await table();
  await doCmd(0, act);
  tick(20000);
  await r.pulse();
  await r.pause();
  const before = await journal.load();
  expect(before[0]?.snapshot).toMatchObject({ result: { winner: 1 } });
  const reader = new PrivateRooms(
    {
      ...engine,
      restore() {
        throw Error("引擎快照不兼容");
      },
    },
    journal,
  );
  await expect(reader.start()).rejects.toThrow("引擎快照不兼容");
  expect(await journal.load()).toEqual(before);
});

// 模拟数据库已受理但保存调用仍未返回，保留可控的断线时点。
async function saving(beforeWrite = false, lost = false) {
  const f = fixture(),
    runtime = f.create(),
    owner = f.user(0);
  await runtime.start();
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
  const { open: unblock, waiting: gate } = latch(),
    { open: entered, waiting: started } = latch();
  const save = f.journal.save;
  let writes = 0;
  f.journal.save = async (change) => {
    if (change.receipts[0]?.actionId !== input.actionId) return save(change);
    writes++;
    if (!beforeWrite) await save(change);
    entered();
    await gate;
    if (beforeWrite) await save(change);
    if (lost) throw Error("提交后异常");
  };
  const creating = runtime.command(owner, input);
  await started;
  return { ...f, runtime, owner, input, unblock, creating, writes: () => writes };
}

it.each([true, false])("建房保存中断开，按原时点释放且旧号不复活，尚未写入 %s", async (before) => {
  const { runtime, owner, input, unblock, creating, tick, user, writes } = await saving(before);
  tick(8000);
  const gone = runtime.presence(owner.id, false);
  tick(59999);
  unblock();
  await Promise.all([creating, gone]);
  await runtime.pulse();
  expect(runtime.view(owner.id)?.members[0]).toMatchObject({
    online: false,
    reconnectUntil: 168000,
  });
  const other = await runtime.command(user(1), { ...input, actionId: randomUUID() });
  if (!other.ok || !other.room?.locator) throw Error("缺少邀请");
  expect(await runtime.join(owner, other.room.locator)).toBe(false);
  tick(1);
  await runtime.pulse();
  expect(runtime.view(owner.id)).toBeNull();
  expect(await runtime.command(owner, input)).toEqual({ ok: true, room: null });
  expect(writes()).toBe(1);
  expect(await runtime.join(owner, other.room.locator)).toBe(true);
});

it.each([59999, 60000])("存储延迟跨截止，按接管受理时间 %i 裁决", async (elapsed) => {
  const { runtime, owner, unblock, creating, tick } = await saving();
  const gone = runtime.presence(owner.id, false);
  tick(elapsed);
  const back = runtime.presence(owner.id, true);
  tick(10000);
  unblock();
  await Promise.all([creating, gone, back]);
  await runtime.pulse();
  if (elapsed === 59999) expect(runtime.view(owner.id)?.members[0]?.online).toBe(true);
  else expect(runtime.view(owner.id)).toBeNull();
});

it("首次保存落库后抛错，原号及换端同步不返回成功空房，不二次落位", async () => {
  const { create, journal, user, data } = fixture(),
    r = create(),
    owner = user(0);
  await r.start();
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
  const save = journal.save;
  let writes = 0;
  journal.save = async (change) => {
    writes++;
    await save(change);
    throw Error("丢失提交响应");
  };
  const first = await r.command(owner, input).catch(() => null);
  if (first?.ok) expect(first.room).not.toBeNull();
  const id = [...data.keys()][0];
  expect(id).toBeDefined();
  await r.presence(owner.id, true);
  for (const cmd of [input, { type: "sync" }]) {
    expect(await r.command(owner, cmd)).toMatchObject({
      ok: true,
      room: { roomId: id, version: 1 },
    });
  }
  expect(await r.command(owner, { ...input, turnMs: 40000 })).toMatchObject({
    ok: false,
    code: "STALE",
  });
  expect((await r.command(owner, { ...input, actionId: randomUUID() })).ok).toBe(false);
  expect(writes).toBe(1);
  const restored = create();
  await restored.start();
  expect(await restored.command(owner, input)).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(writes).toBe(1);
});

it.each([false, true])("未提交建房失败，查证不可用 %s 时不能声称空房", async (unavailable) => {
  const { create, journal, user } = fixture(),
    r = create(),
    owner = user(0);
  await r.start();
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
  const { save, receipt } = journal;
  journal.save = async () => {
    if (unavailable)
      journal.receipt = async () => {
        throw Error("查证不可用");
      };
    throw Error("保存失败");
  };
  await expect(r.command(owner, input)).rejects.toThrow();
  journal.save = save;
  journal.receipt = receipt;
  if (unavailable) {
    expect(await r.command(owner, { type: "sync" })).toEqual({ ok: false, code: "UNAVAILABLE" });
    expect((await r.command(owner, input)).ok).toBe(false);
  } else expect((await r.command(owner, input)).ok).toBe(true);
});
it("动作提交后丢确认，重启同键只读原结果，异参与旧端迟到不改行动钟", async () => {
  const { r, act, user, tick, create } = await table();
  const p = user(0);
  expect((await r.command(p, act)).ok).toBe(true);
  const prior = r.view(p.id);
  if (!prior?.deadline) throw Error("缺少行动截止");
  tick(3000);
  await r.pause();
  tick(15000);
  const next = create();
  await next.start();
  await next.presence(p.id, true);
  const before = next.view(p.id);
  expect(before?.stateVersion).toBe(prior.stateVersion);
  expect(before?.deadline).toBe(prior.deadline + 15000);
  expect(await next.command(p, act)).toEqual({ ok: true, room: before });
  expect((await next.command(p, { ...act, expectedVersion: act.expectedVersion + 1 })).ok).toBe(
    false,
  );
  expect((await next.command(p, act, () => false)).ok).toBe(false);
  expect(next.view(p.id)).toStrictEqual(before);
});
it.each(["已落库", "待查证", "先返回"])(
  "在途建房正常停机仅保存一个停点，重启同号恢复 %s",
  async (mode) => {
    const { runtime, owner, input, unblock, creating, tick, create, data, journal, writes, user } =
      await saving(false, mode === "待查证");
    if (mode === "先返回") {
      unblock();
      await creating;
    }
    tick(5000);
    const pause = runtime.pause(),
      duplicate = runtime.pause();
    tick(2000);
    unblock();
    await Promise.all([creating, pause, duplicate]);
    const [saved] = [...data.values()];
    expect(saved?.record.revision).toBe(2);
    expect(saved?.record.snapshot).toMatchObject({ stop: { pausedAt: 105000, logicalAt: 105000 } });
    expect((await runtime.command(user(1), { ...input, actionId: randomUUID() })).ok).toBe(false);
    expect(await journal.load()).toHaveLength(1);
    const restored = create();
    await restored.start();
    await restored.presence(owner.id, true);
    for (const request of [{ type: "sync" }, input])
      expect(await restored.command(owner, request)).toMatchObject({
        ok: true,
        room: { phase: "waiting", roomId: saved?.record.id },
      });
    expect(writes()).toBe(1);
  },
);

it("建房尚在读取回执时停机，迟到请求不得新写无停点房间", async () => {
  const { journal, create, user } = fixture(),
    rooms = create();
  await rooms.start();
  let enter = () => {},
    release = () => {};
  const reading = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  journal.receipt = async () => {
    enter();
    await gate;
    return null;
  };
  const input = { type: "create", turnMs: 20000, actionId: randomUUID() };
  const pending = rooms.command(user(0), input);
  await reading;
  const stop = rooms.pause();
  release();
  await stop;
  expect(await pending).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(await rooms.command(user(1), input)).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(await journal.load()).toEqual([]);
  await rooms.resume();
  expect((await rooms.command(user(0), input)).ok).toBe(true);
});

function outcome(reply: Awaited<ReturnType<PrivateRooms<unknown>["command"]>>) {
  return reply.ok ? (reply.room ? "occupied" : "empty") : reply.code;
}
function latch() {
  let open = () => {};
  const waiting = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, waiting };
}
it.each(["同号", "异号", "同号异参"])("双端同时建房只提交一次：%s", async (variant) => {
  const { runtime, owner, input, unblock, creating, writes, data } = await saving();
  const competing = runtime.command(
    { ...owner },
    variant === "同号"
      ? input
      : variant === "异号"
        ? { ...input, actionId: randomUUID() }
        : { ...input, turnMs: 40000 },
  );
  unblock();
  const [a, b] = await Promise.all([creating, competing]);
  if (!a.ok || !a.room) throw Error("首端建房失败");
  expect(b).toEqual(
    variant === "同号" ? a : { ok: false, code: variant === "异号" ? "ROOM_UNAVAILABLE" : "STALE" },
  );
  expect(data.size).toBe(1);
  expect(writes()).toBe(1);
  expect(data.get(a.room.roomId)?.members).toEqual([{ id: owner.id, seat: 0 }]);
  expect(data.get(a.room.roomId)?.receipts).toMatchObject([
    { owner: owner.id, actionId: input.actionId },
  ]);
});

it.each(["建房先写", "入房先写", "入房提交后报错"])(
  "同户建房与邀请入座共用占席：%s",
  async (variant) => {
    const { journal, create, user, data } = fixture(),
      runtime = create(),
      me = user(0);
    await runtime.start();
    const input = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
    const other = await runtime.command(user(1), { ...input, actionId: randomUUID() });
    if (!other.ok || !other.room?.locator) throw Error("缺少邀请");
    const target = other.room;
    const invite = other.room.locator;
    const started = latch(),
      release = latch(),
      save = journal.save;
    let writes = 0;
    journal.save = async (change) => {
      writes++;
      await save(change);
      started.open();
      await release.waiting;
      if (variant === "入房提交后报错" && change.record.id === target.roomId)
        throw Error("入房确认丢失");
    };
    const join = () => runtime.join(me, invite);
    const make = () => runtime.command(me, input);
    const first = variant === "建房先写" ? make() : join();
    await started.waiting;
    const next = variant === "建房先写" ? join() : make();
    const sync = runtime.command(me, { type: "sync" });
    release.open();
    if (variant === "入房提交后报错") {
      await expect(first).rejects.toThrow("入房确认丢失");
      const result = await next;
      if (typeof result === "boolean") throw Error("应当收到建房回复");
      expect(outcome(result)).toBe("UNAVAILABLE");
      expect(await sync).toEqual({ ok: false, code: "UNAVAILABLE" });
      expect(await make()).toEqual({ ok: false, code: "UNAVAILABLE" });
      expect(await runtime.command(me, { type: "sync" })).toEqual({
        ok: false,
        code: "UNAVAILABLE",
      });
    } else if (variant === "建房先写") {
      expect(await first).toMatchObject({ ok: true, room: { self: 0 } });
      expect(await next).toBe(false);
      expect(await sync).toMatchObject({ ok: true, room: { self: 0 } });
    } else {
      expect(await first).toBe(true);
      expect(await next).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
      expect(await sync).toMatchObject({ ok: true, room: { roomId: target.roomId, self: 1 } });
    }
    expect(writes).toBe(1);
    expect([...data.values()].flatMap((c) => c.members).filter((m) => m.id === me.id)).toHaveLength(
      1,
    );
  },
);

it.each(["同一回执", "摘要冲突", "查证失败"])(
  "首次查证期间换端，迟回不能交给旧连接：%s",
  async (variant) => {
    const { journal, create, user, data } = fixture(),
      r = create(),
      me = user(0);
    await r.start();
    const entered = latch(),
      done = latch(),
      { save, receipt } = journal;
    let old = true,
      writes = 0;
    journal.save = async (c) => {
      writes++;
      await save(c);
      throw Error("提交后返回异常");
    };
    journal.receipt = async (owner, key, record) => {
      if (record) {
        expect(record).toEqual(data.get(record.id)?.record);
        expect(data.get(record.id)?.members).toEqual([{ id: owner, seat: 0 }]);
        entered.open();
        await done.waiting;
        if (variant === "摘要冲突") return "不一致";
        if (variant === "查证失败") throw Error("查证失败");
      }
      return receipt(owner, key);
    };
    const cmd = { type: "create", turnMs: 20000, actionId: randomUUID() } as const;
    const pending = r.command(me, cmd, () => old);
    await entered.waiting;
    old = false;
    const connected = r.presence(me.id, true);
    const replay = r.command(me, cmd);
    const sync = r.command(me, { type: "sync" });
    done.open();
    if (variant === "同一回执") {
      expect(outcome(await pending)).toBe("UNAUTHORIZED");
      const view = await sync;
      expect(view).toMatchObject({
        ok: true,
        room: { roomId: [...data.keys()][0], version: 1, self: 0 },
      });
      expect(await replay).toStrictEqual(view);
    } else {
      await expect(pending).rejects.toThrow("提交后返回异常");
      expect(await replay).toEqual({ ok: false, code: "UNAVAILABLE" });
      expect(await sync).toEqual({ ok: false, code: "UNAVAILABLE" });
    }
    await connected;
    expect((await r.command(me, cmd, () => false)).ok).toBe(false);
    expect([...data.values()][0]?.receipts).toMatchObject([
      { owner: me.id, actionId: cmd.actionId },
    ]);
    expect(data.size).toBe(1);
    expect(writes).toBe(1);
  },
);

it.each(["查证成功", "查证失败"])("离席前排队的建房不能借旧房队列写新席：%s", async (variant) => {
  const { journal, create, user, data } = fixture(),
    r = create(),
    me = user(0);
  await r.start();
  const make = () => ({ type: "create", turnMs: 20000, actionId: randomUUID() }) as const;
  const first = make(),
    cmd = make();
  const old = await r.command(me, first);
  const other = await r.command(user(1), make());
  if (!old.ok || !old.room || !other.ok || !other.room?.locator) throw Error("缺少等待桌");
  const leaving = latch(),
    left = latch(),
    checking = latch(),
    release = latch(),
    { save, receipt } = journal;
  let writes = 0;
  journal.save = async (c) => {
    await save(c);
    if (c.members.length === 0) {
      leaving.open();
      await left.waiting;
    } else if (c.record.revision === 1) {
      writes++;
      throw Error("首写返回丢失");
    }
  };
  journal.receipt = async (owner, key, record) => {
    if (record) {
      checking.open();
      await release.waiting;
      if (variant === "查证失败") throw Error("查证不可用");
    }
    return receipt(owner, key);
  };
  const leave = r.command(me, {
    type: "leave",
    actionId: randomUUID(),
    roomId: old.room.roomId,
    gameId: null,
  });
  await leaving.waiting;
  const queued = r.command(me, cmd);
  left.open();
  const early = await Promise.race([queued, checking.waiting.then(() => null)]);
  if (!early) {
    const view = await r.command(me, { type: "sync" });
    release.open();
    await queued.catch(() => undefined);
    expect(outcome(view)).not.toBe("empty");
  }
  expect(early).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  expect(await leave).toEqual({ ok: true, room: null });
  expect(writes).toBe(0);
  const fresh = r.command(me, cmd);
  await checking.waiting;
  const sync = r.command(me, { type: "sync" });
  const replay = r.command(me, cmd);
  const prior = r.command(me, first);
  const different = r.command(me, make());
  const join = r.join(me, other.room.locator);
  release.open();
  if (variant === "查证成功") {
    const made = await fresh;
    expect(made).toMatchObject({ ok: true, room: { self: 0, version: 1 } });
    expect(await sync).toEqual(made);
    expect(await replay).toEqual(made);
    expect(await prior).toEqual(made);
    expect(await different).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
  } else {
    await expect(fresh).rejects.toThrow("首写返回丢失");
    for (const result of await Promise.all([sync, replay, prior, different]))
      expect(result).toEqual({ ok: false, code: "UNAVAILABLE" });
  }
  expect(await join).toBe(false);
  expect([...data.values()].flatMap((c) => c.members).filter((p) => p.id === me.id)).toHaveLength(
    1,
  );
  expect(await r.command(user(1), { type: "sync" })).toEqual(other);
  expect(writes).toBe(1);
  expect(
    [...data.values()]
      .flatMap((c) => c.receipts)
      .filter((p) => p.owner === me.id && p.actionId === cmd.actionId),
  ).toHaveLength(1);
});

it.each(["写前失败", "写后异常", "停点失败", "正常"])(
  "邀请入座与停机交错，隔离不妨碍其他桌排空：%s",
  async (mode) => {
    const { journal, create, user, tick, data } = fixture(),
      r = create(),
      host = user(0),
      guest = user(1),
      other = user(2);
    await r.start();
    const original = { type: "create", actionId: randomUUID(), turnMs: 20000 } as const;
    const first = await r.command(host, original),
      second = await r.command(other, { ...original, actionId: randomUUID() });
    if (!first.ok || !first.room?.locator || !second.ok || !second.room) throw Error("缺少等待房");
    const invited = first.room.roomId,
      healthy = second.room.roomId;
    const entered = latch(),
      finishJoin = latch(),
      pausing = latch(),
      allowStop = latch();
    const save = journal.save;
    const pauseError = Error("停点写入失败");
    const failedJoin = mode === "写前失败" || mode === "写后异常";
    const stamps: string[] = [];
    journal.save = async (change) => {
      const id = change.record.id;
      if (id === invited && change.record.revision === 2) {
        expect(change.receipts).toEqual([]);
        if (mode !== "写前失败") await save(change);
        entered.open();
        await finishJoin.waiting;
        if (failedJoin) throw Error("入座结果未知");
        return;
      }
      if (id === invited && mode === "停点失败" && change.record.revision === 3) throw pauseError;
      if (id === healthy && change.record.revision === 2) {
        pausing.open();
        await allowStop.waiting;
      }
      await save(change);
      if (!change.members.length) data.delete(id);
      if ((change.event as { kind: string }).kind === "pause") stamps.push(id);
    };
    const joined = r.join(guest, first.room.locator);
    await entered.waiting;
    // 健康桌的断线事件尚未返回，必须等这笔完成，停点写入才会申请下一个连接。
    const disconnect = r.presence(other.id, false);
    await pausing.waiting;
    tick(1500);
    let finished = false;
    const stop = r.pause().finally(() => {
      finished = true;
    });
    const settled = Promise.allSettled([joined, stop]);
    finishJoin.open();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const early = finished;
    allowStop.open();
    await disconnect;
    const [joinResult, stopResult] = await settled;
    expect(early).toBe(false);
    if (mode === "正常") expect(stopResult.status).toBe("fulfilled");
    else if (mode === "停点失败") {
      expect(stopResult.status).toBe("rejected");
      if (stopResult.status === "rejected") expect(stopResult.reason).toBe(pauseError);
    } else expect(stopResult).toEqual({ status: "rejected", reason: Error("房间已隔离") });
    await r.pause();
    if (!failedJoin) expect(joinResult).toEqual({ status: "fulfilled", value: true });
    else expect(joinResult).toEqual({ status: "rejected", reason: Error("入座结果未知") });
    expect(stamps.sort()).toEqual((mode === "正常" ? [invited, healthy] : [healthy]).sort());
    const saved = structuredClone(data.get(invited));
    expect(saved?.members).toHaveLength(mode === "写前失败" ? 1 : 2);
    tick(86400000);
    const next = create();
    await next.start();
    expect(next.view(other.id)?.roomId).toBe(healthy);
    const sync = { type: "sync" };
    if (mode === "正常") expect(next.view(guest.id)?.roomId).toBe(invited);
    tick(58499);
    await next.pulse();
    expect(next.view(other.id)?.roomId).toBe(healthy);
    if (mode === "正常") expect(next.view(guest.id)?.self).toBe(1);
    tick(1);
    await next.pulse();
    expect(data.has(healthy)).toBe(false);
    if (mode === "正常") expect(next.view(guest.id)).toBeNull();
    tick(1500);
    await next.pulse();
    const again = create();
    await again.start();
    for (const instance of [next, again]) {
      expect(outcome(await instance.command(host, original))).toBe(
        mode === "正常" ? "empty" : "UNAVAILABLE",
      );
      expect(outcome(await instance.command(guest, sync))).toBe(
        mode === "写后异常" || mode === "停点失败" ? "UNAVAILABLE" : "empty",
      );
      expect(await instance.join(guest, first.room.locator)).toBe(false);
    }
    if (mode === "正常") expect(data.size).toBe(0);
    else expect(data.get(invited)).toStrictEqual(saved);
  },
);

async function queuedDisconnect(finished: boolean) {
  const f = finished ? await table() : await lobby();
  if (finished) {
    f.tick(40000);
    await f.r.pulse();
  }
  const before = f.r.view(f.user(0).id);
  if (!before) throw Error("房间缺失");
  expect(before.phase).toBe(finished ? "finished" : "waiting");
  const confirm = () => {
    const fields = {
      roomId: f.roomId,
      gameId: before.gameId,
      readyEpoch: before.readyEpoch,
      actionId: randomUUID(),
    };
    return finished
      ? { ...fields, type: "again" as const }
      : { ...fields, type: "ready" as const, ready: true };
  };
  const first = confirm();
  expect((await f.doCmd(0, first)).ok).toBe(true);
  expect((await f.doCmd(1, confirm())).ok).toBe(true);

  // 上一笔断线已受理，但直到后续请求排队后才发布保座截止。
  const entered = latch(),
    release = latch();
  const save = f.journal.save;
  const writes: unknown[] = [];
  f.journal.save = async (change) => {
    const event = change.event;
    if (!event || typeof event !== "object" || !("kind" in event)) throw Error("缺少事件");
    writes.push(event.kind);
    if (writes.length === 1) {
      entered.open();
      await release.waiting;
    }
    await save(change);
  };
  const off = f.r.presence(f.user(1).id, false);
  await entered.waiting;
  const check = (expired: boolean) => {
    const after = f.r.view(f.user(0).id);
    expect(after?.members.map((m) => m.seat)).toEqual(expired ? [0, 2, 3] : [0, 1, 2, 3]);
    expect(after?.members.filter((m) => m.ready).map((m) => m.seat)).toEqual(expired ? [] : [0]);
    expect(after?.readyEpoch).toBe(before.readyEpoch + Number(expired));
    expect(after?.phase).toBe(before.phase);
    expect(after?.gameId === before.gameId).toBe(true);
    expect(after?.eventSeq).toBe(before.eventSeq);
    expect(after?.result).toEqual(before.result);
    expect(writes).toEqual(["disconnect", expired ? "deadline" : "connect"]);
  };
  return { ...f, first, confirm, off, release, check };
}

for (const finished of [false, true]) {
  const phase = finished ? "终局" : "等待";
  it.each([59999, 60000, 60001])(
    `Y-R6 ${phase}断线保存迟回，按恢复受理时间 %i 判定保座`,
    async (elapsed) => {
      const f = await queuedDisconnect(finished);
      f.tick(elapsed);
      const pulse = f.r.pulse();
      const back = f.r.presence(f.user(1).id, true);
      f.tick(10000);
      f.release.open();
      await Promise.all([pulse, f.off, back]);
      await f.r.pulse();
      if (elapsed < 60000)
        expect(f.r.view(f.user(1).id)?.members[1]).toMatchObject({
          online: true,
          ready: false,
          reconnectUntil: null,
        });
      else expect(f.r.view(f.user(1).id) === null).toBe(true);
      f.check(elapsed >= 60000);
    },
  );

  it.each(["同步", "确认", "重读"])(
    `Y-R6 ${phase}断线保存迟回，正点旁席%s前释放到期席`,
    async (operation) => {
      const f = await queuedDisconnect(finished);
      const stale = f.confirm();
      f.tick(60000);
      const reply =
        operation === "重读"
          ? f.doCmd(0, f.first)
          : f.doCmd(2, operation === "同步" ? { type: "sync" } : stale);
      f.release.open();
      await f.off;
      const result = await reply;
      if (operation === "确认") {
        expect(result.ok ? "成功" : result.code).toBe("STALE");
        expect(await f.journal.receipt(f.user(2).id, stale.actionId)).toBeNull();
      } else {
        expect(result.ok && result.room?.members.map((m) => m.seat)).toEqual([0, 2, 3]);
      }
      f.check(true);
    },
  );
}

async function delayedOpening(again: boolean, fault?: "写入前" | "写入后") {
  const f = again ? await table() : await lobby();
  if (again) {
    f.tick(40000);
    await f.r.pulse();
  }
  const view = (seat = 2) => {
    const v = f.r.view(f.user(seat).id);
    if (!v) throw Error("缺少本人房间");
    return v;
  };
  const old = view();
  expect(old.phase).toBe(again ? "finished" : "waiting");
  const confirm = (seat: number) => {
    const fields = {
      actionId: randomUUID(),
      roomId: f.roomId,
      gameId: old.gameId,
      readyEpoch: old.readyEpoch,
    };
    return f.doCmd(
      seat,
      again ? { ...fields, type: "again" } : { ...fields, type: "ready", ready: true },
    );
  };
  for (const i of [0, 1, 2]) expect((await confirm(i)).ok).toBe(true);

  const entered = latch(),
    release = latch();
  const save = f.journal.save;
  const writes: unknown[] = [];
  f.journal.save = async (change) => {
    if (fault !== "写入前") await save(change);
    const e = change.event;
    if (!e || typeof e !== "object" || !("kind" in e) || !("at" in e)) throw Error("缺少事件");
    writes.push([e.kind, e.at, change.receipts.length]);
    if (writes.length === 1) {
      entered.open();
      await release.waiting;
      if (fault) throw Error("模拟开局写入异常");
    }
  };
  const last = confirm(3);
  await Promise.race([
    entered.waiting,
    last.then(() => {
      throw Error("末席确认未进入保存");
    }),
  ]);
  return { ...f, old, view, writes, last, release };
}

for (const again of [false, true]) {
  const kind = again ? "again" : "ready";
  for (const source of ["sync", "online", "disconnect"] as const) {
    it.each([19999, 20000, 20001])(
      `末席 ${kind} 保存迟回，${source} 在 %i 毫秒受理时核新局首手截止`,
      async (elapsed) => {
        const f = await delayedOpening(again);
        const start = f.old.serverTime;
        const due = elapsed >= 20000;
        const offline = source === "disconnect";
        try {
          f.tick(elapsed);
          expect(f.view().phase).toBe(f.old.phase);
          // 开局写入已经完成，但新局尚未从保存回调返回。入队后另延迟十秒。
          const response =
            source === "sync" ? f.doCmd(2, { type: "sync" }) : f.r.presence(f.user(2).id, !offline);
          f.tick(10000);
          f.release.open();
          expect((await f.last).ok).toBe(true);
          const reply = await response;
          const v = f.view();
          if (source === "sync") {
            if (!reply?.ok) throw Error("无法同步");
            expect(reply.room).toStrictEqual(v);
          }
          expect(v.self).toBe(2);
          expect(v.phase).toBe("playing");
          expect(v.gameId).not.toBe(f.old.gameId);
          expect(v.stateVersion).toBe(due ? 2 : 1);
          expect(v.eventSeq).toBe(v.stateVersion);
          expect(v.game?.actor).toBe(due ? 1 : 0);
          expect(v.deadline).toBe(start + (due ? 40000 : 20000));
          const c = v.members.find((m) => m.seat === 2);
          expect(c?.online).toBe(!offline);
          expect(c?.reconnectUntil).toBe(offline ? start + elapsed + 60000 : null);
          expect(f.writes).toEqual([
            [kind, start, 1],
            ...(due ? [["deadline", start + 20000, 0]] : []),
            ...(offline ? [["disconnect", start + elapsed, 0]] : []),
          ]);
          const count = f.writes.length;
          await f.r.pulse();
          await f.r.pulse();
          expect(f.writes).toHaveLength(count + Number(!due));
          expect(f.view().stateVersion).toBe(2);
        } finally {
          f.release.open();
        }
      },
    );
  }

  it(`末席 ${kind} 迟回，新局发布后的同毫秒离席与首手超时合批`, async () => {
    const f = await delayedOpening(again);
    try {
      f.tick(20000);
      const sync = f.doCmd(2, { type: "sync" });
      f.release.open();
      const last = await f.last;
      if (!last.ok || !last.room?.gameId) throw Error("新局未落定");
      const leave = f.doCmd(3, {
        type: "leave",
        roomId: f.roomId,
        gameId: last.room.gameId,
        actionId: randomUUID(),
      });
      const [seen, left] = await Promise.all([sync, leave]);
      expect(left.ok).toBe(true);
      if (!seen.ok || !seen.room) throw Error("同毫秒同步失败");
      expect(seen.room.members.map((m) => m.seat)).toEqual([0, 1, 2]);
      expect(seen.room.stateVersion).toBe(2);
      expect(f.writes).toEqual([
        [kind, f.old.serverTime, 1],
        ["turn", f.old.serverTime + 20000, 1],
      ]);
      await f.r.pulse();
      expect(f.writes).toHaveLength(2);
    } finally {
      f.release.open();
    }
  });

  it.each(["写入前", "写入后"] as const)(
    `末席 ${kind} %s异常，正点同步不能发布新局或触发代打`,
    async (fault) => {
      const f = await delayedOpening(again, fault);
      try {
        f.tick(20000);
        const pending = Promise.allSettled([f.last, f.doCmd(2, { type: "sync" })]);
        f.release.open();
        const [last, sync] = await pending;
        expect(last.status).toBe("rejected");
        if (sync.status === "rejected") expect(sync.reason).toMatchObject({ message: "房间隔离" });
        else expect(sync.value).toStrictEqual({ ok: false, code: "UNAVAILABLE" });
        expect(f.r.publishableView(f.user(2).id)).toBeUndefined();
        await f.r.pulse();
        expect(f.writes).toEqual([[kind, f.old.serverTime, 1]]);
        const persisted = f.data.get(f.roomId)?.record.revision;
        expect(persisted).toBe(f.old.version + 3 + Number(fault === "写入后"));
      } finally {
        f.release.open();
      }
    },
  );
}

async function projectionClockTable(turnMs: 20000 | 40000) {
  const { journal, user } = fixture();
  let now = 100000;
  let crossing = false;
  const clock = () => {
    const sampled = now;
    if (crossing) {
      now++;
      crossing = false;
    }
    return sampled;
  };

  const r = new PrivateRooms(engine, journal, clock);
  await r.start();
  const made = await r.command(user(0), {
    type: "create",
    actionId: randomUUID(),
    turnMs,
  });
  if (!made.ok || !made.room?.locator) throw Error("创建计时房失败");
  const { roomId, locator } = made.room;

  function view(i: number) {
    const v = r.view(user(i).id);
    if (!v) throw Error("缺少本人房间投影");
    return v;
  }

  for (const i of [1, 2, 3]) {
    expect(await r.join(user(i), locator)).toBe(true);
    await r.presence(user(i).id, true);
  }
  for (const i of [0, 1, 2, 3]) {
    const reply = await r.command(user(i), {
      type: "ready",
      actionId: randomUUID(),
      roomId,
      gameId: null,
      ready: true,
      readyEpoch: view(i).readyEpoch,
    });
    expect(reply.ok).toBe(true);
  }

  const opening = view(0);
  expect(opening.phase).toBe("playing");
  expect(opening.deadline).toBe(100000 + turnMs);
  const end = 100000 + turnMs;
  now = end - 5000;
  await r.presence(user(2).id, false);

  function clocks(i: number, cross = false) {
    crossing = cross;
    const v = view(i);
    const offline = v.members.find((m) => m.seat === 2);
    if (v.deadline === null || !offline || offline.reconnectUntil === null)
      throw Error("缺少行动或保座截止");
    expect(v.gameId).toBe(opening.gameId);
    expect(v.stateVersion).toBe(opening.stateVersion);
    expect(v.eventSeq).toBe(opening.eventSeq);
    expect(offline.online).toBe(false);
    return {
      serverTime: v.serverTime,
      deadline: v.deadline,
      reconnectUntil: offline.reconnectUntil,
    };
  }

  return {
    r,
    end,
    clocks,
    view,
    at(time: number) {
      expect(time).toBeGreaterThanOrEqual(now);
      now = time;
    },
  };
}

it.each([20000, 40000] as const)(
  "Y 投影 %i 毫秒房，同手读钟跨毫秒，多席行动与保座绝对截止一致",
  async (turnMs) => {
    const { end, clocks } = await projectionClockTable(turnMs);
    const expected = {
      deadline: end,
      reconnectUntil: end + 55000,
    };

    expect(clocks(0)).toEqual({ serverTime: end - 5000, ...expected });
    expect(clocks(1, true)).toEqual({ serverTime: end - 5000, ...expected });
    expect(clocks(3)).toEqual({ serverTime: end - 4999, ...expected });
    expect(clocks(0, true)).toEqual({ serverTime: end - 4999, ...expected });
    expect(clocks(1)).toEqual({ serverTime: end - 4998, ...expected });
  },
);

it.each([20000, 40000] as const)(
  "Y 投影 %i 毫秒房，暂停冻结两钟，恢复补偿一次且跨毫秒不漂移",
  async (turnMs) => {
    const { r, end, clocks, view, at } = await projectionClockTable(turnMs);
    await r.pause();

    at(end + 5000);
    const frozen = clocks(0, true);
    expect(frozen.serverTime).toBe(end + 5000);
    expect(frozen.deadline - frozen.serverTime).toBe(5000);
    expect(frozen.reconnectUntil - frozen.serverTime).toBe(60000);

    // 墙钟前进，暂停中的两项剩余时间不变。
    at(end + 9000);
    const later = clocks(1);
    expect(later.serverTime).toBe(end + 9000);
    expect(later.deadline - later.serverTime).toBe(5000);
    expect(later.reconnectUntil - later.serverTime).toBe(60000);

    await r.resume();
    const expected = {
      deadline: end + 14000,
      reconnectUntil: end + 69000,
    };
    expect(clocks(0, true)).toEqual({ serverTime: end + 9000, ...expected });
    expect(clocks(1)).toEqual({ serverTime: end + 9001, ...expected });

    // 重复恢复不得再次补偿。
    await r.resume();
    expect(clocks(3, true)).toEqual({ serverTime: end + 9001, ...expected });
    expect(clocks(0)).toEqual({ serverTime: end + 9002, ...expected });

    // 投影截止与实际裁决时点一致。
    const version = view(0).stateVersion;
    at(expected.deadline - 1);
    await r.pulse();
    expect(view(0).stateVersion).toBe(version);
    at(expected.deadline);
    await r.pulse();
    expect(view(0).stateVersion).toBe(version + 1);
    expect(view(0).game?.actor).toBe(1);
    await r.pulse();
    expect(view(0).stateVersion).toBe(version + 1);
  },
);

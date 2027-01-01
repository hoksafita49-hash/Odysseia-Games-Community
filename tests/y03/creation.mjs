import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { bluffEngine } from "@odysseia/bluff-deck";
import { PrivateRooms } from "@odysseia/server/rooms";

const player = () => ({ id: randomUUID(), displayName: "测试席" });
const create = () => ({ type: "create", actionId: randomUUID(), turnMs: 20000 });

// 用屏障控制 save 生效与返回的间隙。presence 可能排在建房后，放行前不能等待它。
async function exercise(stage, takeover) {
  const host = player(),
    guest = player(),
    cmd = create();
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const saved = new Map(),
    receipts = new Map();
  let now = 100000,
    connected = true,
    writes = 0;
  async function wait() {
    entered.resolve();
    await release.promise;
  }
  const runtime = new PrivateRooms(
    bluffEngine,
    {
      async load() {
        return [];
      },
      async receipt(owner, id) {
        return receipts.get(owner + id) ?? null;
      },
      async save({ record, members, receipts: entries = [] }) {
        const target = entries.some((r) => r.actionId === cmd.actionId);
        if (target && stage === "写入前") await wait();
        if (members.length) saved.set(record.id, structuredClone(record));
        else saved.delete(record.id);
        for (const r of entries) {
          if (r.actionId === cmd.actionId) writes++;
          receipts.set(r.owner + r.actionId, r.digest);
        }
        if (target && stage === "写入后返回前") await wait();
      },
    },
    () => now,
  );
  await runtime.start();
  const other = await runtime.command(guest, create());
  assert.ok(other.ok);
  const invite = other.room.locator;
  await runtime.presence(host.id, true);
  const pending = runtime.command(host, cmd, () => connected);
  if (stage === "仅丢确认") await pending;
  else await entered.promise;
  assert.equal(writes, stage === "写入前" ? 0 : 1);
  connected = false;
  now += 8000;
  const lostAt = now;
  const lost = runtime.presence(host.id, false);
  now += 250;
  const replaced = takeover ? runtime.presence(host.id, true) : undefined;
  now += 500;
  release.resolve();
  await Promise.all([pending, lost, replaced]);
  const view = () => runtime.view(host.id);
  const id = view()?.roomId;
  assert.ok(id && saved.has(id));
  const first = view().members[0];
  now = lostAt + 59999;
  await runtime.pulse();
  assert.equal(view()?.roomId, id);
  assert.equal(await runtime.join(host, invite), false);
  now++;
  await runtime.pulse();
  const retained = saved.has(id);
  assert.equal(!!view(), retained);
  const joined = await runtime.join(host, invite);
  const previous = await runtime.command(host, cmd);
  assert.ok(previous.ok);
  assert.equal(writes, 1);
  assert.equal(receipts.size, 2);
  assert.equal(view()?.roomId, joined ? other.room.roomId : id);
  console.log(
    stage,
    "接管",
    takeover,
    "在线",
    first.online,
    "到期占席",
    retained,
    "新邀请",
    joined,
    "建房写入",
    writes,
  );
  assert.equal(first.online, takeover);
  assert.equal(first.reconnectUntil, takeover ? null : lostAt + 60000);
  assert.equal(retained, takeover);
  assert.equal(joined, !takeover);
}
for (const stage of ["写入前", "写入后返回前", "仅丢确认"]) {
  for (const takeover of [false, true]) {
    test(
      `建房${stage}断开，${takeover ? "新端接席" : "按断线时点回收"}`,
      { timeout: 4000 },
      async () => exercise(stage, takeover),
    );
  }
}
// 写入结果未知与连接中断正交。存储模拟唯一占席，禁止用后续创建覆盖第一次提交。
async function uncertain(committed) {
  const host = player(),
    cmd = create();
  const receipts = new Map();
  let saved,
    inject = true,
    writes = 0;
  const journal = {
    async load() {
      return saved ? [structuredClone(saved)] : [];
    },
    async receipt(owner, id) {
      return receipts.get(owner + id) ?? null;
    },
    async save({ record, members, receipts: entries = [] }) {
      const fail = inject;
      inject = false;
      if (fail && !committed) throw Error("合成写入中断");
      if (saved && saved.id !== record.id) throw Error("席位被占用");
      if (entries.some((r) => receipts.has(r.owner + r.actionId))) throw Error("重复回执");
      for (const r of entries) receipts.set(r.owner + r.actionId, r.digest);
      if (record.revision === 1) writes++;
      saved = members.length ? structuredClone(record) : undefined;
      if (fail) throw Error("合成确认丢失");
    },
  };
  const start = async () => {
    const runtime = new PrivateRooms(bluffEngine, journal, () => 100000);
    await runtime.start();
    return runtime;
  };
  const runtime = await start();
  const result = await runtime.command(host, cmd).catch(() => ({ ok: false }));
  assert.ok(!result.ok || (committed && result.room && result.room.roomId === saved.id));
  assert.equal(receipts.size, Number(committed));
  assert.equal(writes, Number(committed));
  return {
    runtime,
    start,
    cmd,
    host,
    stats: () => ({ writes, receipts: receipts.size, room: saved?.id }),
  };
}
for (const mode of ["同步", "原号", "异号", "换端", "重启"]) {
  test(`首次建房落盘丢返回后${mode}不得误报空房`, async () => {
    const f = await uncertain(true);
    const before = f.stats();
    const runtime = mode === "重启" ? await f.start() : f.runtime;
    if (mode === "换端") {
      await runtime.presence(f.host.id, false);
      await runtime.presence(f.host.id, true);
    }
    const reply = await runtime.command(
      f.host,
      mode === "原号" ? f.cmd : mode === "异号" ? create() : { type: "sync" },
    );
    assert.deepEqual(f.stats(), before);
    if (reply.ok)
      assert.ok(
        mode !== "异号" && reply.room?.roomId === before.room,
        "已占席却成功返回空房或重复建房",
      );
    else assert.ok(reply.code === "UNAVAILABLE" || reply.code === "ROOM_UNAVAILABLE");
  });
}
test("首次建房未落盘，重启核实空库后允许原号创建一次", async () => {
  const f = await uncertain(false);
  const runtime = await f.start();
  const sync = await runtime.command(f.host, { type: "sync" });
  assert.ok(sync.ok && sync.room === null);
  const made = await runtime.command(f.host, f.cmd);
  assert.ok(made.ok && made.room);
  const replay = await runtime.command(f.host, f.cmd);
  assert.ok(replay.ok && replay.room?.roomId === made.room.roomId);
  assert.deepEqual(f.stats(), { writes: 1, receipts: 1, room: made.room.roomId });
});
for (const stage of ["保存完成", "保存未返回", "查证未返回"]) {
  test(`建房${stage}时正常暂停须留下唯一可恢复停点`, { timeout: 4000 }, async () => {
    const host = player(),
      cmd = create(),
      entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    let saved,
      original,
      writes = 0,
      now = 100000;
    const events = [];
    const journal = {
      async load() {
        return saved ? [structuredClone(saved)] : [];
      },
      async receipt(owner, id, creation) {
        if (creation && stage === "查证未返回") {
          entered.resolve();
          await release.promise;
        }
        return original?.owner === owner && original.actionId === id ? original.digest : null;
      },
      async save({ record, event, receipts }) {
        saved = structuredClone(record);
        events.push(event.kind);
        if (event.kind !== "create") return;
        original = receipts[0];
        writes++;
        if (stage === "保存未返回") {
          entered.resolve();
          await release.promise;
        }
        if (stage === "查证未返回") throw Error("合成提交结果未知");
      },
    };
    const start = async () => {
      const r = new PrivateRooms(bluffEngine, journal, () => now);
      await r.start();
      return r;
    };
    const r = await start(),
      pending = r.command(host, cmd);
    if (stage === "保存完成") await pending;
    else await entered.promise;
    now += 100;
    const stop = Promise.all([r.pause(), r.pause()]);
    await new Promise((resolve) => setImmediate(resolve));
    release.resolve();
    await Promise.all([pending, stop]);
    const id = saved.id;
    now += 10000;
    const restarted = await start();
    const sync = await restarted.command(host, { type: "sync" });
    console.log(stage, "停点", events.filter((e) => e === "pause").length, "重启恢复", sync.ok);
    assert.ok(sync.ok && sync.room?.roomId === id && sync.room.phase === "waiting");
    assert.deepEqual(events, ["create", "pause", "restart"]);
    assert.equal((await restarted.command(host, cmd)).room?.roomId, id);
    assert.equal(writes, 1);
  });
}

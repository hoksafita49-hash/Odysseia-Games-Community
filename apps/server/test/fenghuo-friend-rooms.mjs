// 内存入口与实际房间目录联测。仅使用合成账号，不请求 Discord 或外部存储。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import * as x1 from "@odysseia/xiangqi";
import { assembleFour, assembleSeven, assembleSix } from "../four/assembly.mjs";
import { entryMemory } from "./entry-memory.ts";

// 直接读同版入口源码，仅在加载入口时解析它的 TypeScript 相对导入。
async function loadEntry() {
  const file = new URL("../src/friend-entry.ts", import.meta.url);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === file.href && specifier === "./provider.js")
        return next("./provider.ts", context);
      return next(specifier, context);
    },
  });
  try {
    return await import(file.href);
  } finally {
    hook.deregister();
  }
}
const { friendEntry } = await loadEntry();

const plans = {
  d1: [d1.doudizhuEngine, 3, "D1-R0.3", { mode: "free", clock: "standard" }],
  x1: [x1.xiangqi, 2, "X1", { clock: "standard" }],
  m1: [mj.standardEngine, 4, "M1-R0.3", { mode: "free", timing: "standard" }],
  m2: [mj.sichuanEngine, 4, "M2-R0.3", { mode: "free", timing: "standard" }],
};
const options = {
  installed: { d1, x1, m1: mj, m2: mj },
  loadFreeEngine: (game) => plans[game][0],
  freePlan(game) {
    const [, count, ruleVersion, options] = plans[game];
    return { game, count, ruleVersion, input: (gameId) => ({ gameId, ruleVersion, ...options }) };
  },
};
const seven = await assembleSeven(options);
const area = { guildId: "101", channelId: "102", parentId: "103" };
const actors = Array.from({ length: 10 }, (_, i) => String(200 + i));
const clock = () => 1000;
const digest = (reply) =>
  createHash("sha256").update(new URL(reply.link).hash.slice("#locator=".length)).digest("hex");

async function fixture({ factory } = seven) {
  const closed = new Set();
  const players = actors.map((_, i) => ({ id: randomUUID(), displayName: `合成席${i}` }));
  const store = entryMemory(clock, async (actor) => players[actors.indexOf(actor)]?.id ?? null);
  const entryFor = (catalog) =>
    friendEntry({
      store,
      catalog,
      origin: "https://test.invalid",
      guildId: area.guildId,
      now: clock,
      tableGamesFor: () => directory.games.filter((game) => !closed.has(game)),
      allowed: (channel) => channel === area.channelId,
    });
  const entry = entryFor("seven");
  const events = [];
  const receipts = new Map();
  function save({ event, receipts: writes }) {
    events.push(event);
    for (const r of writes) receipts.set(r.owner + r.actionId, r.digest);
  }
  const rooms = factory(
    {
      load: async () => [],
      receipt: async (owner, actionId) => receipts.get(owner + actionId) ?? null,
      save,
      move(a, b) {
        save(a);
        save(b);
        return true;
      },
    },
    clock,
    () => true,
    true,
  );
  await rooms.start();
  const directory = rooms.directory(() => 0, true);
  let serial = 0;
  function call(op, i, fields, gateway = entry, index = directory) {
    return gateway.request(
      { ...area, op, actorId: actors[i], interactionId: String(++serial), ...fields },
      index,
    );
  }
  const view = (i) => rooms.view(players[i].id);
  async function claim(i, reply) {
    assert.equal(reply.status, "ok");
    const key = digest(reply);
    assert.equal(await entryFor("six").take(key, actors[i]), null);
    assert.equal(await entry.take(key, actors[9]), null);
    // 同一七款服务上旧网页尝试打开，不得提前消费新网页的入口。
    const legacy = (game) => game !== "fh5" && game !== "fh8";
    assert((await entry.take(key, actors[i], false, legacy)) === null);
    const tickets = await Promise.all([
      entry.take(key, actors[i], false, undefined, directory),
      entry.take(key, actors[i], false, undefined, directory),
    ]);
    const valid = tickets.filter(Boolean);
    assert.equal(valid.length, 1);
    const [ticket] = valid;
    assert.equal(ticket.game, reply.game);
    assert(
      await directory.claim(players[i], ticket, () => entry.valid(ticket, actors[i], directory)),
    );
  }
  async function ready(i, disabled = false) {
    const { roomId, gameId, readyEpoch } = view(i);
    const result = await rooms.command(
      players[i],
      {
        type: "ready",
        ready: true,
        roomId,
        gameId,
        readyEpoch,
        actionId: randomUUID(),
      },
      Object.assign(() => true, { mayStart: entry.startGuard() }),
    );
    if (disabled) assert.equal(result.code, "ROOM_UNAVAILABLE");
    else assert(result.ok, result.code);
  }
  const close = (...games) => {
    for (const game of games) closed.add(game);
  };
  return {
    call,
    entry,
    entryFor,
    directory,
    view,
    events,
    claim,
    ready,
    close,
    owner: players[0].id,
  };
}

test("七款按区域过滤菜单，关闭烽火三国仍保留五八人原招募，保留象棋与私人桌", async () => {
  const t = await fixture();
  for (const [i, game] of ["fh5", "fh8", "x1"].entries()) {
    const created = await t.call("create", i, { game, recruit: true });
    assert.equal(created.status, "ok");
    assert(t.directory.hostAccount(created.teamId));
  }
  const original = await t.call("create", 3, { game: "fh8" });
  assert.equal(original.status, "ok");
  t.close("fh5", "fh8");
  for (const op of ["panel", "publish", "browse", "watchList"]) {
    const reply = await t.call(op, 5, {});
    assert.equal(reply.status, "ok");
    assert.deepEqual(
      reply.games,
      t.directory.games.filter((g) => g !== "fh5" && g !== "fh8"),
    );
  }
  for (const game of ["fh5", "fh8"]) {
    for (const op of ["create", "quick", "friends"])
      assert.equal((await t.call(op, 5, { game })).status, "forbidden");
  }
  for (const [i, game] of ["fh5", "fh8"].entries()) {
    assert.equal((await t.call("releaseClosed", 6, { game })).status, "forbidden");
    const original = await t.call("mine", i);
    assert.equal(original.game, game);
    const teamId = original.teamId;
    const card = await t.call("recruitState", 6, { teamId });
    assert(card.recruitVersion);
    const joined = await t.call("publicJoin", 6 + i, {
      teamId,
      game,
      recruitVersion: card.recruitVersion,
    });
    await t.claim(6 + i, joined);
    assert.equal(t.view(6 + i).roomId, teamId);
    assert.equal((await t.call("teamDisband", 6 + i, { teamId, game })).status, "not_host");
    assert.equal((await t.call("teamDisband", i, { teamId, game })).status, "ok");
  }
  assert.equal((await t.call("mine", 2)).game, "x1");
  assert.equal((await t.call("mine", 3)).teamId, original.teamId);
  assert.equal(
    (await t.call("teamDisband", 3, { game: "fh8", teamId: original.teamId })).status,
    "ok",
  );
});
test("开通由服务端目录决定，旧目录、请求自报和残缺装配均不放行", async () => {
  for (const [catalog, assemble, old] of [
    ["four", assembleFour, "x1"],
    ["six", assembleSix, "fog"],
  ]) {
    const t = await fixture(await assemble(options));
    for (const game of ["fh5", "fh8"]) {
      assert.equal(
        (await t.call("create", 0, { game, catalog: "seven" }, t.entryFor(catalog))).status,
        "forbidden",
      );
    }
    assert.equal(t.events.length, 0);
    assert.equal((await t.call("create", 0, { game: old }, t.entryFor(catalog))).status, "ok");
  }
  const t = await fixture();
  for (const catalog of [undefined, "four", "six"]) {
    const entry = t.entryFor(catalog);
    assert.equal(
      (await t.call("create", 0, { game: "fh5", catalog: "seven" }, entry)).status,
      "forbidden",
    );
    assert.equal((await t.call("panel", 0, {}, entry)).status, "forbidden");
  }
  for (const index of [
    { ...t.directory, games: t.directory.games.filter((g) => g !== "fh8") },
    { ...t.directory, capacity: () => 5 },
  ])
    assert.equal((await t.call("create", 0, { game: "fh5" }, t.entry, index)).status, "forbidden");
  assert.equal(t.events.length, 0);
});

for (const [game, other, size] of [
  ["fh5", "fh8", 5],
  ["fh8", "fh5", 8],
]) {
  test(`${game} 关闭后不得准备或加人，仍可主动离开原私人桌`, async () => {
    const t = await fixture();
    const team = await t.call("inviteMany", 0, { game, targetIds: [actors[1]] });
    const { teamId } = team;
    const joined = await t.call("join", 1, {
      game,
      teamId,
      inviteId: team.invitations[0].inviteId,
    });
    await t.claim(0, team);
    await t.claim(1, joined);
    t.close("fh5", "fh8");
    await t.ready(0, true);
    assert.equal(
      (await t.call("inviteMany", 0, { game, teamId, targetIds: [actors[2]] })).status,
      "forbidden",
    );
    assert.equal((await t.call("teamLeave", 1, { game, teamId })).status, "ok");
    assert.equal(t.view(1), null);
    assert.equal(t.view(0).members.length, 1);
  });
  test(`${game} 定向留位、退邀后公开抢末席、个人链接入席和满桌准备`, async () => {
    const t = await fixture();
    const menu = await t.call("friends", 0, { game });
    assert.equal(menu.status, "ok");
    assert.equal(menu.remaining, size - 1);
    const invite = (targetIds) => t.call("inviteMany", 0, { game, targetIds });
    assert.equal((await invite(actors.slice(1, size + 1))).status, "forbidden");
    assert.equal((await invite([actors[1], actors[1]])).status, "forbidden");
    assert.equal((await t.call("create", 0, { game, channelId: "104" })).status, "forbidden");
    assert.equal(t.events.length, 0);
    if (size === 5) assert.equal((await t.call("create", 0, { game })).status, "ok");
    const team = await invite(actors.slice(1, size));
    assert.equal(team.status, "ok");
    assert.equal(team.game, game);
    assert.deepEqual(team.games, t.directory.games);
    assert.equal(team.capacity, size);
    assert.equal(team.members, 1);
    assert.equal(team.remaining, 0);
    assert.equal(team.team.pending.length, size - 1);
    assert.equal((await t.call("invite", 0, { targetId: actors[1] })).status, "cooldown");
    const { teamId, invitations } = team;
    const card = { game, teamId, inviteId: invitations[0].inviteId };
    const outbound = await t.call("sendInvite", 0, card);
    assert.equal(outbound.status, "ok");
    assert.equal(outbound.game, game);
    assert.deepEqual(outbound.games, t.directory.games);
    assert.equal((await t.call("join", 2, card)).status, "forbidden");
    assert.equal((await t.call("join", 1, { ...card, parentId: "104" })).status, "forbidden");
    assert.equal((await t.call("join", 1, { ...card, game: other })).status, "expired");
    assert.equal((await t.call("join", 1, {}, t.entryFor("six"))).status, "forbidden");
    assert.equal((await t.call("decline", 1, card)).status, "ok");
    assert.equal((await t.call("join", 1, card)).status, "expired");
    const publicRoom = await t.call("publishRoom", 0, { teamId, game });
    assert.equal(publicRoom.publicSlots, 1);
    assert.equal((await t.call("browse", 1, { game: other })).rooms.length, 0);
    assert.equal((await t.call("publicJoin", 1, { teamId, game: other })).status, "no_room");
    const rivals = [1, size];
    const replies = await Promise.all(rivals.map((i) => t.call("publicJoin", i, { teamId, game })));
    assert.equal(replies.filter((r) => r.status === "ok").length, 1);
    const winner = replies.findIndex((r) => r.status === "ok");
    const members = [0, rivals[winner]];
    await t.claim(0, team);
    await t.claim(rivals[winner], replies[winner]);
    for (let i = 2; i < size; i++) {
      const accepted = await t.call("join", i, {
        game,
        teamId,
        inviteId: invitations[i - 1].inviteId,
      });
      assert.equal(accepted.team.pending.length, 0);
      assert.equal(t.view(i), null);
      await t.claim(i, accepted);
      members.push(i);
    }
    assert.equal((await t.call("friends", 0, { game })).status, "full");
    assert.equal(t.view(0).members.length, size);
    assert(t.view(0).members.every((m) => m.online && !m.ready));
    for (const i of members) {
      assert.equal(t.view(0).gameId, null);
      await t.ready(i);
    }
    const started = t.view(0);
    assert(started.gameId && started.frame.game === game);
    assert(members.every((i) => t.view(i).gameId === started.gameId));
    assert.equal(t.events.filter((e) => e.gameId).length, 1);
    t.close("fh5", "fh8");
    assert.equal((await t.call("releaseClosed", 9, { game: "fh5" })).status, "forbidden");
    assert.equal((await t.call("teamDisband", 0, { teamId, game })).status, "occupied");
    assert.equal((await t.call("teamLeave", 1, { teamId, game })).status, "occupied");
    assert.equal((await t.call("dismissRecruitment", 9, {})).status, "forbidden");
    assert.equal((await t.call("mine", 0)).teamId, teamId);
    assert(members.every((i) => t.view(i).gameId === started.gameId));
  });
}

test("旧六款无玩法管理卡只对六款桌有效，不能写入同号五人或八人身份桌", async () => {
  for (const game of ["fh5", "fh8", "x1"]) {
    const t = await fixture();
    const { teamId } = await t.call("create", 0, { game });
    if (game === "x1") {
      assert.equal((await t.call("teamDisband", 0, { teamId })).status, "ok");
      continue;
    }
    const writes = t.events.length;
    for (const op of ["teamDisband", "teamLeave", "lock", "publishRoom"]) {
      assert.equal((await t.call(op, 0, { teamId })).status, "expired", op);
    }
    assert.equal(t.events.length, writes);
    assert.equal((await t.call("teamDisband", 0, { teamId, game })).status, "ok");
  }
});

test("身份桌互动开关入队后复核玩法，缺失或过期均不改变准备状态", async () => {
  const t = await fixture();
  const { teamId } = await t.call("create", 0, { game: "fh8" });
  const writes = t.events.length;
  const toggle = (game) =>
    t.directory.manage(t.owner, teamId, () => true, { op: "social", enabled: true, game });
  assert.equal(await toggle("fh5"), false);
  assert.equal(await toggle(undefined), false);
  assert.equal(t.events.length, writes);
  assert.equal(await toggle("fh8"), true);
  assert.equal(t.directory.seat(t.owner).enabled, true);
});

test("房号不变时，旧规格管理卡及读取席位后过期的操作均不得改变新桌", async () => {
  const t = await fixture();
  const { teamId, invitations } = await t.call("inviteMany", 0, {
    game: "fh8",
    targetIds: [actors[1]],
  });
  assert.equal(
    (await t.call("join", 1, { teamId, inviteId: invitations[0].inviteId })).status,
    "ok",
  );
  const writes = t.events.length;
  let enqueued = 0;
  const checked = {
    ...t.directory,
    manage(...args) {
      enqueued++;
      return t.directory.manage(...args);
    },
    leave(...args) {
      enqueued++;
      return t.directory.leave(...args);
    },
  };
  // 第二轮模拟入口读取的是上一规格，直到实际变更时才看到最新房间。
  const delayed = {
    ...checked,
    seat(...args) {
      const seat = t.directory.seat(...args);
      return seat && { ...seat, game: "fh5", capacity: 5 };
    },
  };
  const operations = ["publishRoom", "kick", "transfer", "lock", "teamLeave", "teamDisband"];
  for (const index of [checked, delayed]) {
    for (const op of operations) {
      const details = op === "kick" || op === "transfer" ? { targetId: actors[1] } : {};
      const result = await t.call(op, 0, { teamId, game: "fh5", ...details }, t.entry, index);
      assert.equal(result.status, "expired", op);
      assert.equal(t.events.length, writes);
    }
    assert.equal(enqueued, index === checked ? 0 : operations.length);
  }
  const current = await t.call("publishRoom", 0, { teamId, game: "fh8" });
  assert.equal(current.status, "ok");
  assert.equal(current.members, 2);
  assert.equal(current.publicSlots, 6);
  assert.equal((await t.call("teamDisband", 0, { teamId, game: "fh8" })).status, "ok");
});

test("跨桌型接受邀请须确认原桌，旧确认不移席", async () => {
  const t = await fixture();
  const old = await t.call("create", 1, { game: "fh5" });
  const dest = await t.call("inviteMany", 0, { game: "fh8", targetIds: [actors[1]] });
  assert.equal(old.status, "ok");
  assert.equal(dest.status, "ok");
  const card = { game: "fh8", teamId: dest.teamId, inviteId: dest.invitations[0].inviteId };
  const asked = await t.call("join", 1, card);
  assert.equal(asked.status, "confirm_switch");
  assert.equal(asked.switchFrom, old.teamId);
  assert.equal((await t.call("join", 1, { ...card, switchFrom: dest.teamId })).status, "expired");
  assert.equal((await t.call("mine", 1)).teamId, old.teamId);
  const next = await t.call("join", 1, { ...card, switchFrom: old.teamId });
  assert.equal(next.status, "ok");
  assert.equal(next.teamId, dest.teamId);
  assert.equal((await t.call("mine", 1)).game, "fh8");
  assert.equal(t.directory.hostAccount(old.teamId), undefined);
});

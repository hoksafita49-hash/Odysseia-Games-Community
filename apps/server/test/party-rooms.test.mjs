import { createHash, randomUUID } from "node:crypto";
import * as fog from "@odysseia/bluff-deck/fog-harbor";
import * as fuse from "@odysseia/bomb-party";
import { expect, test } from "vitest";
import { fogPort } from "../four/fog-port.mjs";
import { fusePort } from "../four/fuse-port.mjs";
import { launchCollection } from "../four/launch-rooms.mjs";

// 用可重复的开局走真实房间。停启只留 JSON 日志，不能依靠上一进程的牌面或连接。
async function table(game) {
  const port = game === "fog" ? fogPort(fog) : fusePort(fuse);
  const factory = launchCollection([
    {
      plan: { game, count: game === "fog" ? 4 : 5 },
      port: {
        ...port,
        init: (id, ctx, seats) =>
          port.init(id, { ...ctx, random: (n) => (game === "fog" ? 0 : Math.floor(n / 2)) }, seats),
      },
    },
  ]);
  let now = 0;
  const players = Array.from({ length: 6 }, (_, i) => ({
    id: randomUUID(),
    displayName: "访客" + i,
    avatarUrl: "https://cdn.discordapp.com/avatars/" + (10 + i) + "/" + "a".repeat(32) + ".png",
  }));
  const rows = new Map();
  const receipts = new Map();
  const changes = [];
  const db = {
    load: async () => [...rows.values()],
    receipt: async (owner, id) => receipts.get(owner + id) ?? null,
    async save({ record, members, receipts: writes }) {
      if (members.length) rows.set(record.id, JSON.parse(JSON.stringify(record)));
      else rows.delete(record.id);
      for (const item of writes) {
        expect(receipts.has(item.owner + item.actionId)).toBe(false);
        receipts.set(item.owner + item.actionId, item.digest);
      }
    },
  };
  async function start() {
    const runtime = factory(
      db,
      () => now,
      async () => true,
    );
    runtime.onChange = (ids) =>
      changes.push(ids.map((id) => players.findIndex((p) => p.id === id)));
    await runtime.start();
    runtime.assertRestored();
    return runtime;
  }
  let rooms = await start();
  const view = (i) => rooms.view(players[i].id);
  const presence = (i, online) => rooms.presence(players[i].id, online);
  const request = (i, type, action) => {
    const { roomId, gameId, readyEpoch, stateVersion } = view(i) ?? {};
    const base = { roomId, gameId, actionId: randomUUID(), type };
    if (type === "create")
      return { actionId: base.actionId, type, game, mode: "free", preset: "standard" };
    if (type === "act") return { ...base, expectedVersion: stateVersion, action };
    if (type === "leave") return base;
    return { ...base, readyEpoch, ...(type === "ready" ? { ready: true } : {}) };
  };
  async function send(i, command, action) {
    const c = typeof command === "string" ? request(i, command, action) : command;
    const result = await rooms.command(players[i], c, () => true);
    expect(result.code).toBeUndefined();
    expect(result.ok).toBe(true);
    return result.room;
  }
  const host = await send(0, "create");
  const join = async (i, link = host.locator) => {
    const accepted = await rooms.joinDigest(
      players[i],
      createHash("sha256").update(link).digest("hex"),
    );
    if (accepted) await presence(i, true);
    return accepted;
  };
  return {
    players,
    changes,
    view,
    send,
    request,
    join,
    presence,
    tick: async (t) => {
      now = t;
      await rooms.pulse();
    },
    restart: async () => {
      await rooms.pause();
      now += 100000;
      rooms = await start();
    },
  };
}

test("工坊五席中途离席不挪位，已离席可另建房，下一局按实际在房人数重排", async () => {
  const { join, send, view, players, restart, presence } = await table("fuse");
  for (const i of [1, 2, 3, 4]) expect(await join(i)).toBe(true);
  expect(await join(5)).toBe(false);
  for (const i of [0, 1, 2, 3, 4]) await send(i, "ready");
  const first = view(4);
  expect(first.self).toBe(4);
  expect(first.frame.seats[4].avatar).toBe(players[4].avatarUrl);
  expect(first.frame.view.self.hand).toHaveLength(8);
  await send(1, "leave");
  expect(view(4).self).toBe(4);
  expect(view(4).frame.view.players[1].out).toBe("exit");
  expect((await send(1, "create")).roomId).not.toBe(first.roomId);
  await restart();
  for (const i of [0, 2, 3, 4]) await presence(i, true);
  expect(view(4).frame.view.self.hand).toEqual(first.frame.view.self.hand);
  await send(0, "leave");
  await send(3, "leave");
  await send(2, "leave");
  expect(view(4).phase).toBe("finished");
  expect(view(4).summary).toBe("本局获胜");
  expect(view(4).partyResult).toEqual({ winner: 4, paint: null });
  const empty = await send(4, "again");
  expect(empty.phase).toBe("waiting");
  expect(await join(5, empty.locator)).toBe(true);
  await send(4, "ready");
  await send(5, "ready");
  expect(view(4)).toMatchObject({ roomId: first.roomId, phase: "playing", host: 1, self: 1 });
  expect(view(4).gameId).not.toBe(first.gameId);
  expect(view(4).frame.seats).toHaveLength(2);
});

test("工坊索要只推送给相关席，短断、停启和回执重读保留本人暗窗", async () => {
  const { join, send, request, view, changes, restart, presence, tick } = await table("fuse");
  await join(1);
  await join(2);
  for (const i of [0, 1, 2]) await send(i, "ready");
  const action = (i, type) =>
    view(i).frame.view.self.actions.find((a) => a.type === type && (a.target ?? 2) === 2);
  const publicSeat = view(0);
  await send(1, "act", action(1, "request"));
  expect(changes.at(-1)).toEqual([1]);
  expect(view(0)).toEqual(publicSeat);
  await send(1, "act", action(1, "request-target"));
  expect(changes.at(-1)).toEqual([1, 2]);
  expect(view(0)).toEqual(publicSeat);
  expect(view(2).frame.clock.deadline).toBe(15000);
  const give = request(2, "act", action(2, "give"));
  await tick(1000);
  await presence(2, false);
  await tick(5000);
  await presence(2, true);
  expect(view(2).frame.clock.deadline).toBe(75000);
  expect(view(0).frame.clock.deadline).toBe(30000);
  await restart();
  for (const i of [0, 1, 2]) await presence(i, true);
  await presence(2, false);
  await presence(2, true);
  expect(view(2).frame.clock.deadline).toBe(75000);
  await tick(174999);
  const after = await send(2, give);
  expect(after.frame.view.self.hand).toHaveLength(7);
  const pushes = changes.length;
  expect(await send(2, give)).toEqual(after);
  expect(changes).toHaveLength(pushes);
  expect(view(1).frame.view.self.hand).toHaveLength(8);
});

test("雾港等齐四人后随机开局，末席进入清准备，暗置、质疑、剪线时限与同局恢复一致", async () => {
  const { view, send, join, tick, restart, presence } = await table("fog");
  for (const i of [1, 2]) await join(i);
  for (const i of [0, 1, 2]) await send(i, "ready");
  expect(view(0).phase).toBe("waiting");
  expect(await join(3)).toBe(true);
  expect(view(0).members.every((m) => !m.ready)).toBe(true);
  for (const i of [0, 1, 2, 3]) await send(i, "ready");
  const game = (i) => view(i).frame.view.game;
  const actor = game(0).actor;
  const next = (actor + 3) % 4;
  const card = game(actor).hand[0];
  await send(actor, "act", { type: "play", cardIds: [card.id] });
  expect(game(next).actor).toBe(next);
  expect(game(next).last).not.toHaveProperty("cards");
  await send(next, "act", { type: "challenge" });
  const cut = game(next).actor;
  expect(game(cut).ownFuses).toHaveLength(3);
  expect(view(cut).frame.clock.deadline).toBe(15000);
  await presence(cut, false);
  await tick(16000);
  await restart();
  for (const i of [0, 1, 2, 3]) await presence(i, true);
  expect(view(cut).frame.clock.deadline).toBe(75000);
  await send(cut, "act", { type: "cut", slot: 1 });
  expect(game(0).round).toBe(2);
  expect(game(0).players[cut].active).toBe(false);
  await send(cut, "leave");
  expect(view(cut)).toBeNull();
  expect((await send(cut, "create")).phase).toBe("waiting");
});

test("雾港同批质疑与离席直接终局，保留这一手的公开翻牌和裁决，不误报剪线", async () => {
  const { view, send, join, restart, presence } = await table("fog");
  for (const i of [1, 2, 3]) await join(i);
  for (const i of [0, 1, 2, 3]) await send(i, "ready");
  const host = view(0).frame.view.game.actor;
  const challenger = (host + 3) % 4;
  for (const i of [(host + 1) % 4, (host + 2) % 4]) await send(i, "leave");
  const { hand, target } = view(host).frame.view.game;
  const played = hand.slice(0, 3);
  await send(host, "act", { type: "play", cardIds: played.map((c) => c.id) });
  expect(view(challenger).frame.view.game.last).not.toHaveProperty("cards");
  const [result] = await Promise.all([
    send(challenger, "act", { type: "challenge" }),
    send(host, "leave"),
  ]);
  const cards = played.map((c) => c.rank);
  const penalized = cards.every((rank) => rank === target || rank === "wild") ? challenger : host;
  expect(result.phase).toBe("finished");
  expect(result.partyResult).toEqual({
    winner: challenger,
    paint: null,
    reveal: { target, seat: host, challenger, cards, penalized },
  });
  await restart();
  await presence(challenger, true);
  expect(view(challenger).partyResult).toEqual(result.partyResult);
});

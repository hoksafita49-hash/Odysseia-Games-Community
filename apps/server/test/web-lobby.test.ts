import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { WebLobbyGame, WebLobbyReply, WebLobbyState } from "@odysseia/core/web-lobby";
import type { RoomChange, RoomJournal, RoomRecord } from "@odysseia/database/rooms";
import * as x1 from "@odysseia/xiangqi";
import type { Socket } from "socket.io";
import { expect, it, vi } from "vitest";
import { clubChannels } from "../src/club-channels.js";
import {
  friendEntry,
  type LobbyChange,
  type PrivateDirectory,
  type WatchTicket,
} from "../src/friend-entry.js";
import { webPort } from "../src/web-area-port.js";
import { type WebLobbyContext, type WebLobbyPort, webLobby } from "../src/web-lobby.js";
import { entryMemory, gate } from "./entry-memory.js";

const area = {
  guildId: "200000000000000401",
  channelId: "200000000000000402",
  parentId: "200000000000000403",
};
const code = (i: number) => String(200000000000000500n + BigInt(i));
const cmd = (type: string, data: Record<string, unknown> = {}) => ({
  type,
  actionId: randomUUID(),
  ...data,
});

async function fixture(port?: WebLobbyPort) {
  let at = 1_800_000_000_000;
  let policy: string | null = "v1";
  let allowed = true;
  const closedGames = new Set<string>();
  let starts = 0;
  let removeDuringCheck = false;
  let conflict = false;
  let sequence = 1;
  const clients = Array.from({ length: 8 }, (_, i) => ({
    player: { id: randomUUID(), displayName: `合成玩家${i}` },
    discordId: code(i),
    sessionId: randomUUID(),
    expiresAt: at + 3600000,
    source: { ...area },
    revision: "v1",
    current: () => true,
    present: () => true,
    async arrived() {
      await rooms.presence(ctx(i).player.id, true);
    },
    async watch(ticket: WatchTicket) {
      const c = ctx(i);
      if (!directory.observe(c.player.id, ticket)) return false;
      return !!(await entry.bindWatch(ticket, c.sessionId, c.expiresAt));
    },
  }));
  const ctx = (i: number): WebLobbyContext => {
    const c = clients[i];
    if (!c) throw Error("缺测试用户");
    return c;
  };
  const records = new Map<string, RoomRecord>();
  const receipts = new Map<string, string>();
  const accounts = new Map(clients.map((c) => [c.discordId, c.player.id]));
  const store = entryMemory(
    () => at,
    async (discordId) => accounts.get(discordId) ?? null,
  );
  function commit(change: RoomChange) {
    expect(change.record.revision).toBe((records.get(change.record.id)?.revision ?? 0) + 1);
    if (change.members.length) records.set(change.record.id, structuredClone(change.record));
    else records.delete(change.record.id);
    for (const r of change.receipts) receipts.set(r.owner + r.actionId, r.digest);
  }
  const journal: RoomJournal = {
    async load() {
      return structuredClone([...records.values()]);
    },
    async save(change) {
      commit(change);
    },
    async receipt(who, key) {
      return receipts.get(who + key) ?? null;
    },
    async move(from, to) {
      if (conflict) return false;
      commit(from);
      commit(to);
      return true;
    },
  };
  const entry = friendEntry({
    store,
    guildId: area.guildId,
    origin: "https://local.invalid",
    allowed: () => allowed,
    tableGamesFor: (id, parent) =>
      Object.keys(capacities).filter(
        (game) => id !== area.channelId || parent !== area.parentId || !closedGames.has(game),
      ),
    now: () => at,
    entryRevision: () => policy,
  });
  const runtime = "../four/runtime.mjs";
  const { launchCollection, launchPort } = await import(runtime);
  // 等待室和队列使用同版宿主，只有启动象棋的用例需要进入游戏适配器。
  const capacities = { x1: 2, d1: 3, m1: 4, m2: 4, fuse: 5, fog: 4 };
  const factory = launchCollection(
    Object.entries(capacities).map(([game, count]) => {
      const plan = {
        game,
        count,
        input: (gameId: string) => ({ gameId, ruleVersion: "X1", clock: "standard" }),
      };
      return { plan, port: game === "x1" ? launchPort(plan, x1) : { game } };
    }),
  );
  function launch() {
    return factory(
      journal,
      () => at,
      async () => {
        starts++;
        if (removeDuringCheck) allowed = false;
        return true;
      },
      true,
    );
  }
  let rooms = launch();
  await rooms.start();
  let directory: PrivateDirectory = rooms.directory(() => clients.length, true);
  let lobby = webLobby(entry, directory, port);
  const request = (i: number, raw: unknown) => lobby.request(ctx(i), raw);
  async function get(i: number, raw: unknown = { type: "state" }): Promise<WebLobbyState> {
    const reply = await request(i, raw);
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    if (!reply.ok) throw Error(reply.code);
    if (!reply.state) throw Error("缺少大厅状态");
    return reply.state;
  }
  async function open(i: number, game: WebLobbyGame, mode = "friends") {
    const state = await get(i, cmd("create", { game, mode }));
    if (!state.seat) throw Error("未入座");
    return state.seat.roomId;
  }
  async function search(i: number, target: number) {
    const result = await get(i, { type: "search", query: `合成玩家${target}` });
    const p = result.results?.players[0];
    if (!p) throw Error("无目标");
    return p.id;
  }
  const send = (i: number, roomId: string, targetIds: string[], via = "web") =>
    get(i, cmd("invite", { roomId, targetIds, via }));
  const bot = (i: number, op: string, fields: Record<string, unknown> = {}) =>
    entry.request(
      {
        ...ctx(i).source,
        actorId: code(i),
        op,
        interactionId: String(sequence++),
        ...fields,
      },
      directory,
    );
  const seat = (i: number) => directory.seat(ctx(i).player.id);
  const social = (i: number) => directory.social(ctx(i).player.id);
  const confirm = (i: number, details: Record<string, unknown>) => {
    const { roomId, gameId, readyEpoch } = rooms.view(ctx(i).player.id);
    const base = gameId ? cmd("again") : cmd("ready", { ready: true });
    return rooms.command(
      ctx(i).player,
      { ...base, roomId, gameId, readyEpoch, ...details },
      Object.assign(() => true, { mayStart: entry.startGuard() }),
    );
  };
  async function ready(i: number, revoked = false) {
    const reply = await confirm(
      i,
      rooms.view(ctx(i).player.id).socialEnabled ? { socialEnabled: true } : {},
    );
    if (revoked) expect(reply).toMatchObject({ ok: false, code: "ROOM_UNAVAILABLE" });
    else expect(reply.ok).toBe(true);
  }
  return {
    ctx,
    get,
    request,
    open,
    search,
    send,
    bot,
    policy: (next: string | null) => {
      policy = next;
    },
    closeGame: (game: string) => closedGames.add(game),
    block: () => {
      allowed = false;
    },
    advance: (steps: number) => {
      at += steps;
    },
    seat,
    social,
    records,
    store,
    entry,
    ready,
    confirm,
    view: (i: number) => rooms.view(ctx(i).player.id),
    starts: () => starts,
    removeOnEligibility: () => {
      removeDuringCheck = true;
    },
    conflict: (on: boolean) => {
      conflict = on;
    },
    directory: () => directory,
    pulse: () => rooms.pulse(),
    async act(i: number, action: unknown) {
      const { roomId, gameId, stateVersion } = rooms.view(ctx(i).player.id);
      const reply = await rooms.command(
        ctx(i).player,
        cmd("act", { roomId, gameId, expectedVersion: stateVersion, action }),
        () => true,
      );
      expect(reply.ok).toBe(true);
    },
    async restart() {
      await rooms.pause();
      rooms = launch();
      await rooms.start();
      directory = rooms.directory(() => clients.length, true);
      lobby = webLobby(entry, directory, port);
    },
  };
}
function refused(reply: WebLobbyReply, code: string) {
  expect(reply).toMatchObject({ ok: false, code });
}
it("拒绝伪造主体、区域、凭据、目标、权限和已关闭的访问证明", async () => {
  const t = await fixture();
  const c = t.ctx(0);
  const action = cmd("create", { game: "x1", mode: "public" });
  for (const extra of [
    { actorId: code(1) },
    { source: area },
    { guildId: area.guildId },
    { ready: true },
    { permission: true },
    { op: "admin" },
    { actionId: "123" },
    { mode: "coins" },
  ]) {
    refused(await t.request(0, { ...action, ...extra }), "BAD_COMMAND");
  }
  const original = c.player.id;
  c.player.id = t.ctx(1).player.id;
  c.discordId = code(3);
  refused(await t.request(0, action), "UNAUTHORIZED");
  c.discordId = code(0);
  c.player.id = original;
  c.current = () => false;
  refused(await t.request(0, action), "UNAUTHORIZED");
  c.current = () => true;
  c.source.guildId = code(5);
  refused(await t.request(0, action), "UNAUTHORIZED");
  c.source.guildId = area.guildId;
  t.policy(null);
  refused(await t.request(0, action), "UNAUTHORIZED");
  t.policy("v2");
  refused(await t.request(0, action), "UNAUTHORIZED");
  t.policy("v1");
  t.block();
  refused(await t.request(0, action), "UNAUTHORIZED");
  expect(t.records.size).toBe(0);
});
it("等候桌原区在末席检查期间移除，保留原席和此前准备但不启动，且不改变其他区域", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  t.removeOnEligibility();
  await t.ready(1, true);
  expect(t.starts()).toBe(1);
  expect(t.view(0)).toMatchObject({ roomId, gameId: null });
  expect(t.seat(0)?.statuses).toEqual(["ready", "online"]);
  await t.ready(1, true);
  expect(t.starts()).toBe(1);
});
it("单款关闭拦截网页和 Discord 创建、招募、邀请、旧邀请及公开入座，保留其他桌游", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "m1", "public");
  await t.get(1);
  await t.get(2);
  await t.send(0, roomId, [await t.search(0, 1)]);
  const inviteId = (await t.get(1)).inbox[0]?.inviteId;
  expect(inviteId).toBeTruthy();
  t.closeGame("m1");
  const state = await t.get(1);
  expect(state.rooms).toEqual([]);
  expect(state.inbox).toEqual([]);
  expect(state.games.map((row) => row.game)).not.toContain("m1");
  expect(await t.bot(1, "panel")).toMatchObject({ status: "ok", restricted: ["m1"] });
  refused(await t.request(2, cmd("create", { game: "m1", mode: "public" })), "FORBIDDEN");
  expect((await t.request(1, cmd("accept", { inviteId }))).ok).toBe(false);
  expect((await t.bot(2, "create", { game: "m1" })).status).toBe("forbidden");
  expect((await t.bot(0, "invite", { targetId: code(2) })).status).toBe("forbidden");
  expect((await t.bot(0, "recruit", { teamId: roomId })).status).toBe("forbidden");
  expect((await t.bot(2, "quick", { game: "m1" })).status).toBe("forbidden");
  expect((await t.bot(2, "publicJoin", { teamId: roomId, game: "m1" })).status).toBe("forbidden");
  expect((await t.bot(1, "join")).status).toBe("forbidden");
  expect(t.seat(1)).toBeNull();
  expect(t.seat(2)).toBeNull();
  await t.ready(0, true);
  await t.open(2, "m2");
});
it("旧管理接口不能代取消任何招募，保留本区、私桌、邻区和在局", async () => {
  const t = await fixture();
  await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  const playing = t.view(0).gameId;
  await t.open(2, "d1", "friends");
  await t.open(3, "m1", "public");
  await t.get(4, cmd("quick", { game: "m1" }));
  t.ctx(5).source.channelId = code(98);
  await t.open(5, "m1", "public");
  const forged = { ...area, actorId: code(6), interactionId: "123", op: "dismissRecruitment" };
  expect(
    (
      await t.entry.lobby.invoke(forged, t.directory(), {
        accountId: t.ctx(6).player.id,
        current: () => true,
      })
    ).status,
  ).toBe("forbidden");
  expect(await t.bot(6, "releaseClosed")).toMatchObject({ status: "forbidden" });
  expect(await t.bot(6, "dismissRecruitment")).toMatchObject({ status: "forbidden" });
  expect(t.seat(3)?.game).toBe("m1");
  expect(t.seat(4)?.roomId).toBe(t.seat(3)?.roomId);
  expect(t.seat(5)?.game).toBe("m1");
  expect(t.seat(2)?.game).toBe("d1");
  expect(t.view(0)).toMatchObject({ gameId: playing, phase: "playing" });
  await t.act(0, { type: "resign" });
  expect(await t.bot(6, "dismissRecruitment")).toMatchObject({ status: "forbidden" });
  expect(t.view(0).phase).toBe("finished");
});
it("关闭单款后私人等待桌可由本人离桌或房主解散，但不能继续招人", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "d1");
  await t.get(1);
  await t.send(0, roomId, [await t.search(0, 1)]);
  const inviteId = (await t.get(1)).inbox[0]?.inviteId;
  await t.get(1, cmd("accept", { inviteId }));
  t.closeGame("d1");
  refused(await t.request(1, cmd("disband", { roomId })), "NOT_HOST");
  expect((await t.bot(0, "publishRoom", { game: "d1", teamId: roomId })).status).toBe("forbidden");
  await t.get(1, cmd("leave", { roomId }));
  expect(t.seat(1)).toBeNull();
  await t.get(0, cmd("disband", { roomId }));
  expect(t.seat(0)).toBeNull();
});
it.each(["区域", "单款"])("关闭%s后保留本次招募及原席开局，不能另开或再开", async (scope) => {
  const t = await fixture();
  const roomId = await t.open(0, "x1", "public");
  expect((await t.bot(0, "recruit", { teamId: roomId, game: "x1" })).status).toBe("ok");
  const recruitVersion = t.seat(0)?.recruitVersion;
  expect(recruitVersion).toBeTruthy();
  if (scope === "区域") t.block();
  else t.closeGame("x1");
  expect(
    await t.bot(6, "releaseClosed", { channelId: area.parentId, parentId: undefined }),
  ).toMatchObject({ status: "forbidden" });
  expect(await t.bot(2, "create", { game: "x1" })).toMatchObject({ status: "forbidden" });
  expect((await t.bot(2, "recruitState", { teamId: roomId })).recruitVersion).toBe(recruitVersion);
  expect(
    (await t.bot(2, "publicJoin", { teamId: roomId, game: "x1", recruitVersion: 99 })).status,
  ).not.toBe("ok");
  expect(t.seat(2)).toBeNull();
  const view = await t.get(1);
  expect(view.rooms).toMatchObject([{ roomId }]);
  expect(view.games.some((row) => row.game === "x1")).toBe(false);
  refused(await t.request(2, cmd("quick", { game: "x1" })), "FORBIDDEN");
  await t.get(1, cmd("join", { roomId, game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  expect(t.view(0).phase).toBe("playing");
  await t.act(0, { type: "resign" });
  await t.ready(0, true);
});
it("已关闭且仍在招募的区域仅向 Bot 请求频道复核，分批且不接收重复区域", async () => {
  const calls: Record<string, unknown>[] = [];
  const port = webPort(area.guildId, "隔离服务器", async (path, body) => {
    expect(path).toBe("/areas");
    calls.push(body);
    return {
      ok: true,
      areas: [
        {
          guildId: area.guildId,
          id: area.channelId,
          parentId: area.parentId,
          kind: "post",
          name: "测试区",
        },
      ],
    };
  });
  const existing = Array.from({ length: 33 }, (_, i) => ({ ...area, channelId: code(i) }));
  const visible = await port.visible(code(88), new AbortController().signal, [
    ...existing,
    { ...area, guildId: code(91) },
  ]);
  expect(calls.map((row) => row.existing)).toEqual(
    [existing.slice(0, 32), existing.slice(32)].map((rows) =>
      rows.map(({ channelId, parentId }) => ({ channelId, parentId })),
    ),
  );
  expect(visible).toMatchObject([{ source: area }]);
});
it.each(["withdraw", "disband"])(
  "关闭区最后一张网页招募 %s 有确认回执且不重新开放该区",
  async (type) => {
    const sent: string[] = [];
    const t = await fixture({
      async recruit({ type, current }) {
        if (!current()) return false;
        sent.push(type);
        return true;
      },
    });
    const roomId = (await t.get(0, cmd("create", { game: "d1", mode: "public", recruit: true })))
      .seat?.roomId;
    t.block();
    const receipt = await t.get(0, cmd(type, { roomId }));
    expect(receipt).toMatchObject({
      games: [],
      rooms: [],
      inbox: [],
      seat: null,
      canRecruit: false,
    });
    expect(t.seat(0)?.recruitVersion).toBeUndefined();
    expect(sent).toEqual(["recruit", "withdraw"]);
    refused(await t.request(1, cmd("join", { roomId, game: "d1" })), "UNAUTHORIZED");
  },
);
it("原区域关闭后房主本人仍可撤回，原卡和网页入口同时失效", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "d1", "public");
  const table = { teamId: roomId, game: "d1" };
  await t.bot(0, "recruit", table);
  const recruitVersion = t.seat(0)?.recruitVersion;
  t.block();
  expect(t.directory().recruitmentAreas?.()).toMatchObject([area]);
  expect((await t.bot(0, "withdraw", table)).status).toBe("ok");
  expect(t.directory().recruitmentAreas?.()).toEqual([]);
  expect((await t.bot(1, "publicJoin", { ...table, recruitVersion })).status).not.toBe("ok");
  refused(await t.request(1, cmd("join", { roomId, game: "d1" })), "UNAUTHORIZED");
  expect(t.seat(1)).toBeNull();
});
it("关闭后原混合招募仍可拒绝、接受，旁人不能撤回且超时旧卡失效", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "m1", "public");
  await t.get(1);
  await t.get(2);
  await t.send(0, roomId, [await t.search(0, 1), await t.search(0, 2)]);
  const table = { teamId: roomId, game: "m1" };
  expect((await t.bot(0, "recruit", table)).status).toBe("ok");
  const recruitVersion = t.seat(0)?.recruitVersion;
  t.closeGame("m1");
  expect((await t.bot(5, "withdraw", table)).status).not.toBe("ok");
  expect(
    (
      await t.bot(1, "decline", {
        inviteId: (await t.bot(0, "team", table)).team?.pending.find((p) => p.id === code(1))
          ?.inviteId,
      })
    ).status,
  ).toBe("ok");
  await t.get(2, cmd("accept", { inviteId: (await t.get(2)).inbox[0]?.inviteId }));
  expect(t.seat(2)?.roomId).toBe(roomId);
  expect((await t.bot(3, "publicJoin", { ...table, recruitVersion })).status).toBe("ok");
  t.advance(600000);
  expect((await t.bot(4, "publicJoin", { ...table, recruitVersion })).status).not.toBe("ok");
  await t.ready(0, true);
});
it("关闭单款仅限制新活动，原局能完成，换游戏按目标玩法重查", async () => {
  const t = await fixture();
  await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  t.closeGame("x1");
  await t.act(0, { type: "resign" });
  expect(t.view(0)).toMatchObject({ phase: "finished" });
  await t.ready(0, true);
  const change = { type: "change", game: "d1", accept: true };
  expect((await t.confirm(0, change)).ok).toBe(true);
  t.closeGame("d1");
  expect(await t.confirm(1, change)).toMatchObject({ ok: false, code: "ROOM_UNAVAILABLE" });
  expect(t.seat(0)?.game).toBe("x1");
});
it("帖子关闭后拒绝原邀请和新组队，原有等待席不自动开局", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "m1", "public");
  await t.get(1);
  await t.get(2);
  const targetId = await t.search(0, 2);
  await t.send(0, roomId, [await t.search(0, 1)]);
  const inviteId = (await t.get(1)).inbox[0]?.inviteId;
  expect(inviteId).toBeTruthy();
  const before = structuredClone(t.records.get(roomId));
  t.block();
  refused(await t.request(1, cmd("accept", { inviteId })), "UNAUTHORIZED");
  refused(await t.request(2, cmd("quick", { game: "m1" })), "UNAUTHORIZED");
  refused(
    await t.request(0, cmd("invite", { roomId, targetIds: [targetId], via: "web" })),
    "UNAUTHORIZED",
  );
  expect((await t.bot(1, "join")).status).toBe("forbidden");
  expect((await t.bot(0, "invite", { targetId: code(2) })).status).toBe("forbidden");
  expect((await t.bot(2, "create", { game: "x1" })).status).toBe("forbidden");
  await t.ready(0, true);
  expect(t.records.get(roomId)).toEqual(before);
  expect(t.seat(1)).toBeNull();
  expect(t.seat(2)).toBeNull();
});
it("帖子关闭后在局可继续、停启后恢复原席并结算，不再开局或换游戏", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  const { gameId, frame } = t.view(0);
  t.block();
  await t.act(frame.view.red, { type: "move", from: "h2", to: "e2" });
  const { stateVersion } = t.view(0);
  const boards = [0, 1].map((i) => structuredClone(t.view(i).frame.view));
  await t.restart();
  for (const i of [0, 1]) await t.ctx(i).arrived();
  for (const i of [0, 1]) {
    expect(t.view(i)).toMatchObject({ roomId, gameId, self: i, phase: "playing", stateVersion });
    expect(t.view(i).frame.view).toEqual(boards[i]);
  }
  await t.act(0, { type: "resign" });
  expect(t.view(0)).toMatchObject({ phase: "finished", summary: "本局落败" });
  expect(t.view(1)).toMatchObject({ phase: "finished", summary: "本局获胜" });
  for (const i of [0, 1]) await t.ready(i, true);
  expect(await t.confirm(0, { type: "change", game: "d1", accept: true })).toMatchObject({
    ok: false,
    code: "ROOM_UNAVAILABLE",
  });
  for (const i of [0, 1])
    expect(t.view(i)).toMatchObject({
      roomId,
      gameId,
      phase: "finished",
      summary: i === 0 ? "本局落败" : "本局获胜",
    });
});
it("在局后联系人证明到期仍按本人可见桌计数，不附带跨区或无权查看的私人桌", async () => {
  const t = await fixture();
  await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  await t.open(3, "x1");
  for (const i of [0, 1, 3]) t.ctx(i).present = () => false;
  t.advance(121000);
  const v = await t.get(2);
  expect(v.counts).toMatchObject({ waiting: 0, playing: 1, online: 3 });
  expect(v.games.find((x) => x.game === "x1")?.online).toBe(2);
  expect(JSON.stringify(v)).not.toContain(t.ctx(0).player.id);
  await t.open(2, "m2");
  expect((await t.get(2, { type: "search", query: "合成玩家0" })).results?.players).toHaveLength(0);
});
it("公开桌直接绑定本人，重复和并发只执行一次，无空桌不自建，等待不触发准备", async () => {
  const t = await fixture();
  refused(await t.request(3, cmd("quick", { game: "x1" })), "NO_ROOM");
  expect(t.records.size).toBe(0);
  const request = cmd("create", { game: "x1", mode: "public" });
  const [a, b] = await Promise.all([t.request(0, request), t.request(0, request)]);
  expect([a, b].some((v) => v.ok)).toBe(true);
  const first = await t.get(0, request);
  expect(t.records.size).toBe(1);
  expect(first.seat).toMatchObject({
    reserved: false,
    mode: "public",
    publicSlots: 1,
    phase: "waiting",
  });
  refused(await t.request(0, { ...request, game: "m1" }), "STALE");
  const roomId = first.seat?.roomId;
  const seat = t.seat(0);
  const list = await t.get(1);
  expect(list.rooms).toHaveLength(1);
  expect(list.rooms[0]).toMatchObject({ roomId, owner: "合成玩家0" });
  expect(JSON.stringify(list)).not.toMatch(
    /(200000000000000|guildId|source|reservation|digest|locator|reference|watchRef|sessionId|actorId)/,
  );
  expect(JSON.stringify(list)).not.toContain(t.ctx(0).player.id);
  expect(JSON.stringify(list)).not.toContain(String(seat?.digest));
  t.ctx(2).source.parentId = code(7);
  expect((await t.get(2)).rooms).toHaveLength(0);
  refused(await t.request(2, cmd("join", { roomId, game: "x1" })), "NO_ROOM");
  const results = await Promise.all([
    t.request(1, cmd("quick", { game: "x1" })),
    t.request(3, cmd("join", { roomId, game: "x1" })),
  ]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(t.seat(0)?.members).toBe(2);
  expect(t.seat(0)?.statuses).toEqual(["online", "online"]);
  expect(t.starts()).toBe(0);
});
it("私人预留、混合补位、冷却、拒绝和取消共用 Discord 原房，不暴露实际引用", async () => {
  const t = await fixture();
  await t.get(1);
  await t.get(2);
  await t.get(3);
  const roomId = await t.open(0, "m1");
  expect((await t.get(1)).rooms).toEqual([]);
  const ids = await Promise.all([t.search(0, 1), t.search(0, 2)]);
  const sent = await t.send(0, roomId, ids);
  expect(sent.slots).toBe(1);
  expect(sent.outgoing).toHaveLength(2);
  expect((await t.bot(0, "invite", { targetId: code(1) })).status).toBe("cooldown");
  const inbox = await t.get(1);
  expect(inbox.inbox[0]).toMatchObject({
    game: "大众麻将",
    mode: "friends",
    members: 1,
    capacity: 4,
  });
  const reference = t.seat(0)?.pending[0]?.reference;
  if (!reference) throw Error("缺预留");
  expect(JSON.stringify([sent, inbox])).not.toContain(reference);
  expect(JSON.stringify([sent, inbox])).not.toContain(code(1));
  const inviteId = inbox.inbox[0]?.inviteId;
  refused(await t.request(3, cmd("accept", { inviteId })), "EXPIRED");
  const published = await t.get(0, cmd("publishRoom", { roomId }));
  expect(published.seat).toMatchObject({ mode: "mixed", publicSlots: 1 });
  await t.get(3, cmd("quick", { game: "m1" }));
  refused(await t.request(4, cmd("quick", { game: "m1" })), "NO_ROOM");
  await t.get(1, cmd("decline", { inviteId }));
  expect(t.seat(0)?.publicSlots).toBe(1);
  const state = await t.get(0);
  expect(state.outgoing?.find((row) => row.id === ids[0])?.status).toBe("declined");
  refused(
    await t.request(0, cmd("invite", { roomId, targetIds: [ids[0]], via: "web" })),
    "COOLDOWN",
  );
  const left = state.outgoing?.find((row) => row.status === "pending");
  await t.get(0, cmd("cancel", { roomId, inviteId: left?.inviteId }));
  expect((await t.get(2)).inbox).toHaveLength(0);
  expect(t.seat(0)?.mode).toBe("public");
  expect(t.seat(0)?.publicSlots).toBe(2);
});
it("多张同区 Bot 邀请在重开房间宿主后可分别领取，预留可继续到桌", async () => {
  const t = await fixture();
  const a = await t.bot(0, "inviteMany", { game: "x1", targetIds: [code(2)] });
  const b = await t.bot(1, "inviteMany", { game: "d1", targetIds: [code(2)] });
  expect(a.status).toBe("ok");
  expect(b.status).toBe("ok");
  expect((await t.get(2)).inbox).toHaveLength(2);
  const first = await t.get(0);
  expect(first.seat).toMatchObject({ reserved: true, host: true });
  expect(t.view(0)).toBeNull();
  await t.restart();
  const resumed = await t.get(2);
  expect(resumed.inbox).toHaveLength(2);
  await t.get(0, cmd("enter", { roomId: a.teamId }));
  expect(t.view(0)).toMatchObject({ roomId: a.teamId, phase: "waiting" });
  const invite = resumed.inbox.find((r) => r.game === "中国象棋");
  const action = cmd("accept", { inviteId: invite?.inviteId });
  const accepted = await t.get(2, action);
  expect(accepted.seat?.roomId).toBe(a.teamId);
  expect(accepted.inbox).toHaveLength(1);
  expect(t.seat(2)?.reservation).toBeUndefined();
  await t.get(2, action);
  refused(await t.request(2, cmd("accept", { inviteId: invite?.inviteId })), "EXPIRED");
  expect((await t.bot(2, "join", { inviteId: a.invitations?.[0]?.inviteId })).status).toBe(
    "expired",
  );
  t.advance(300000);
  expect((await t.get(2)).inbox).toEqual([]);
  expect(t.seat(1)?.remaining).toBe(2);
  expect(t.starts()).toBe(0);
});
it("切桌需要原桌确认，事务失败保留原桌，确认不能被挪给下一桌", async () => {
  const t = await fixture();
  const roomId = await t.open(1, "m1", "public");
  const switchFrom = await t.open(0, "d1");
  const prompt = await t.request(0, cmd("quick", { game: "m1" }));
  expect(prompt).toMatchObject({
    ok: false,
    code: "CONFIRM_SWITCH",
    switchFrom,
    roomId,
    game: "m1",
  });
  const join = () => cmd("join", { roomId, game: "m1", switchFrom });
  t.conflict(true);
  refused(await t.request(0, join()), "FULL");
  expect(t.seat(0)?.roomId).toBe(switchFrom);
  expect(t.seat(1)?.members).toBe(1);
  t.conflict(false);
  await t.get(0, join());
  expect(t.seat(0)?.roomId).toBe(roomId);
  expect(t.records.size).toBe(1);
  expect(t.seat(1)?.members).toBe(2);
  const other = await t.open(3, "m2", "public");
  refused(await t.request(0, cmd("join", { roomId: other, game: "m2", switchFrom })), "EXPIRED");
  expect(t.seat(0)?.roomId).toBe(roomId);
  expect(t.seat(3)?.members).toBe(1);
});
it("只有仍在原区且仍有效的候选可以收件，等待存储中撤销资格不落位", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "fuse");
  await t.get(1);
  t.ctx(2).source.channelId = code(2);
  await t.get(2);
  const results = (await t.get(0, { type: "search", query: "合成玩家" })).results;
  expect(results?.players.map((r) => r.name)).toEqual(["合成玩家1"]);
  const target = await t.search(0, 1);
  const input = () => cmd("invite", { roomId, targetIds: [target], via: "web" });
  t.ctx(1).present = () => false;
  refused(await t.request(0, input()), "FORBIDDEN");
  t.ctx(1).present = () => true;
  await t.get(1);
  const started = gate(),
    wait = gate();
  const put = t.store.put;
  t.store.put = async (...args) => {
    if (args[0].startsWith("offer:")) {
      started.resolve();
      await wait.promise;
    }
    return put(...args);
  };
  const response = t.request(0, input());
  await started.promise;
  t.ctx(1).present = () => false;
  wait.resolve();
  refused(await response, "EXPIRED");
  expect(t.seat(0)?.pending).toEqual([]);
  t.ctx(1).present = () => true;
  expect((await t.get(1)).inbox).toEqual([]);
  t.ctx(0).source.channelId = code(2);
  expect((await t.get(0)).seat).toBeNull();
  refused(await t.request(0, cmd("publishRoom", { roomId })), "WRONG_AREA");
});
it("房主控制只作用于本人等待桌，锁定后停止快加，移交后旧房主不能解散", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "d1", "public");
  await t.get(1, cmd("join", { roomId, game: "d1" }));
  refused(await t.request(1, cmd("lock", { roomId })), "NOT_HOST");
  await t.get(0, cmd("lock", { roomId }));
  refused(await t.request(2, cmd("quick", { game: "d1" })), "NO_ROOM");
  await t.get(0, cmd("unlock", { roomId }));
  await t.get(2, cmd("quick", { game: "d1" }));
  const first = await t.get(0);
  const second = first.seat?.seats.find((m) => m.name === "合成玩家1")?.id;
  const last = first.seat?.seats.find((m) => m.name === "合成玩家2")?.id;
  await t.get(0, cmd("kick", { roomId, targetId: last }));
  expect(t.seat(2)).toBeNull();
  await t.get(0, cmd("transfer", { roomId, targetId: second }));
  refused(await t.request(0, cmd("disband", { roomId })), "NOT_HOST");
  expect(t.seat(1)?.host).toBe(true);
  await t.get(0, cmd("leave", { roomId }));
  await t.get(1, cmd("disband", { roomId }));
  expect(t.records.size).toBe(0);
});
it("网页从非整秒发私信时保留原五分钟留座，仅将 Bot 时间换为与邀请卡一致的毫秒", async () => {
  const calls: Record<string, unknown>[] = [];
  const port = webPort(area.guildId, "当前服务器", async (path, body) => {
    if (path !== "/invite") return null;
    calls.push(body);
    return { ok: true };
  });
  const t = await fixture(port);
  const roomId = await t.open(0, "m2");
  await t.get(1);
  t.advance(623);
  const targetIds = [await t.search(0, 1)];
  const result = await t.get(0, cmd("invite", { roomId, targetIds, via: "dm" }));
  expect(calls).toHaveLength(1);
  const expiresAt = result.outgoing?.[0]?.expiresAt;
  expect(expiresAt).toBe(1_800_000_300_623);
  expect(calls[0]).toMatchObject({
    via: "dm",
    source: area,
    teamId: roomId,
    invitations: [{ targetId: code(1), expiresAt: 1_800_000_300_000 }],
  });
  t.advance(299999);
  expect((await t.get(1)).inbox[0]?.expiresAt).toBe(expiresAt);
  t.advance(1);
  expect((await t.get(1)).inbox).toHaveLength(0);
});
it("网页招募按原桌本次版本对接，撤回和重发不能借用上一张卡", async () => {
  const calls: Record<string, unknown>[] = [];
  const t = await fixture(
    webPort(area.guildId, "当前服务器", async (path, body) => {
      if (path !== "/recruit") return null;
      calls.push(body);
      return { ok: true };
    }),
  );
  const created = await t.get(0, cmd("create", { game: "m2", mode: "public", recruit: true }));
  const roomId = created.seat?.roomId;
  const version = t.seat(0)?.recruitVersion;
  if (version === undefined) throw Error("缺少本次招募版本");
  expect(version).toBeGreaterThan(0);
  await t.get(0, cmd("withdraw", { roomId }));
  await t.get(0, cmd("recruit", { roomId }));
  expect(t.seat(0)?.recruitVersion).toBeGreaterThan(version);
  expect(calls).toMatchObject([
    { type: "recruit", teamId: roomId, recruitVersion: version },
    { type: "withdraw", teamId: roomId, recruitVersion: version },
    { type: "recruit", teamId: roomId, recruitVersion: t.seat(0)?.recruitVersion },
  ]);
});
it("无需投递时不提供跨平台按钮，单独装配私信端口后不自动改用频道，重放不重复通知", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "m2");
  await t.get(1);
  const targetIds = [await t.search(0, 1)];
  expect((await t.get(0)).via).toEqual(["web"]);
  refused(await t.request(0, cmd("invite", { roomId, targetIds, via: "dm" })), "FORBIDDEN");
  refused(await t.request(0, cmd("recruit", { roomId })), "FORBIDDEN");
  refused(
    await t.request(3, cmd("create", { mode: "public", game: "m2", recruit: true })),
    "FORBIDDEN",
  );
  expect(t.seat(0)?.pending).toHaveLength(0);
  const attempts: string[] = [];
  const u = await fixture({
    invite: async (payload) => {
      expect(payload.current()).toBe(true);
      attempts.push(payload.via);
      return false;
    },
  });
  const table = await u.open(0, "m2");
  await u.get(1);
  const targets = [await u.search(0, 1)];
  const input = cmd("invite", { roomId: table, targetIds: targets, via: "dm" });
  expect((await u.get(0)).via).toEqual(["web", "dm"]);
  refused(await u.request(0, { ...input, actionId: randomUUID(), via: "channel" }), "FORBIDDEN");
  refused(await u.request(0, input), "DELIVERY_FAILED");
  refused(await u.request(0, input), "STALE");
  expect(attempts).toEqual(["dm"]);
  expect((await u.get(1)).inbox).toHaveLength(1);
});
it("按原号只读核对，换人、换会话、换区和撤权不返回原结果，查询不占用写号", async () => {
  const t = await fixture();
  const order = cmd("create", { mode: "public", game: "x1" });
  const read = { type: "receipt", actionId: order.actionId };
  const answer = (status: string) => ({ ok: true, receipt: { actionId: order.actionId, status } });
  expect(await t.request(0, read)).toEqual(answer("missing"));
  for (const extra of [
    { actionId: "x" },
    { actorId: code(1) },
    { game: "x1" },
    { roomId: randomUUID() },
  ])
    refused(await t.request(0, { ...read, ...extra }), "BAD_COMMAND");
  await t.get(0, order);
  const before = structuredClone(t.records);
  const write = vi.spyOn(t.store, "put");
  expect(await t.request(0, read)).toEqual(answer("confirmed"));
  expect(await t.request(1, read)).toEqual(answer("missing"));
  const c = t.ctx(0);
  const original = { ...c };
  c.sessionId = randomUUID();
  expect(await t.request(0, read)).toEqual(answer("missing"));
  c.sessionId = original.sessionId;
  c.source = { ...area, channelId: code(40) };
  expect(await t.request(0, read)).toEqual(answer("missing"));
  c.source = original.source;
  t.policy("v2");
  refused(await t.request(0, read), "UNAUTHORIZED");
  c.revision = "v2";
  expect(await t.request(0, read)).toEqual(answer("missing"));
  expect(write).not.toHaveBeenCalled();
  expect(t.records).toEqual(before);
});
it("命令拒绝与未查到分开，读回执期间资格失效不返回旧结果", async () => {
  const t = await fixture();
  const lock = cmd("lock", { roomId: randomUUID() });
  refused(await t.request(0, lock), "EXPIRED");
  const lookup = { type: "receipt", actionId: lock.actionId };
  expect(await t.request(0, lookup)).toEqual({
    ok: true,
    receipt: { actionId: lock.actionId, status: "rejected" },
  });
  const read = t.store.read.bind(t.store);
  vi.spyOn(t.store, "read").mockImplementation(async (key) => {
    const value = await read(key);
    if (key.startsWith("lobby:")) t.policy(null);
    return value;
  });
  refused(await t.request(0, lookup), "UNAUTHORIZED");
});
it("入桌推送时已能读到招募在途，之后失联不重发，重新取证仍可核实本桌", async () => {
  const recruit = vi.fn(async () => true);
  const t = await fixture({ recruit });
  const order = cmd("create", { game: "x1", mode: "public", recruit: true });
  const lookup = { type: "receipt", actionId: order.actionId };
  const c = t.ctx(0),
    arrive = c.arrived;
  let early: WebLobbyReply | undefined;
  c.arrived = async () => {
    await arrive();
    early = await t.request(0, lookup);
    c.current = () => false;
  };
  refused(await t.request(0, order), "UNAUTHORIZED");
  c.current = () => true;
  const s = await t.get(0);
  expect(early).toEqual({
    ok: true,
    receipt: { actionId: order.actionId, status: "delivery-pending", scope: s.scope },
  });
  expect(await t.request(0, lookup)).toEqual({
    ok: true,
    receipt: { actionId: order.actionId, status: "delivery-failed", scope: s.scope },
  });
  refused(await t.request(0, order), "STALE");
  expect(recruit).not.toHaveBeenCalled();
});
it("邀请保留名额后投递在途与失败可分辨，重建大厅仍按原号核对，撤销后不套用新邀请", async () => {
  const hold = gate(),
    entered = gate();
  const invite = vi.fn(async () => {
    entered.resolve();
    await hold.promise;
    throw Error("合成投递断开");
  });
  const t = await fixture({ invite });
  const roomId = await t.open(0, "m1");
  await t.get(1);
  const input = cmd("invite", { roomId, targetIds: [await t.search(0, 1)], via: "dm" });
  const read = { type: "receipt", actionId: input.actionId };
  const active = t.request(0, input);
  await entered.promise;
  try {
    expect(await t.request(0, read)).toMatchObject({
      ok: true,
      receipt: { actionId: input.actionId, status: "delivery-pending" },
    });
  } finally {
    hold.resolve();
  }
  refused(await active, "DELIVERY_FAILED");
  await t.restart();
  const s = await t.get(0);
  const sent = s.outgoing?.[0];
  expect(sent?.status).toBe("pending");
  const result = await t.request(0, read);
  expect(result).toEqual({
    ok: true,
    receipt: {
      actionId: input.actionId,
      status: "delivery-failed",
      scope: s.scope,
      invites: [sent?.inviteId],
    },
  });
  const raw = JSON.stringify(result);
  for (const value of [
    roomId,
    t.ctx(1).discordId,
    t.ctx(0).sessionId,
    t.seat(0)?.pending[0]?.reference,
  ])
    expect(raw).not.toContain(value);
  await t.get(0, cmd("cancel", { roomId, inviteId: sent?.inviteId }));
  t.advance(60_001);
  await t.get(1);
  await t.send(0, roomId, [await t.search(0, 1)]);
  expect(t.seat(0)?.pending).toHaveLength(1);
  expect(await t.request(0, read)).toEqual({
    ok: true,
    receipt: { actionId: input.actionId, status: "delivery-failed" },
  });
  expect(invite).toHaveBeenCalledTimes(1);
});
it("招募转入等待桌前已保存外部结果，撤回和同桌重发不沿用旧投递提示", async () => {
  const recruit = vi.fn(async () => false);
  const t = await fixture({ recruit });
  const input = cmd("create", { game: "d1", mode: "public", recruit: true });
  refused(await t.request(0, input), "DELIVERY_FAILED");
  const s = await t.get(0);
  const read = { type: "receipt", actionId: input.actionId };
  expect(await t.request(0, read)).toEqual({
    ok: true,
    receipt: { actionId: input.actionId, status: "delivery-failed", scope: s.scope },
  });
  expect(recruit).toHaveBeenCalledTimes(1);
  const roomId = s.seat?.roomId;
  refused(await t.request(0, cmd("withdraw", { roomId })), "DELIVERY_FAILED");
  refused(await t.request(0, cmd("recruit", { roomId })), "DELIVERY_FAILED");
  expect(await t.request(0, read)).toEqual({
    ok: true,
    receipt: { actionId: input.actionId, status: "delivery-failed" },
  });
  expect(recruit).toHaveBeenCalledTimes(3);
});
it("娱乐互动仅私人等待桌生效，实际修改清准备，重复同值保留，公开或混合时回到关闭", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "m1");
  await t.get(1);
  await t.send(0, roomId, [await t.search(0, 1)]);
  const inbox = await t.get(1);
  await t.get(1, cmd("accept", { inviteId: inbox.inbox[0]?.inviteId }));
  await t.ready(1);
  const before = t.view(1).readyEpoch;
  const action = () => cmd("social", { roomId, enabled: true });
  refused(await t.request(1, action()), "NOT_HOST");
  const result = await t.get(0, action());
  expect(result.seat?.enabled).toBe(true);
  for (const i of [0, 1]) expect(t.view(i).socialEnabled).toBe(true);
  expect(await t.confirm(1, {})).toEqual({ ok: false, code: "STALE" });
  expect(await t.confirm(1, { socialEnabled: false })).toEqual({ ok: false, code: "BAD_COMMAND" });
  expect(await t.confirm(1, { readyEpoch: before, socialEnabled: true })).toEqual({
    ok: false,
    code: "STALE",
  });
  expect(t.view(1).readyEpoch).toBe(before + 1);
  expect(t.seat(1)?.statuses).toEqual(["online", "online"]);
  await t.ready(1);
  await t.get(0, action());
  expect(t.view(1).readyEpoch).toBe(before + 1);
  expect(t.seat(1)?.statuses).toEqual(["online", "ready"]);
  expect(t.social(1)).toMatchObject({
    enabled: true,
    private: true,
    phase: "waiting",
    owner: false,
    watching: false,
    online: true,
  });
  expect(t.social(2)).toBeNull();
  await t.bot(0, "publishRoom", { teamId: roomId });
  expect(t.social(1)).toMatchObject({ enabled: false, private: false });
  for (const i of [0, 1]) expect(t.view(i)).not.toHaveProperty("socialEnabled");
  expect(await t.confirm(1, { socialEnabled: true })).toEqual({ ok: false, code: "STALE" });
  expect(t.view(1).readyEpoch).toBe(before + 2);
  expect(t.seat(1)?.statuses).toEqual(["online", "online"]);
  refused(await t.request(0, action()), "FORBIDDEN");
  await t.get(0, cmd("stopPublic", { roomId }));
  expect(t.social(1)).toMatchObject({ enabled: false, private: true });
});
it("准备与互动切换以房间队列为准，变更后旧回执不能开局，再开也要确认同一规则", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "x1");
  await t.get(1);
  await t.send(0, roomId, [await t.search(0, 1)]);
  await t.get(1, cmd("accept", { inviteId: (await t.get(1)).inbox[0]?.inviteId }));
  const toggle = (enabled: boolean) =>
    t.directory().manage(t.ctx(0).player.id, roomId, () => true, {
      op: "social",
      revision: "v1",
      game: "x1",
      enabled,
    });
  const old = { actionId: randomUUID(), readyEpoch: t.view(1).readyEpoch };
  const race = await Promise.all([t.confirm(1, old), toggle(true)]);
  expect(race).toMatchObject([{ ok: true }, true]);
  expect(t.view(1).members.every((p: { ready: boolean }) => !p.ready)).toBe(true);
  expect(await t.confirm(1, old)).toMatchObject({
    ok: true,
    room: { socialEnabled: true, readyEpoch: old.readyEpoch + 1 },
  });
  expect(await t.confirm(1, { ...old, socialEnabled: true })).toEqual({
    ok: false,
    code: "BAD_COMMAND",
  });
  await t.ready(0);
  const late = { readyEpoch: t.view(1).readyEpoch, socialEnabled: true };
  expect(await Promise.all([toggle(false), t.confirm(1, late)])).toMatchObject([
    true,
    { ok: false, code: "STALE" },
  ]);
  expect(t.starts()).toBe(0);
  expect(t.seat(1)?.statuses).toEqual(["online", "online"]);
  expect(await toggle(true)).toBe(true);
  await t.ready(0);
  expect(await t.confirm(1, late)).toEqual({ ok: false, code: "STALE" });
  expect(await Promise.all([t.confirm(1, { socialEnabled: true }), toggle(false)])).toMatchObject([
    { ok: true },
    false,
  ]);
  expect(t.view(1).phase).toBe("playing");
  expect(t.view(1)).not.toHaveProperty("socialEnabled");
  expect(t.social(1)?.enabled).toBe(true);
  const first = t.view(1).gameId;
  expect(await toggle(false)).toBe(false);
  await t.act(0, { type: "resign" });
  expect(await toggle(false)).toBe(false);
  for (const i of [0, 1]) {
    expect(t.view(i)).toMatchObject({ phase: "finished", socialEnabled: true });
    const checks = t.starts();
    expect(await t.confirm(i, {})).toEqual({ ok: false, code: "STALE" });
    expect(t.starts()).toBe(checks);
    await t.ready(i);
  }
  expect(t.view(1).phase).toBe("playing");
  expect(t.view(1).gameId).not.toBe(first);
  expect(t.social(1)?.enabled).toBe(true);
});
it.each(["public", "friends"])(
  "真实象棋 %s 桌的在局、等待、可加、可观战分别计数，私桌不出房主",
  async (mode) => {
    const t = await fixture();
    t.ctx(0).player.avatarUrl = "https://cdn.discordapp.com/embed/avatars/2.png";
    const roomId = await t.open(0, "x1", mode);
    await t.get(1);
    await t.get(2);
    t.ctx(3).source.channelId = code(3);
    await t.get(3);
    const visible = mode === "public" ? 1 : 0;
    expect((await t.get(2)).counts).toEqual({
      online: 3,
      playing: 0,
      waiting: visible,
      watching: 0,
      available: visible,
    });
    if (mode === "public") await t.get(1, cmd("quick", { game: "x1" }));
    else {
      await t.send(0, roomId, [await t.search(0, 1)]);
      const invitation = (await t.get(1)).inbox[0];
      await t.get(1, cmd("accept", { inviteId: invitation?.inviteId }));
    }
    expect((await t.get(2)).counts).toMatchObject({ waiting: visible, available: 0, playing: 0 });
    await t.get(0, cmd("openWatch", { roomId }));
    await t.ready(0);
    await t.ready(1);
    expect(t.starts()).toBe(1);
    const state = await t.get(2);
    expect(state.counts).toEqual({ online: 3, waiting: 0, playing: 1, available: 0, watching: 1 });
    expect(state.games.find((g) => g.game === "x1")).toMatchObject({
      playing: 1,
      waiting: 0,
      watching: 1,
      available: 0,
      online: 2,
    });
    const table = state.spectating[0];
    expect(table?.owner).toBe(mode === "public" ? "合成玩家0" : undefined);
    expect(table?.avatar).toBe(mode === "public" ? t.ctx(0).player.avatarUrl : undefined);
    expect(t.social(0)).toMatchObject({
      phase: "playing",
      owner: true,
      private: mode === "friends",
      enabled: false,
    });
    const watch = () => cmd("watch", { roomId, game: "x1", watchId: table?.watchId });
    refused(await t.request(3, watch()), "EXPIRED");
    refused(await t.request(0, watch()), "OCCUPIED");
    await t.get(2, watch());
    expect(t.social(2)).toBeNull();
    expect(t.seat(2)).toBeNull();
    expect((await t.entry.resumeWatch(t.ctx(2).sessionId, code(2)))?.kind).toBe("watch");
    expect(JSON.stringify(state)).not.toMatch(
      /(watchRef|legal|gameId|hand|guildId|sessionId|actorId|source)/,
    );
    refused(await t.request(0, cmd("social", { roomId, enabled: true })), "FORBIDDEN");
    refused(await t.request(0, cmd("disband", { roomId })), "OCCUPIED");
    const events: LobbyChange[] = [];
    const stop = t.directory().onLobby((change) => events.push(change));
    const red = t.view(0).frame.view.red;
    await t.act(red, { type: "move", from: "h2", to: "e2" });
    await t.act(red, { type: "requestUndo" });
    expect(events).toEqual([]);
    stop();
  },
);
it("邀请和解散只提醒相应双方，已退成员不再接收私桌变化", async () => {
  const t = await fixture();
  const first = t.ctx(0).player.id;
  const events: LobbyChange[] = [];
  const stop = t.directory().onLobby((row) => events.push(row));
  const roomId = await t.open(0, "d1");
  await t.get(1);
  await t.get(2);
  events.length = 0;
  await t.send(0, roomId, [await t.search(0, 1)]);
  const recipient = (i: number) => createHash("sha256").update(code(i)).digest("hex");
  expect(events).toEqual([
    { source: area, accounts: [first], roomId, public: false, targets: [recipient(1)] },
  ]);
  const invited = await t.get(1);
  await t.get(1, cmd("accept", { inviteId: invited.inbox[0]?.inviteId }));
  await t.get(1, cmd("leave", { roomId }));
  events.length = 0;
  await t.send(0, roomId, [await t.search(0, 2)]);
  await t.get(0, cmd("disband", { roomId }));
  expect(events).toHaveLength(2);
  expect(events.at(-1)).toEqual({
    source: area,
    accounts: [first],
    roomId,
    public: false,
    targets: [recipient(2)],
    removed: true,
  });
  stop();
  await t.open(3, "x1", "public");
  expect(events).toHaveLength(2);
});
it("公开补位分开更新，旁路回调异常不影响落库，心跳与重复设置静默", async () => {
  const t = await fixture();
  const events: LobbyChange[] = [];
  t.directory().onLobby(() => {
    throw Error("模拟断开的传输层");
  });
  t.directory().onLobby((row) => events.push(row));
  const roomId = await t.open(0, "x1");
  events.length = 0;
  await t.get(0, cmd("publishRoom", { roomId }));
  expect(events).toHaveLength(1);
  expect(events[0]?.public).toBe(true);
  await t.get(0);
  await t.get(1);
  await t.get(0, cmd("publishRoom", { roomId }));
  expect(events).toHaveLength(1);
  await t.get(0, cmd("stopPublic", { roomId }));
  expect(events).toHaveLength(2);
  expect(events[1]?.public).toBe(true);
});
it("到场受阻保留本人预留，恢复入口不会给其他人代入席", async () => {
  const t = await fixture();
  const directory = t.directory();
  const original = directory.claim;
  directory.claim = async () => false;
  const reply = await t.request(0, cmd("create", { game: "d1", mode: "friends" }));
  refused(reply, "EXPIRED");
  const roomId = t.seat(0)?.roomId;
  expect(reply.state?.seat?.reserved).toBe(true);
  expect(t.view(0)).toBeNull();
  directory.claim = original;
  refused(await t.request(1, cmd("enter", { roomId })), "EXPIRED");
  await t.get(0, cmd("enter", { roomId }));
  expect(t.seat(0)?.statuses).toEqual(["online"]);
  expect(t.view(0).phase).toBe("waiting");
});
it("私信投递尚未完成时，取消邀请后旧投递凭证立即失效", async () => {
  const reached = gate(),
    wait = gate();
  let allowed = false;
  const t = await fixture({
    invite: async ({ current }) => {
      reached.resolve();
      await wait.promise;
      allowed = current();
      return allowed;
    },
  });
  const roomId = await t.open(0, "m1");
  await t.get(1);
  const targetIds = [await t.search(0, 1)];
  const sending = t.request(0, cmd("invite", { roomId, targetIds, via: "dm" }));
  await reached.promise;
  const offer = (await t.get(0)).outgoing?.[0];
  await t.get(0, cmd("cancel", { roomId, inviteId: offer?.inviteId }));
  wait.resolve();
  await sending;
  expect(allowed).toBe(false);
  expect((await t.get(1)).inbox).toHaveLength(0);
});
it("同毫秒撤回并重发招募时，旧版投递不能继承新授权", async () => {
  const reached = gate(),
    wait = gate();
  let calls = 0,
    allowed = false;
  const t = await fixture({
    recruit: async ({ current, type }) => {
      if (type === "withdraw") return true;
      if (++calls === 1) {
        reached.resolve();
        await wait.promise;
        allowed = current();
        return allowed;
      }
      return current();
    },
  });
  const roomId = await t.open(0, "d1", "public");
  const sending = t.request(0, cmd("recruit", { roomId }));
  await reached.promise;
  await t.get(0, cmd("withdraw", { roomId }));
  await t.get(0, cmd("recruit", { roomId }));
  wait.resolve();
  await sending;
  expect(calls).toBe(2);
  expect(allowed).toBe(false);
});
it("仅因时间到期释放最后一个公开空位也通知一次，不续等候、不产生房间写入", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "x1", "public");
  await t.get(1);
  await t.send(0, roomId, [await t.search(0, 1)]);
  expect((await t.get(2)).counts.available).toBe(0);
  const prior = structuredClone(t.records.get(roomId));
  const events: LobbyChange[] = [];
  t.directory().onLobby((change) => events.push(change));
  t.advance(299999);
  await t.pulse();
  expect(events).toHaveLength(0);
  t.advance(1);
  await t.pulse();
  await t.pulse();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ public: true, roomId });
  expect((await t.get(2)).counts.available).toBe(1);
  expect(t.records.get(roomId)).toEqual(prior);
  t.advance(1500000);
  await t.pulse();
  expect(t.seat(0)).toBeNull();
  expect(events.at(-1)?.removed).toBe(true);
});
it("终局可转让房主但不可踢人，不能更改已经裁决的对局", async () => {
  const t = await fixture();
  const roomId = await t.open(0, "x1", "public");
  await t.get(1, cmd("quick", { game: "x1" }));
  await t.ready(0);
  await t.ready(1);
  await t.act(0, { type: "resign" });
  const seat = (await t.get(0)).seat;
  expect(seat?.phase).toBe("finished");
  const targetId = seat?.seats.find((p) => !p.self)?.id;
  expect(targetId).toBeDefined();
  const before = t.view(1).result;
  refused(await t.request(0, cmd("kick", { roomId, targetId })), "OCCUPIED");
  await t.get(0, cmd("transfer", { roomId, targetId }));
  expect(t.seat(1)?.host).toBe(true);
  expect(t.view(1).result).toEqual(before);
});

it("原生大厅通道只用可见区域，双端组队、入桌及聊天使用同一份原席和真实阶段", async () => {
  const t = await fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(1_800_000_000_000);
  const background = new Set<Promise<void>>();
  const sockets: AbortController[] = [];
  const lookup = vi.fn(async () => [
    { source: area, name: "对局区", guild: "内测" },
    { source: { ...area, channelId: code(40) }, name: "大厅", guild: "内测" },
  ]);
  const family = clubChannels(t.directory(), t.entry, t.store, { visible: lookup }, background);
  function connect(i: number) {
    const c = t.ctx(i);
    const socket = new EventEmitter();
    const stop = new AbortController();
    sockets.push(stop);
    let watching = false;
    const frames = vi.fn();
    const bubbles = vi.fn();
    const changes = vi.fn();
    socket.on("room:history", frames);
    socket.on("room:talk", bubbles);
    socket.on("web:changed", changes);
    const history = family.attach({
      ...c,
      socket: socket as unknown as Socket,
      signal: stop.signal,
      valid: () => true,
      watching: () => watching,
      verify: async () => true,
    });
    async function ask<T>(key: string, data: unknown) {
      const messages: T[] = [];
      expect(socket.emit(key, data, (reply: T) => messages.push(reply))).toBe(true);
      for (let i = 0; i < 8 && !messages.length; i++) await vi.advanceTimersByTimeAsync(2);
      expect(messages, JSON.stringify([key, data])).toHaveLength(1);
      await Promise.all([...background]);
      return messages[0] as T;
    }
    async function state(input: unknown = { type: "state" }) {
      const reply = await ask<WebLobbyReply>("web:lobby", { areaId: area.channelId, input });
      if (!reply.ok) throw Error(reply.code);
      if (!reply.state) throw Error("缺少大厅状态");
      return reply.state;
    }
    return {
      bubbles,
      frames,
      changes,
      history,
      stop,
      ask,
      state,
      watch: () => {
        watching = true;
        history();
      },
    };
  }
  try {
    const a = connect(0),
      b = connect(1),
      observer = connect(2);
    const grant = await a.ask("web:areas", {});
    expect(grant).not.toHaveProperty("selected");
    expect(await a.ask("web:areas", { guildId: area.guildId })).toMatchObject({
      ok: false,
      code: "BAD_COMMAND",
    });
    await b.state();
    const create = cmd("create", { game: "x1", mode: "friends" });
    const roomId = (await a.state(create)).seat?.roomId;
    expect(roomId).toBeTruthy();
    const input = { type: "receipt", actionId: create.actionId };
    expect(await b.ask("web:lobby", { areaId: code(40), input })).toEqual({
      ok: false,
      code: "WRONG_AREA",
    });
    for (const [client, status] of [
      [a, "confirmed"],
      [b, "missing"],
    ] as const) {
      expect(await client.ask("web:lobby", { areaId: area.channelId, input })).toEqual({
        ok: true,
        receipt: { actionId: create.actionId, status },
      });
    }
    const target = (await a.state({ type: "search", query: "合成玩家1" })).results?.players[0]?.id;
    expect(target).toBeTruthy();
    await a.state(cmd("invite", { roomId, via: "web", targetIds: [target] }));
    const inviteId = (await b.state()).inbox[0]?.inviteId;
    expect(inviteId).toBeTruthy();
    expect((await b.state(cmd("accept", { inviteId }))).seat?.roomId).toBe(roomId);
    expect(t.starts()).toBe(0);
    const original = structuredClone(t.view(0));
    a.history();
    b.history();
    observer.history();
    const first = a.frames.mock.calls[0]?.[0];
    expect(first).toMatchObject({
      phase: "waiting",
      canText: true,
      preferenceKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(first.preferenceKey).not.toBe(b.frames.mock.calls[0]?.[0].preferenceKey);
    const note = {
      roomId,
      gameId: null,
      phase: "waiting",
      actionId: randomUUID(),
      input: { type: "text", text: "来一盘！" },
    };
    expect(await a.ask("room:social", note)).toEqual({ ok: true });
    expect(await a.ask("room:social", note)).toEqual({ ok: false, code: "DUPLICATE" });
    expect(a.bubbles).toHaveBeenCalledTimes(1);
    expect(b.bubbles).toHaveBeenCalledTimes(1);
    expect(observer.bubbles).not.toHaveBeenCalled();
    expect(t.view(0)).toEqual(original);
    expect(lookup).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120011);
    expect(a.changes).toHaveBeenCalledTimes(2);
    await a.state();
    expect(lookup).toHaveBeenCalledTimes(3);
    b.stop.abort();
    const back = connect(1);
    back.history();
    back.history();
    expect(back.frames).toHaveBeenCalledTimes(1);
    expect(back.frames.mock.calls[0]?.[0].preferenceKey).toBe(
      b.frames.mock.calls[0]?.[0].preferenceKey,
    );
    expect(back.frames.mock.calls[0]?.[0].messages).toHaveLength(1);
    expect(back.bubbles).not.toHaveBeenCalled();
    for (const seat of [0, 1]) {
      const task = t.ready(seat);
      await vi.advanceTimersByTimeAsync(10);
      await task;
    }
    expect(t.starts()).toBe(1);
    a.history();
    back.history();
    expect(back.frames.mock.calls.at(-1)?.[0]).toMatchObject({ phase: "playing", canText: true });
    expect(await back.ask("room:social", note)).toEqual({ ok: false, code: "STALE" });
    back.watch();
    expect(back.frames.mock.calls.at(-1)?.[0]).toBeNull();
    expect(await back.ask("room:social", note)).toEqual({ ok: false, code: "UNAUTHORIZED" });
    await vi.advanceTimersByTimeAsync(120111);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(t.view(0).phase).toBe("playing");
  } finally {
    for (const stop of sockets) stop.abort();
    family.close();
    vi.useRealTimers();
  }
});

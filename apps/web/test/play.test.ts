/// <reference types="node" />
import type { RoomReply } from "@odysseia/core/room";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { words } from "../src/access.js";
import Club from "../src/Club.vue";
import { useRoom } from "../src/live.js";
import {
  command,
  invitationUrl,
  leaveHint,
  present,
  type Room,
  shareLink,
  turnOf,
} from "../src/play.js";

const origin = "https://example.test";
const locator = "a".repeat(22);
const link = `${origin}/invite#locator=${locator}`;
function game(): Room {
  return {
    roomId: "room",
    readyEpoch: 4,
    gameId: "game",
    phase: "playing",
    self: 0,
    host: 0,
    members: [{ displayName: "本人", seat: 0, online: true, ready: true, reconnectUntil: null }],
    version: 12,
    stateVersion: 5,
    eventSeq: 7,
    turnMs: 20000,
    serverTime: 100,
    deadline: 20100,
    locator: null,
    result: null,
    game: {
      round: 1,
      target: 8,
      actor: 0,
      last: null,
      reveal: null,
      players: [{ seat: 0, active: true, risk: 10, count: 2 }],
      hand: [
        { id: "first", rank: 8 },
        { id: "second", rank: 8 },
      ],
      legal: ["play"],
    },
  };
}
const play = (r: Room, ...cardIds: string[]) =>
  ({ kind: "act", action: { type: "play", cardIds }, turn: turnOf(r) }) as const;
it("行动只用本人不同实体，绑定局和状态版本", () => {
  const r = game();
  const act = play(r, "first", "second");
  expect(command(act, r)).toMatchObject({
    type: "act",
    roomId: "room",
    gameId: "game",
    expectedVersion: 5,
    action: act.action,
  });
  for (const ids of [[], ["first", "first"], ["missing"], ["first", "second", "third", "fourth"]])
    expect(command(play(r, ...ids), r)).toBeNull();
  expect(command({ ...act, action: { type: "challenge" } }, r)).toBeNull();
  for (const patch of [{ gameId: "another" }, { stateVersion: 6 }, { self: 1 as const }])
    expect(command(act, { ...r, ...patch })).toBeNull();
});
it("非行动席禁用，淘汰视图不含手牌或操作", () => {
  const r = game();
  if (!r.game) throw new Error();
  r.game.actor = 2;
  expect(command(play(r, "first"), r)).toBeNull();
  expect(present(r)).toMatchObject({ table: { game: { legal: [] } } });
  r.game.actor = 0;
  const self = r.game.players[0];
  if (!self) throw new Error();
  self.active = false;
  expect(command(play(r, "first"), r)).toBeNull();
  expect(present(r)).toMatchObject({ table: { game: { hand: [], legal: [] } } });
});
it("只有等待房主可获取同源邀请，拒绝任意导航和查询串", () => {
  const r = game();
  r.locator = locator;
  expect(shareLink(r)).toBeNull();
  r.phase = "waiting";
  expect(shareLink(r)).toBe(link);
  r.self = 1;
  expect(shareLink(r)).toBeNull();
  expect(invitationUrl(link, origin)).toBe(link.slice(origin.length));
  for (const x of [
    "",
    link.replace("/invite", "/"),
    link.replace("#", "?redirect=1#"),
    link.replace(".test", ".test.example"),
    link.replace("//", "//x@"),
    `${link}&other=1`,
  ])
    expect(invitationUrl(x, origin)).toBeNull();
});
type Ack = (e: Error | null, v?: RoomReply) => void;
const io = vi.hoisted(() => vi.fn());
vi.mock(import.meta.resolve("socket.io-client"), () => ({ io }));
function transport() {
  const handlers = new Map<string, (value?: unknown) => void>();
  const callbacks: Ack[] = [];
  const client = {
    connected: true,
    on: (event: string, cb: (value?: unknown) => void) => handlers.set(event, cb),
    emit: vi.fn((_name: string, _data: unknown, cb: Ack) => callbacks.push(cb)),
    connect: () => handlers.get("connect")?.(),
    timeout: () => client,
    removeAllListeners: () => {
      handlers.clear();
      return client;
    },
    disconnect: vi.fn(),
  };
  io.mockReturnValueOnce(client);
  return {
    client,
    callbacks(index: number) {
      const cb = callbacks[index];
      if (!cb) throw new Error("缺少回执");
      return cb;
    },
    deliver: (r: Room | null) => handlers.get("room:state")?.(r),
    conflict: () => handlers.get("connect_error")?.(Error("原席已在其他端连接")),
    replace: () => handlers.get("disconnect")?.("io server disconnect"),
    disconnect: () => handlers.get("disconnect")?.("transport close"),
  };
}
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("fetch", async () =>
    Response.json({ ok: true, version: 1, requestId: "sample", csrfToken: "sample" }),
  );
});
afterEach(() => {
  io.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("推送先到、旧回执后到不回滚。重复点击只发一次", async () => {
  const { client, callbacks, deliver } = transport();
  const live = useRoom(vi.fn());
  await live.start();
  const r = game();
  callbacks(0)(null, { ok: true, room: r });
  live.send(play(r, "first"));
  live.send(play(r, "second"));
  expect(client.emit).toHaveBeenCalledTimes(2);
  deliver({ ...r, version: 14, stateVersion: 7 });
  deliver({ ...r, version: 13, stateVersion: 6 });
  callbacks(1)(null, { ok: true, room: r });
  expect(live.scene.value).toMatchObject({ table: { version: 14 } });
  deliver(null);
  expect(live.scene.value.kind).toBe("lobby");
  live.stop();
});
it("断线立即收起私牌，旧连接回执无效，恢复只同步", async () => {
  vi.useFakeTimers();
  const first = transport();
  const live = useRoom(vi.fn());
  await live.start();
  const r = game();
  first.callbacks(0)(null, { ok: true, room: r });
  live.send(play(r, "second"));
  first.disconnect();
  expect(live.scene.value.kind).toBe("lobby");
  const next = transport();
  await vi.advanceTimersByTimeAsync(10000);
  expect(io).toHaveBeenCalledTimes(1);
  await live.start();
  expect(next.client.emit.mock.calls.map((c) => c[1])).toEqual([{ type: "sync" }]);
  first.callbacks(1)(null, { ok: true, room: r });
  expect(live.scene.value.kind).toBe("lobby");
  next.callbacks(0)(null, { ok: true, room: { ...r, deadline: 20100, serverTime: 18000 } });
  expect(live.scene.value).toMatchObject({ table: { serverTime: 18000 } });
  live.stop();
});
it("拒绝旧版只同步一次，身份失效清空私牌再核验", async () => {
  const { client, callbacks } = transport();
  const check = vi.fn();
  const live = useRoom(check);
  await live.start();
  const r = game();
  callbacks(0)(null, { ok: true, room: r });
  live.send(play(r, "first"));
  callbacks(1)(null, { ok: false, code: "STALE" });
  expect(client.emit.mock.calls[2]?.[1]).toEqual({ type: "sync" });
  callbacks(2)(null, { ok: false, code: "UNAUTHORIZED" });
  expect(check).toHaveBeenCalledTimes(1);
  expect(live.scene.value.kind).toBe("lobby");
});
it("写入超时不补发，同步超时不循环", async () => {
  const first = transport();
  const live = useRoom(vi.fn());
  await live.start();
  first.callbacks(0)(null, { ok: true, room: null });
  live.send({ kind: "create", seconds: 40 });
  expect(first.client.emit.mock.calls[1]?.[1]).toMatchObject({ type: "create", turnMs: 40000 });
  first.callbacks(1)(new Error());
  expect(live.offline.value).toBe(true);
  live.send({ kind: "create", seconds: 40 });
  expect(first.client.emit).toHaveBeenCalledTimes(2);
  live.stop();
});

it("同版本旧时钟不延长，换端被动断开不得争用新连接", async () => {
  vi.useFakeTimers();
  const { client, callbacks, deliver, replace } = transport();
  const check = vi.fn();
  const live = useRoom(check);
  await live.start();
  const r = game();
  callbacks(0)(null, { ok: true, room: r });
  deliver({ ...r, serverTime: 15000 });
  deliver({ ...r, serverTime: 100 });
  expect(live.scene.value).toMatchObject({ table: { serverTime: 15000 } });
  replace();
  await vi.advanceTimersByTimeAsync(10000);
  expect(check).toHaveBeenCalledTimes(1);
  expect(client.emit).toHaveBeenCalledTimes(1);
  expect(live.scene.value.kind).toBe("lobby");
});
it("准备和再来一局使用各自的局标识", () => {
  const r = game();
  expect(command({ kind: "ready", value: true, readyEpoch: 4 }, r)).toBeNull();
  expect(command({ kind: "again", readyEpoch: 4 }, r)).toBeNull();
  expect(
    command(
      { kind: "ready", value: true, readyEpoch: 4 },
      { ...r, phase: "waiting", gameId: null },
    ),
  ).toMatchObject({ gameId: null, type: "ready", ready: true, readyEpoch: 4 });
  expect(command({ kind: "again", readyEpoch: 4 }, { ...r, phase: "finished" })).toMatchObject({
    gameId: "game",
    type: "again",
    readyEpoch: 4,
  });
});

it("撤组原席仅在同步确认后开放原局，不能重开、换席、建房或接邀请", async () => {
  const { client, callbacks, deliver } = transport();
  const live = useRoom(vi.fn(), true);
  await live.start();
  deliver(game());
  expect(live.scene.value.kind).toBe("lobby");
  callbacks(0)(null, { ok: true, room: game() });
  expect(live.scene.value.kind).toBe("game");
  live.send({ kind: "again", readyEpoch: 4 });
  live.send({ kind: "create", seconds: 20 });
  live.send({ kind: "join", link });
  live.send({ kind: "ready", value: true, readyEpoch: 4 });
  expect(client.emit).toHaveBeenCalledTimes(1);
  live.send(play(game(), "first"));
  expect(client.emit.mock.calls[1]?.[1]).toMatchObject({ type: "act" });
  deliver({ ...game(), gameId: "next", version: 14 });
  expect(live.scene.value.kind).toBe("lobby");
  expect(client.disconnect).toHaveBeenCalledTimes(1);
});
it("撤组后拒绝空、等待、终局及非本人投影，断开不自动重连", async () => {
  vi.useFakeTimers();
  for (const room of [
    null,
    { ...game(), phase: "waiting" as const },
    { ...game(), phase: "finished" as const },
    { ...game(), members: [] },
  ]) {
    const { client, callbacks } = transport();
    const live = useRoom(vi.fn(), true);
    await live.start();
    callbacks(0)(null, { ok: true, room });
    expect(live.scene.value.kind).toBe("lobby");
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  }
  const { callbacks, disconnect } = transport();
  const live = useRoom(vi.fn(), true);
  await live.start();
  callbacks(0)(null, { ok: true, room: game() });
  disconnect();
  await vi.advanceTimersByTimeAsync(10000);
  expect(io).toHaveBeenCalledTimes(5);
  expect(live.scene.value.kind).toBe("lobby");
});
it("撤组握手后同步被拒，先到的房间推送不能进入游戏", async () => {
  const { deliver, callbacks } = transport();
  const back = vi.fn();
  const live = useRoom(back, true);
  await live.start();
  deliver(game());
  callbacks(0)(null, { ok: false, code: "UNAUTHORIZED" });
  expect(back).toHaveBeenCalledTimes(1);
  expect(live.scene.value.kind).toBe("lobby");
});

it.each([false, true])(
  "接管只在冲突后显式触发一次，后续普通连接不继承，原席模式 %s",
  async (original) => {
    const first = transport();
    const live = useRoom(vi.fn(), original);
    await live.takeover();
    expect(io).not.toHaveBeenCalled();
    await live.start();
    expect(io.mock.calls[0]?.[0].auth).not.toHaveProperty("takeover");
    first.conflict();
    expect(live.conflict.value).toBe(true);
    const second = transport();
    await live.takeover();
    await live.takeover();
    expect(io).toHaveBeenCalledTimes(2);
    expect(io.mock.calls[1]?.[0].auth.takeover).toBe(true);
    second.callbacks(0)(null, { ok: true, room: game() });
    expect(live.scene.value.kind).toBe("game");
    second.disconnect();
    transport();
    await live.start();
    expect(io.mock.calls[2]?.[0].auth).not.toHaveProperty("takeover");
    live.stop();
  },
);

it("换人后旧准备与再开意图失效，不能替换为新轮次重放", async () => {
  const { client, deliver, callbacks } = transport();
  const live = useRoom(vi.fn());
  await live.start();
  const waiting: Room = { ...game(), phase: "waiting", gameId: null, game: null };
  callbacks(0)(null, { ok: true, room: waiting });
  const clicked = { kind: "ready", readyEpoch: 4, value: true } as const;
  live.send(clicked);
  expect(client.emit.mock.calls[1]?.[1]).toMatchObject({ type: "ready", readyEpoch: 4 });
  const changed: Room = {
    ...waiting,
    readyEpoch: 5,
    version: 13,
    members: waiting.members.map((m) => ({ ...m, ready: false })),
  };
  deliver(changed);
  callbacks(1)(null, { ok: false, code: "STALE" });
  expect(client.emit.mock.calls[2]?.[1]).toEqual({ type: "sync" });
  callbacks(2)(null, { ok: true, room: changed });
  live.send(clicked);
  expect(client.emit).toHaveBeenCalledTimes(3);
  expect(live.scene.value).toMatchObject({
    kind: "room",
    room: { readyEpoch: 5, members: [{ ready: false }] },
  });
  for (const epoch of [0, 4, NaN, -1, 1.5]) {
    expect(
      command(
        { kind: "again", readyEpoch: epoch },
        { ...game(), phase: "finished", readyEpoch: 5 },
      ),
    ).toBeNull();
    expect(
      command(
        { ...clicked, readyEpoch: epoch },
        { ...changed, readyEpoch: epoch === 4 ? 5 : epoch },
      ),
    ).toBeNull();
  }
  live.send({ ...clicked, readyEpoch: 5 });
  expect(client.emit.mock.calls[3]?.[1]).toMatchObject({ type: "ready", readyEpoch: 5 });
  live.stop();
});

it.each(["断网", "超时", "服务不可用"])(
  "已发出动作但%s时保留未知提示，先同步且不重投",
  async (reason) => {
    const first = transport();
    const live = useRoom(vi.fn());
    const r = game();
    await live.start();
    first.callbacks(0)(null, { ok: true, room: r });
    live.send(play(r, "first"));
    if (reason === "断网") first.disconnect();
    else if (reason === "超时") first.callbacks(1)(new Error());
    else first.callbacks(1)(null, { ok: false, code: "UNAVAILABLE" });
    expect(live.error.value).toContain("出牌结果未确认");
    expect(live.scene.value.kind).toBe("lobby");
    expect(live.offline.value).toBe(true);
    live.send(play(r, "first"));
    expect(first.client.emit).toHaveBeenCalledTimes(2);
    const next = transport();
    await live.start();
    expect(next.client.emit.mock.calls.map((c) => c[1])).toEqual([{ type: "sync" }]);
    next.callbacks(0)(null, {
      ok: true,
      room: { ...r, version: r.version + 1, stateVersion: r.stateVersion + 1 },
    });
    expect(live.error.value).toBe("");
    expect(live.pending.value).toBe(false);
    live.stop();
  },
);
it("推送先到仍显示待确认动作，不能误把广播当作本人回执", async () => {
  const first = transport();
  const live = useRoom(vi.fn());
  const r = game();
  await live.start();
  first.callbacks(0)(null, { ok: true, room: r });
  live.send(play(r, "first"));
  first.deliver({ ...r, version: 20, stateVersion: 8 });
  expect(live.sending.value).toBe("出牌");
  expect(live.pending.value).toBe(true);
  first.callbacks(1)(null, { ok: true, room: r });
  expect(live.sending.value).toBe("");
  expect(live.scene.value).toMatchObject({ table: { version: 20 } });
  live.stop();
});

it("Y-W3 满席立刻撤下房主分享地址", () => {
  const r: Room = { ...game(), phase: "waiting", gameId: null, game: null, locator };
  expect(shareLink(r)).toBe(link);
  r.members = ([0, 1, 2, 3] as const).map((seat) => ({
    displayName: "玩家",
    seat,
    ready: false,
    online: true,
    reconnectUntil: null,
  }));
  expect(shareLink(r)).toBeNull();
});

function resultRoom(): Room {
  const r = game();
  return {
    ...r,
    phase: "finished",
    members: r.members.map((m) => ({ ...m, ready: false })),
    result: {
      winner: 0,
      placements: [[0]],
      reason: "last",
      denominator: "1",
      netNumerators: ["0"],
    },
  };
}

it("Y-W4 离开提示只依据本人留席及明确的存活状态", () => {
  const r = game();
  if (!r.game) throw new Error("缺少在局投影");
  expect(leaveHint(present({ ...r, phase: "waiting", game: null, gameId: null }))).toContain(
    "让出座位",
  );
  r.game.hand = [];
  r.game.legal = [];
  expect(leaveHint(present(r))).toBe("仍在对局时退出视为弃权。");
  r.game.players = r.game.players.map((p) => ({ ...p, active: false }));
  expect(leaveHint(present(r))).toBe("你已出局，离开后将停止观战。");
  expect(leaveHint(present({ ...r, members: [] }))).toContain("无法确认");
  r.game.players = [];
  expect(leaveHint(present(r))).toContain("无法确认");
});

it("Y-W4 再开按在线确认计数，离线保座，换人后清零并拒绝旧轮次", async () => {
  const t = transport();
  const live = useRoom(vi.fn());
  const r = resultRoom();
  r.members = ([0, 1, 2, 3] as const).map((seat) => ({
    seat,
    displayName: "测试席",
    ready: seat === 1,
    online: true,
    reconnectUntil: null,
  }));
  const again = { kind: "again", readyEpoch: r.readyEpoch } as const;
  const show = (participant = true) =>
    renderToString(
      createSSRApp(() =>
        h(Club, {
          scene: live.scene.value,
          user: participant ? { displayName: "本人", avatarUrl: null } : null,
          pending: live.pending.value,
          offline: live.offline.value,
          muted: true,
          error: "",
        }),
      ),
    );
  function primary(html: string) {
    const tag = html.match(/<button\b[^>]*\bprimary\b[^>]*>/)?.[0];
    if (!tag) throw new Error("缺少再开按钮");
    return tag;
  }
  try {
    await live.start();
    t.callbacks(0)(null, { ok: true, room: r });
    expect(await show(false)).not.toMatch(/再来一局|已确认再开|返回大厅/);
    live.send(again);
    live.send(again);
    expect(primary(await show())).toMatch(/\sdisabled\b/);
    const confirmed = {
      ...r,
      version: 13,
      members: r.members.map((m) => ({ ...m, ready: m.seat < 2 })),
    };
    t.deliver(confirmed);
    t.callbacks(1)(null, { ok: true, room: confirmed });
    live.send(again);
    expect(t.client.emit).toHaveBeenCalledTimes(2);
    expect(live.pending.value).toBe(false);
    const html = await show();
    expect(html).toContain("已确认再开 2 / 4 人");
    expect(html).toContain("等待其他玩家");
    expect(primary(html)).toMatch(/\sdisabled\b/);

    t.deliver({
      ...confirmed,
      version: 14,
      members: confirmed.members.map((m) =>
        m.seat === 1 ? { ...m, online: false, ready: false, reconnectUntil: 60100 } : m,
      ),
    });
    const offline = await show();
    expect(offline).toContain("已确认再开 1 / 4 人");
    expect(offline).not.toContain("还缺");
    expect(primary(offline)).toMatch(/\sdisabled\b/);

    const changed = {
      ...r,
      readyEpoch: r.readyEpoch + 1,
      version: 15,
      members: r.members.filter((m) => m.seat !== 1).map((m) => ({ ...m, ready: false })),
    };
    t.deliver(changed);
    const short = await show();
    expect(short).toContain("已确认再开 0 / 4 人");
    expect(short).toContain("还缺 1 人");
    expect(short).toContain("返回等待房");
    expect(short).toContain("新玩家入座后，全桌需重新准备");
    expect(primary(short)).not.toMatch(/\sdisabled\b/);
    live.send(again);
    expect(t.client.emit).toHaveBeenCalledTimes(2);
    live.send({ kind: "again", readyEpoch: changed.readyEpoch });
    expect(t.client.emit.mock.calls[2]?.[1]).toMatchObject({
      type: "again",
      readyEpoch: changed.readyEpoch,
      gameId: r.gameId,
    });
    const waiting: Room = {
      ...changed,
      version: 16,
      phase: "waiting",
      gameId: null,
      game: null,
      result: null,
      members: changed.members.map((m) => ({ ...m, ready: m.seat === r.self })),
    };
    t.callbacks(2)(null, { ok: true, room: waiting });
    expect(await show()).toContain("取消准备");
    t.deliver({
      ...waiting,
      version: 17,
      readyEpoch: waiting.readyEpoch + 1,
      members: r.members.map((m) => ({
        ...m,
        displayName: m.seat === 1 ? "补位玩家" : m.displayName,
        ready: false,
      })),
    });
    const filled = await show();
    expect(filled).toContain("补位玩家");
    expect(filled).not.toContain("取消准备");
    live.send({ kind: "ready", readyEpoch: waiting.readyEpoch, value: true });
    expect(t.client.emit).toHaveBeenCalledTimes(3);
  } finally {
    live.stop();
  }
});

it.each(["STALE", "ROOM_UNAVAILABLE"] as const)(
  "Y-W3 再开被 %s 拒绝只复核一次，同版回执后恢复操作提示",
  async (code) => {
    const t = transport();
    const live = useRoom(vi.fn());
    await live.start();
    const r = resultRoom();
    t.callbacks(0)(null, { ok: true, room: r });
    const again = { kind: "again", readyEpoch: 4 } as const;
    live.send(again);
    t.callbacks(1)(null, { ok: false, code });
    live.send(again);
    expect(t.client.emit.mock.calls.map((c) => c[1])).toMatchObject([
      { type: "sync" },
      { type: "again" },
      { type: "sync" },
    ]);
    t.callbacks(2)(null, { ok: true, room: r });
    expect(live.pending.value).toBe(false);
    expect(live.error.value).toContain("再来一局");
    expect(live.error.value).not.toMatch(/正在|邀请/);
    live.send(again);
    t.callbacks(1)(null, { ok: false, code });
    expect(live.sending.value).toBe("再来一局");
    t.callbacks(3)(null, {
      ok: true,
      room: { ...r, version: 13, members: r.members.map((m) => ({ ...m, ready: true })) },
    });
    live.send(again);
    expect(t.client.emit).toHaveBeenCalledTimes(4);
    live.stop();
  },
);

it("Y-W3 再开回执丢失，重连等待期间只允许一次同步，旧端回执不复活", async () => {
  const t = transport();
  const live = useRoom(vi.fn());
  await live.start();
  const r = resultRoom();
  t.callbacks(0)(null, { ok: true, room: r });
  const again = { kind: "again", readyEpoch: 4 } as const;
  live.send(again);
  t.disconnect();
  expect(live.error.value).toContain("再来一局结果未确认");
  const next = transport();
  await live.start();
  await live.start();
  live.send(again);
  t.callbacks(1)(null, { ok: true, room: r });
  expect(live.pending.value).toBe(true);
  expect(live.scene.value.kind).toBe("lobby");
  next.callbacks(0)(null, { ok: true, room: null });
  expect(next.client.emit.mock.calls.map((c) => c[1])).toEqual([{ type: "sync" }]);
  expect(live.error.value).toBe("");
  live.stop();
});

it("Y-W3 失效、满员和无权访问共用可操作的邀请拒绝页", () => {
  const [title, guide, action] = words.ROOM_UNAVAILABLE;
  expect(title).toBe("邀请不可用或无权加入");
  expect(guide).toMatch(/已组队.*我的房间.*尚未加入.*房主/);
  expect(action).toBe("返回大厅");
});

it("Y-W3 同步澄清已离席，不能留在再开页或诱导重投", async () => {
  const t = transport();
  const live = useRoom(vi.fn());
  await live.start();
  t.callbacks(0)(null, { ok: true, room: resultRoom() });
  live.send({ kind: "again", readyEpoch: 4 });
  t.callbacks(1)(null, { ok: false, code: "ROOM_UNAVAILABLE" });
  t.callbacks(2)(null, { ok: true, room: null });
  expect(live.scene.value.kind).toBe("lobby");
  expect(live.error.value).toContain("已返回大厅");
  expect(live.error.value).not.toContain("正在");
  live.stop();
});

it("Y-W3 再开旧拒绝到达时新局已开始，不覆盖新局、不重投", async () => {
  const t = transport();
  const live = useRoom(vi.fn());
  await live.start();
  t.callbacks(0)(null, { ok: true, room: resultRoom() });
  live.send({ kind: "again", readyEpoch: 4 });
  t.deliver({ ...game(), gameId: "next", version: 13 });
  t.callbacks(1)(null, { ok: false, code: "BAD_COMMAND" });
  expect(live.scene.value.kind).toBe("game");
  expect(live.error.value).toBe("");
  expect(t.client.emit).toHaveBeenCalledTimes(2);
  live.stop();
});

it("Y-W3 再开复核本身被拒，退出同步态且只能手动恢复", async () => {
  const t = transport();
  const live = useRoom(vi.fn());
  await live.start();
  t.callbacks(0)(null, { ok: true, room: resultRoom() });
  live.send({ kind: "again", readyEpoch: 4 });
  t.callbacks(1)(null, { ok: false, code: "STALE" });
  t.callbacks(2)(null, { ok: false, code: "STALE" });
  expect(live.offline.value).toBe(true);
  expect(live.pending.value).toBe(false);
  expect(live.error.value).not.toContain("正在");
  expect(t.client.emit).toHaveBeenCalledTimes(3);
  live.stop();
});

it.each(["同连接重复回执", "旧连接首次迟回"] as const)(
  "Y-W4 再开后新局先到，%s不能回滚投影或解锁新局写入",
  async (mode) => {
    const first = transport();
    const recheck = vi.fn();
    const live = useRoom(recheck);
    const members = ([0, 1, 2, 3] as const).map((seat) => ({
      seat,
      displayName: `测试席${seat + 1}`,
      online: true,
      ready: seat === 1 || seat === 2,
      reconnectUntil: null,
    }));
    const g1: Room = {
      ...resultRoom(),
      gameId: "G1",
      members,
      game: null,
      deadline: null,
      version: 12,
      stateVersion: 7,
      eventSeq: 7,
    };
    // 本人先确认，最后一席随后确认开局。压住本人已成功的旧回执。
    const confirmed: Room = {
      ...g1,
      version: 13,
      serverTime: 200,
      members: members.map((m) => (m.seat === 0 ? { ...m, ready: true } : m)),
    };
    const g2: Room = {
      ...game(),
      roomId: g1.roomId,
      gameId: "G2",
      version: 14,
      readyEpoch: g1.readyEpoch + 1,
      stateVersion: 1,
      eventSeq: 1,
      serverTime: 300,
      deadline: 20300,
      members: members.map((m) => ({ ...m, ready: false })),
    };
    const ids = new Set<string>();
    function expectWrite(payload: unknown, expected: object) {
      expect(payload).toEqual({
        roomId: g1.roomId,
        actionId: expect.any(String),
        ...expected,
      });
      if (
        !payload ||
        typeof payload !== "object" ||
        !("actionId" in payload) ||
        typeof payload.actionId !== "string"
      ) {
        throw new Error("写入缺少动作编号");
      }
      expect(payload.actionId.length).toBeGreaterThan(0);
      expect(ids.has(payload.actionId)).toBe(false);
      ids.add(payload.actionId);
    }
    function expectG2() {
      expect(live.scene.value).toMatchObject({
        kind: "game",
        table: {
          roomId: g2.roomId,
          gameId: "G2",
          version: 14,
          readyEpoch: g2.readyEpoch,
          stateVersion: 1,
          eventSeq: 1,
          serverTime: 300,
        },
      });
      expect(live.offline.value).toBe(false);
      expect(recheck).not.toHaveBeenCalled();
    }

    try {
      await live.start();
      first.callbacks(0)(null, { ok: true, room: g1 });
      live.send({ kind: "again", readyEpoch: g1.readyEpoch });
      expectWrite(first.client.emit.mock.calls[1]?.[1], {
        type: "again",
        gameId: "G1",
        readyEpoch: g1.readyEpoch,
      });
      const late = first.callbacks(1);

      first.deliver(g2);
      // 旧房版即使带有更晚的服务器时间也不能覆盖新局。
      first.deliver({ ...confirmed, serverTime: 400 });
      expectG2();
      expect(live.pending.value).toBe(true);
      expect(live.sending.value).toBe("再来一局");
      live.send(play(g2, "first"));
      expect(first.client.emit).toHaveBeenCalledTimes(2);

      let current = first;
      if (mode === "旧连接首次迟回") {
        // 旧回调尚未执行，不能由同一请求的 settled 标记代替连接隔离。
        first.disconnect();
        expect(live.uncertain.value).toBe(true);
        current = transport();
        await live.start();
        expect(current.client.emit.mock.calls.map((c) => c[1])).toEqual([{ type: "sync" }]);
        current.callbacks(0)(null, { ok: true, room: g2 });
      } else {
        late(null, { ok: true, room: confirmed });
      }

      expectG2();
      expect(live.pending.value).toBe(false);
      expect(live.error.value).toBe("");
      const index = mode === "旧连接首次迟回" ? 1 : 2;
      // 两局故意复用席位、状态版本和牌号，仅局号不同。
      live.send(play({ ...g2, gameId: "G1" }, "first"));
      live.send({ kind: "again", readyEpoch: g1.readyEpoch });
      expect(current.client.emit).toHaveBeenCalledTimes(index);

      live.send(play(g2, "first"));
      expectWrite(current.client.emit.mock.calls[index]?.[1], {
        type: "act",
        gameId: "G2",
        expectedVersion: 1,
        action: { type: "play", cardIds: ["first"] },
      });
      const rejected = current.callbacks(index);

      late(null, { ok: true, room: confirmed });
      expectG2();
      expect(live.pending.value).toBe(true);
      expect(live.sending.value).toBe("出牌");
      expect(live.error.value).toBe("");
      live.send(play(g2, "second"));
      expect(current.client.emit).toHaveBeenCalledTimes(index + 1);

      // 当前请求明确拒绝才释放，不能自动重投。
      rejected(null, { ok: false, code: "BAD_COMMAND" });
      expectG2();
      expect(live.pending.value).toBe(false);
      expect(live.sending.value).toBe("");
      expect(live.error.value).toContain("操作未获接受");
      expect(current.client.emit).toHaveBeenCalledTimes(index + 1);

      live.send(play(g2, "second"));
      expectWrite(current.client.emit.mock.calls[index + 1]?.[1], {
        type: "act",
        gameId: "G2",
        expectedVersion: 1,
        action: { type: "play", cardIds: ["second"] },
      });
      rejected(null, { ok: false, code: "BAD_COMMAND" });
      late(null, { ok: true, room: confirmed });
      expect(live.pending.value).toBe(true);
      expect(live.sending.value).toBe("出牌");
      expect(live.error.value).toBe("");
      live.send(play(g2, "first"));
      expect(current.client.emit).toHaveBeenCalledTimes(index + 2);

      // 只有当前新动作的成功回执可以结束等待并推进状态。
      current.callbacks(index + 1)(null, {
        ok: true,
        room: { ...g2, version: 15, stateVersion: 2, eventSeq: 2, serverTime: 500 },
      });
      expect(live.scene.value).toMatchObject({
        kind: "game",
        table: { gameId: "G2", version: 15, stateVersion: 2, eventSeq: 2 },
      });
      expect(live.pending.value).toBe(false);
      expect(live.sending.value).toBe("");
      expect(live.error.value).toBe("");
      expect(ids.size).toBe(3);
      expect(current.client.emit).toHaveBeenCalledTimes(index + 2);
      if (current !== first) expect(first.client.emit).toHaveBeenCalledTimes(2);
      expect(recheck).not.toHaveBeenCalled();
    } finally {
      live.stop();
    }
  },
);

import { type FenghuoView, fenghuoEngine, fenghuoVersion } from "@odysseia/fenghuo-sanguo";
import { afterEach, expect, it, vi } from "vitest";
import { createFree, type Offer } from "../src/free-room.js";
import { useRoom } from "../src/live.js";

const io = vi.hoisted(() => vi.fn());
vi.mock(import.meta.resolve("socket.io-client"), () => ({ io }));
vi.mock("../src/gateway.js", async (original) => ({
  ...(await original<typeof import("../src/gateway.js")>()),
  csrf: async () => ({ headers: { "X-CSRF-Token": "sample" } }),
}));
const offers = (["d1", "x1", "m1", "m2", "fuse", "fog", "fh5", "fh8"] as const).map(
  (game): Offer => ({ game, mode: "free", preset: "standard", label: "标准" }),
);
const request = {
  type: "create",
  mode: "free",
  game: "fh8",
  preset: "standard",
  actionId: "本机测试",
} as const;

async function sync(catalog: "four" | "six" | "seven", entries: Offer[], viaDiscord = false) {
  vi.stubGlobal("window", globalThis);
  const listeners = new Map<string, (value?: unknown) => void>();
  const emit = vi.fn(
    (_event: string, _payload: unknown, _ack: (err: null, response: unknown) => void) => {},
  );
  const socket = {
    connected: true,
    on: (name: string, fn: (value?: unknown) => void) => listeners.set(name, fn),
    connect: () => listeners.get("connect")?.(),
    disconnect: vi.fn(),
    removeAllListeners: () => {
      listeners.clear();
      return socket;
    },
    timeout: () => ({ emit }),
    emit,
  };
  io.mockReturnValueOnce(socket);
  const live = useRoom(vi.fn(), false, catalog);
  await live.start();
  function reply(i: number, response: unknown) {
    const ack = emit.mock.calls[i]?.[2];
    if (!ack) throw Error("没有对应的房间回执");
    ack(null, response);
  }
  const sent = () => emit.mock.calls.map((call) => call[1]);
  expect(sent()).toEqual([{ type: "sync" }]);
  reply(0, { ok: true, scope: "full", room: null, offers: entries, viaDiscord });
  return { live, sent, reply, listeners };
}
afterEach(() => {
  vi.unstubAllGlobals();
  io.mockReset();
});

it("同版选将锁定后，迟到的旧菜单不能恢复操作权", async () => {
  const { live, listeners, sent } = await sync("seven", offers);
  const push = listeners.get("room:state");
  if (!push) throw Error("未订阅房间");
  const context = { now: 0, random: (n: number) => n - 1 };
  const gameId = "测试选将";
  let state = fenghuoEngine.init({ gameId, ruleVersion: fenghuoVersion, seats: 5 }, context).state;
  const project = (seat: number) => fenghuoEngine.project(state, seat);
  function lock(seat: number) {
    const v = project(seat);
    const o = v.self?.actions[0];
    if (!o || v.baseVersion === null) throw Error("没有选将动作");
    const next = fenghuoEngine.reduce(
      state,
      {
        gameId,
        seat,
        actionId: `测试锁定-${seat}`,
        expectedVersion: v.baseVersion,
        action: { type: o.type, key: o.key, cards: [], targets: [] },
      },
      context,
    );
    if (!next) throw Error("选将未受理");
    state = next.state;
  }
  function frame(view: FenghuoView) {
    return {
      game: "fh5",
      roomId: "原房",
      gameId,
      epoch: 7,
      readyEpoch: 3,
      version: 11,
      mode: "free",
      phase: "playing",
      self: 1,
      host: 0,
      timing: "标准",
      members: view.players.map((p) => ({
        seat: p.seat,
        online: true,
        ready: true,
        displayName: String(p.seat),
        reconnectUntil: null,
      })),
      stateVersion: view.baseVersion,
      frame: {
        game: "fh5",
        epoch: 7,
        view,
        clock: { version: view.baseVersion, deadline: view.deadline, now: context.now },
        seats: view.players.map((p) => ({ name: String(p.seat), offline: false })),
      },
    };
  }
  lock(0);
  const prior = frame(project(1));
  push(prior);
  expect(live.room.value).toEqual(prior);
  lock(1);
  const locked = frame(project(1));
  expect(locked.frame.view.self?.selected).toBeTruthy();
  expect(locked.frame.view.self?.actions).toEqual([]);
  expect(locked.stateVersion).toEqual(prior.stateVersion);
  push(locked);
  const accepted = live.room.value;
  expect(
    accepted?.phase === "playing" &&
      accepted.frame.game === "fh5" &&
      accepted.frame.view.self?.selected,
  ).toBeTruthy();
  push(prior);
  expect(live.room.value).toBe(accepted);
  expect(sent()).toEqual([{ type: "sync" }]);
  live.stop();
});

it("七款握手使用完整双桌型目录，建八人房仅发一次原命令", async () => {
  const { live, sent, reply, listeners } = await sync("seven", offers);
  expect(io.mock.calls[0]?.[0].auth).toMatchObject({ catalog: "seven", publicView: 1 });
  expect(listeners.has("room:watch")).toBe(true);
  expect(live.offers.value).toEqual(offers);
  const choice = live.offers.value.find((o) => o.game === "fh8");
  const create = choice && createFree(live.offers.value, choice);
  if (!create) throw Error("八人桌未开放");
  const opening = live.openFree(create);
  await expect(live.openFree(create)).resolves.toBe("declined");
  expect(sent()).toEqual([{ type: "sync" }, create]);
  reply(1, {
    ok: true,
    room: {
      epoch: 1,
      version: 1,
      mode: "free",
      roomId: "测试房",
      host: 0,
      self: 0,
      game: "fh8",
      phase: "waiting",
      gameId: null,
      readyEpoch: 1,
      timing: "标准",
      locator: null,
      members: [
        { seat: 0, ready: false, online: true, reconnectUntil: null, displayName: "测试席" },
      ],
    },
  });
  await expect(opening).resolves.toBe("opened");
  expect(live.room.value?.game).toBe("fh8");
  live.stop();
});

it("Discord 订阅只能从原面板建房", async () => {
  const { live, sent } = await sync("seven", offers, true);
  expect(live.viaDiscord.value).toBe(true);
  await expect(live.openFree(request)).resolves.toBe("declined");
  expect(sent()).toEqual([{ type: "sync" }]);
  live.stop();
});

it.each(["four", "six"] as const)("%s 入口不接七款目录或八人建房", async (catalog) => {
  const { live, sent } = await sync(catalog, offers);
  expect(live.offline.value).toBe(true);
  expect(live.offers.value).toEqual([]);
  await expect(live.openFree(request)).resolves.toBe("declined");
  expect(sent()).toEqual([{ type: "sync" }]);
  live.stop();
});

it("拒收缺项、重复或非免费桌型", async () => {
  for (const entries of [
    offers.slice(0, 7),
    [...offers.slice(0, 7), ...offers.slice(6, 7)],
    offers.map((o) => (o.game === "fh8" ? { ...o, preset: "未知" } : o)),
  ]) {
    const { live } = await sync("seven", entries);
    expect(live.offline.value).toBe(true);
    expect(live.offers.value).toEqual([]);
    live.stop();
  }
});

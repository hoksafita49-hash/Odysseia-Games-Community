import { EventEmitter } from "node:events";
import type { AuthAdapter, AuthLoss } from "@odysseia/core/server";
import type { FastifyInstance } from "fastify";
import type { Socket } from "socket.io";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clubChannels, type VisibleArea } from "../src/club-channels.js";
import type { Config } from "../src/config.js";
import { friendEntry, type PrivateDirectory } from "../src/friend-entry.js";
import { type FreeFactory, mountRooms } from "../src/realtime.js";
import { hash } from "../src/rooms.js";
import type { Services } from "../src/services.js";
import { entryMemory, gate } from "./entry-memory.js";

const source = {
  guildId: "200000000000000401",
  channelId: "200000000000000402",
  parentId: "200000000000000403",
};
const area = { source, name: "对局区", guild: "内测" };
const actor = "200000000000000404";
const account = "合成账号";
const expected = {
  areas: [{ id: source.channelId, name: area.name, guild: area.guild }],
  selected: source.channelId,
};
const denied = { ok: false, code: "UNAUTHORIZED" };
const start = 1_800_000_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(start);
});
afterEach(() => {
  vi.useRealTimers();
});

// 仅模拟服务端已确认的连接与目录，实际经过选区、在线名册和大厅状态接口。
function fixture() {
  const config = { revision: "v1", allowed: true, phase: "lobby" };
  const visible = vi.fn(
    async (_id: string, _signal: AbortSignal): Promise<VisibleArea[]> => [area],
  );
  const background = new Set<Promise<void>>();
  const store = entryMemory(Date.now, async () => account);
  const entry = friendEntry({
    store,
    guildId: source.guildId,
    origin: "https://local.invalid",
    allowed: (channel, parent) =>
      config.allowed && channel === source.channelId && parent === source.parentId,
    entryRevision: () => config.revision,
  });
  const directory = {
    games: ["x1"],
    features: [],
    capacity: () => 2,
    seat: () =>
      config.phase === "lobby"
        ? null
        : {
            roomId: "合成房",
            game: "x1",
            source,
            roster: [account],
            statuses: ["online"],
            playing: config.phase === "playing",
            finished: config.phase === "finished",
            host: false,
          },
    label: () => "合成玩家",
    incoming: () => [],
    browse: () => [],
    visibleTables: () => [],
    mayWatch: () => false,
    onLobby: () => () => {},
  } as unknown as PrivateDirectory;
  const family = clubChannels(directory, entry, store, { visible }, background);
  const connect = (
    options: {
      sessionId?: string;
      discordId?: string;
      version?: string;
      expiresAt?: number;
      key?: string;
    } = {},
  ) => {
    const socket = new EventEmitter();
    const stop = new AbortController();
    const trust = { active: true, verified: true, key: options.key ?? "摘要一" };
    const verify = vi.fn(async () => trust.verified);
    family.attach({
      player: { id: account, displayName: "合成玩家" },
      sessionId: options.sessionId ?? "会话一",
      discordId: options.discordId ?? actor,
      expiresAt: options.expiresAt ?? start + 3600_000,
      version: options.version ?? "准入一",
      sessionHash: () => trust.key,
      socket: socket as unknown as Socket,
      signal: stop.signal,
      valid: () => trust.active,
      verify,
      watching: () => false,
      arrived: async () => {},
      watch: async () => false,
    });
    function request(event = "web:areas", data: unknown = {}) {
      const responses: unknown[] = [];
      expect(socket.emit(event, data, (reply: unknown) => responses.push(reply))).toBe(true);
      return Promise.all([...background]).then(() => responses);
    }
    return {
      stop: () => stop.abort(),
      trust,
      verify,
      request,
      areas: async () => (await request())[0],
      state: async () =>
        (await request("web:lobby", { areaId: source.channelId, input: { type: "state" } }))[0],
    };
  };
  function pending() {
    const first = gate();
    const wait = gate();
    visible.mockImplementationOnce(async () => {
      first.resolve();
      await wait.promise;
      return [{ ...area, name: "原查询" }];
    });
    return { started: first.promise, release: wait.resolve };
  }
  return { config, visible, family, connect, pending, directory, entry, store };
}

it("同一会话从大厅、等待、在局和结算短断恢复，原始 120 秒截止不后移", async () => {
  const t = fixture();
  for (const phase of ["lobby", "waiting", "playing", "finished"]) {
    t.config.phase = phase;
    const c = t.connect();
    expect(await c.areas()).toEqual(expected);
    expect(await c.state()).toMatchObject({
      ok: true,
      state: { seat: phase === "lobby" ? null : { phase } },
    });
    expect(c.verify.mock.calls.length).toBeGreaterThanOrEqual(2);
    c.stop();
    await vi.advanceTimersByTimeAsync(25_000);
  }
  await vi.advanceTimersByTimeAsync(19_999);
  const last = t.connect();
  expect(await last.areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await last.areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(2);
  t.family.close();
});

it("同一会话换连接并发读取区域和大厅只请求一次，失效的旧连接没有回执", async () => {
  const t = fixture();
  const task = t.pending();
  const old = t.connect();
  const first = old.request();
  await task.started;
  old.stop();
  const current = t.connect();
  const areas = current.areas();
  const state = current.state();
  await vi.advanceTimersByTimeAsync(0);
  task.release();
  expect(await first).toEqual([]);
  expect(await areas).toMatchObject({ areas: [{ name: "原查询" }] });
  expect(await state).toMatchObject({ ok: true });
  expect(t.visible).toHaveBeenCalledTimes(1);
  t.family.close();
});

it("离线时返回的旧结果不能在稍后重连时获得授权", async () => {
  const t = fixture();
  const task = t.pending();
  const c = t.connect();
  const prior = c.request();
  await task.started;
  c.stop();
  task.release();
  expect(await prior).toEqual([]);
  expect(await t.connect().areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(2);
  t.family.close();
});

it("本地复核在途又换连接，只承认当前连接的复核结果", async () => {
  const t = fixture();
  const first = t.connect();
  const checked = gate();
  const old = gate();
  first.verify.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
    checked.resolve();
    await old.promise;
    return false;
  });
  const before = first.request();
  await checked.promise;
  first.stop();
  const current = t.connect();
  const after = current.areas();
  await vi.advanceTimersByTimeAsync(0);
  old.resolve();
  expect(await before).toEqual([]);
  expect(await after).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(1);
  expect(current.verify).toHaveBeenCalled();
  t.family.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("短断期间注销、撤组使已核证明失效，不同会话的撤销不误伤", async () => {
  const t = fixture();
  const first = t.connect();
  await first.areas();
  first.stop();
  t.family.invalidate({ revoked: "旧摘要", sessionId: "别的会话" });
  t.family.invalidate({ role: "200000000000000405" });
  const back = t.connect();
  expect(await back.areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(1);
  back.stop();
  t.family.invalidate({ revoked: "旧摘要", sessionId: "会话一" });
  const fresh = t.connect();
  expect(await fresh.areas()).toEqual(expected);
  fresh.stop();
  t.family.invalidate({ role: actor });
  t.visible.mockResolvedValueOnce([]);
  const last = t.connect();
  expect(await last.areas()).toEqual({ areas: [] });
  expect(await last.state()).toMatchObject({ ok: false, code: "WRONG_AREA" });
  expect(t.visible).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await last.areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(4);
  t.family.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("本地检查暂不可用时不能保留旧证明，新核查前不向上游查询", async () => {
  const t = fixture();
  const c = t.connect();
  await c.areas();
  c.verify.mockRejectedValueOnce(Error("读取失败"));
  expect(await c.state()).toEqual({ ok: false, code: "UNAVAILABLE" });
  expect(t.visible).toHaveBeenCalledTimes(1);
  c.stop();
  t.visible.mockResolvedValueOnce([]);
  expect(await t.connect().areas()).toEqual({ areas: [] });
  expect(t.visible).toHaveBeenCalledTimes(2);
  t.family.close();
});

it("会话、本人、准入版本和服务环境各自隔离，凭据续签保留同会话原期限", async () => {
  const t = fixture();
  const other = fixture();
  const c = t.connect();
  await c.areas();
  t.family.renew("摘要一", "摘要二");
  c.trust.key = "摘要二";
  c.stop();
  t.family.invalidate({ revoked: "摘要一" });
  expect(await t.connect({ key: "摘要二" }).areas()).toEqual(expected);
  expect(t.visible).toHaveBeenCalledTimes(1);
  expect(await other.connect().areas()).toEqual(expected);
  expect(other.visible).toHaveBeenCalledTimes(1);
  for (const opt of [
    { sessionId: "会话二" },
    { sessionId: "会话二", discordId: "200000000000000405" },
    { sessionId: "会话二", discordId: "200000000000000405", version: "准入二" },
  ]) {
    const next = t.connect(opt);
    expect(await next.areas()).toEqual(expected);
    next.stop();
  }
  expect(t.visible).toHaveBeenCalledTimes(4);
  t.family.close();
  other.family.close();
});

it.each(["接管", "登出", "撤组", "撤凭据"])(
  "%s 先于旧查询回执，旧结果不能覆盖新连接的核验",
  async (reason) => {
    const t = fixture();
    const task = t.pending();
    const old = t.connect();
    const before = old.request();
    await task.started;
    old.stop();
    if (reason === "接管") t.family.forget(account);
    else if (reason === "登出") t.family.invalidate({ revoked: "旧凭据", sessionId: "会话一" });
    else if (reason === "撤组") t.family.invalidate({ role: actor });
    else t.family.invalidate({ revoked: "摘要一" });
    expect(t.visible.mock.calls[0]?.[1].aborted).toBe(true);
    const current = t.connect();
    const after = current.areas();
    task.release();
    await before;
    expect(await after).toEqual(expected);
    expect(await current.areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(2);
    t.family.close();
  },
);

it("区域策略换版及父级失权都要重新核对，跨版本的在途结果不可按新版入账", async () => {
  const t = fixture();
  const c = t.connect();
  expect(await c.areas()).toEqual(expected);
  c.stop();
  t.config.revision = "v2";
  const task = t.pending();
  const next = t.connect();
  const areas = next.areas();
  await task.started;
  t.config.revision = "v3";
  task.release();
  expect(await areas).not.toMatchObject({ areas: [{ name: "原查询" }] });
  next.stop();
  const reconnected = t.connect();
  expect(await reconnected.areas()).toEqual(expected);
  t.config.allowed = false;
  expect(await reconnected.areas()).toEqual({ areas: [] });
  expect(await reconnected.state()).toMatchObject({ ok: false });
  expect(t.visible).toHaveBeenCalledTimes(4);
  t.family.close();
});

it("本人已失权、未通过本地会话复核和自然到期都不能借用此前缓存", async () => {
  const t = fixture();
  const c = t.connect();
  await c.areas();
  c.trust.verified = false;
  expect(await c.state()).toEqual(denied);
  c.stop();
  const back = t.connect();
  expect(await back.areas()).toEqual(expected);
  back.trust.active = false;
  expect(await back.state()).toEqual(denied);
  back.stop();
  const last = t.connect({ expiresAt: start + 100 });
  expect(await last.areas()).toEqual(expected);
  await vi.advanceTimersByTimeAsync(100);
  expect(await last.areas()).toEqual(denied);
  expect(t.visible).toHaveBeenCalledTimes(3);
  t.family.close();
});

it("查询中途失权或服务关闭时不得写入证明", async () => {
  const t = fixture();
  const old = t.connect();
  const waiting = t.pending();
  const inFlight = old.areas();
  await waiting.started;
  old.trust.active = false;
  waiting.release();
  expect(await inFlight).toEqual(denied);
  old.stop();
  const next = t.connect();
  const pending = t.pending();
  const after = next.areas();
  await pending.started;
  t.family.close();
  pending.release();
  expect(await after).toEqual(denied);
  expect(t.visible.mock.calls[1]?.[1].aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

// 记录实时服务登记的函数，纯事件驱动，不创建端口或启动外部服务。
const io = vi.hoisted(() => ({
  handshake: undefined as undefined | ((s: Socket, next: (error?: Error) => void) => void),
  connect: undefined as undefined | ((s: Socket) => void),
}));
vi.mock("socket.io", () => ({
  Server: class {
    use(handler: typeof io.handshake) {
      io.handshake = handler;
    }
    on(name: string, handler: typeof io.connect) {
      if (name === "connection") io.connect = handler;
    }
    disconnectSockets() {}
    engine = { close() {} };
  },
}));

it("实时服务按服务器身份换签、接管和撤销，拒绝的握手不清原端证明", async () => {
  const t = fixture();
  t.family.close();
  let key = "a".repeat(43);
  let authVersion = 1;
  let roleIds = ["101", "102"];
  let beforeRead: (() => void) | undefined;
  let loss!: (event: AuthLoss) => void;
  const adapter: AuthAdapter = {
    kind: "fixture",
    qualified: (cookie) => cookie === key,
    onLoss(fn) {
      loss = fn;
      return () => {};
    },
    async session() {
      return {
        ok: true,
        target: "home",
        identity: {
          displayName: "合成玩家",
          avatarUrl: null,
          discordId: actor,
          guildId: source.guildId,
          policyVersion: 1,
          roleIds,
        },
      };
    },
  };
  const services = {
    catalog: "six",
    rooms: {},
    auth: {
      async read(digest: string) {
        const updating = beforeRead;
        beforeRead = undefined;
        updating?.();
        if (digest !== hash(key)) return null;
        return {
          accountId: account,
          discordId: actor,
          sessionId: "会话一",
          authVersion,
          idleUntil: start + 3600_000,
          expiresAt: start + 3600_000,
        };
      },
    },
    entryStore: t.store,
    discord: { entry: t.entry, web: { visible: t.visible }, listen: async () => async () => {} },
  } as unknown as Services;
  const runtime = {
    async start() {},
    async pause() {},
    async pulse() {},
    async presence() {},
    view: () => null,
    publishableView: () => null,
    directory: () => t.directory,
  } as unknown as ReturnType<FreeFactory>;
  const hooks = new Map<string, () => Promise<void>>();
  const app = {
    addHook: (name: string, hook: () => Promise<void>) => hooks.set(name, hook),
    parseCookie: () => ({ od_session: key }),
  } as unknown as FastifyInstance;
  const config = { mode: "test", host: "127.0.0.1", oauth: { mode: "isolated" } } as Config;
  const realtime = mountRooms(app, config, services, adapter, undefined, () => runtime);
  realtime.initialize(() => true);
  await hooks.get("onReady")?.();
  async function connect(takeover = false) {
    const socket = Object.assign(new EventEmitter(), {
      connected: true,
      request: { headers: {} },
      handshake: { auth: { catalog: "six", takeover } },
      disconnect() {
        this.connected = false;
        socket.emit("disconnect", "server namespace disconnect");
      },
    });
    const peer = socket as unknown as Socket;
    await new Promise<void>((resolve, reject) => {
      if (!io.handshake) return reject(Error("缺握手"));
      io.handshake(peer, (error) => (error ? reject(error) : resolve()));
    });
    io.connect?.(peer);
    await vi.advanceTimersByTimeAsync(0);
    return {
      disconnect: () => socket.emit("disconnect", "transport close"),
      async areas() {
        const received: unknown[] = [];
        expect(socket.emit("web:areas", {}, (value: unknown) => received.push(value))).toBe(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(received).toHaveLength(1);
        return received[0];
      },
    };
  }
  try {
    const a = await connect();
    expect(await a.areas()).toEqual(expected);
    await expect(connect()).rejects.toThrow("原席");
    const previous = key;
    beforeRead = () => {
      key = "b".repeat(43);
      realtime.renew(previous, key, start + 3600_000);
    };
    expect(await a.areas()).toEqual(expected);
    expect(key).not.toBe(previous);
    a.disconnect();
    loss({ revoked: hash(previous) });
    roleIds.reverse();
    expect(await (await connect()).areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(1);
    const b = await connect(true);
    expect(await b.areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(2);
    b.disconnect();
    loss({ role: actor });
    const c = await connect();
    expect(await c.areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(3);
    c.disconnect();
    roleIds = ["101"];
    const d = await connect();
    expect(await d.areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(4);
    authVersion++;
    expect(await d.areas()).toEqual(denied);
    d.disconnect();
    const e = await connect();
    expect(await e.areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(5);
    e.disconnect();
    loss({ revoked: hash(key), sessionId: "会话一" });
    expect(await (await connect()).areas()).toEqual(expected);
    expect(t.visible).toHaveBeenCalledTimes(6);
  } finally {
    await hooks.get("preClose")?.();
  }
});

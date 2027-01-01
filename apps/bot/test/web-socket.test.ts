import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts } from "../src/live-types.js";
import { attachWeb } from "../src/web-socket.js";

const io = vi.hoisted(() => ({
  uid: 1001,
  mode: 0o700,
  link: false,
  socket: 0o600,
  handler: undefined as undefined | ((req: IncomingMessage, res: ServerResponse) => void),
  listen: vi.fn(),
  close: vi.fn(),
  chmod: vi.fn(),
}));
vi.mock("node:process", () => ({
  default: { platform: "linux", getuid: () => 1001, geteuid: () => 1001 },
}));
vi.mock("node:fs/promises", () => ({
  lstat: async (path: string) => ({
    uid: io.uid,
    mode: path.endsWith(".sock") ? io.socket : io.mode,
    isDirectory: () => true,
    isSocket: () => true,
  }),
  realpath: async (path: string) => (io.link ? "other" : path),
  chmod: async (...args: unknown[]) => io.chmod(...args),
  readdir: async () => [],
}));
vi.mock("node:http", () => ({
  createServer: (_options: unknown, handler: typeof io.handler) => {
    io.handler = handler;
    return Object.assign(new EventEmitter(), {
      listen: (options: unknown, ready: () => void) => {
        io.listen(options);
        ready();
      },
      close: (done: () => void) => {
        io.close();
        done();
      },
      closeAllConnections: () => {},
    });
  },
}));
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(io, { uid: 1001, mode: 0o700, link: false, socket: 0o600, handler: undefined });
});
function setup() {
  const origin = "https://game.example.invalid";
  const failed = vi.fn(),
    rest = vi.fn(async () => {
      throw Error("禁止网络");
    });
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(["x1"], origin),
    origin,
    applicationId: "10",
    guildId: "20",
    panelDirectory: resolve("memory"),
    allowsGuild: (id) => id === "20",
    entryRevision: () => "normal",
    recruitAllowed: () => true,
    authorize: () => true,
    game: {
      request: vi.fn(async () => {
        throw Error("禁止房间操作");
      }),
    },
  };
  const rules = { guildId: "20", allowedIds: [], excludedIds: [] };
  const read = vi.fn(async () => rules);
  const policy = {
    origin,
    guildId: "20",
    applicationId: "10",
    panelDirectory: ports.panelDirectory,
    areas: { read },
  };
  const tasks: Promise<unknown>[] = [];
  const stop = new AbortController();
  let ready = true;
  function start() {
    attachWeb(ports, policy, () => ready, failed);
    liveInteractions(ports, rest, new Map(), stop.signal, (task) => tasks.push(task));
  }
  async function close() {
    stop.abort();
    await Promise.all(tasks);
  }
  return {
    ports,
    policy,
    failed,
    read,
    rest,
    rules,
    start,
    close,
    offline: () => {
      ready = false;
    },
  };
}
it("未获服务器授权时禁止监听和业务调用", async () => {
  const f = setup();
  f.ports.allowsGuild = () => false;
  expect(() => f.start()).toThrow();
  expect(io.listen).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled();
  expect(f.rest).not.toHaveBeenCalled();
  await f.close();
});
const valid = { guildId: "20", actorId: "51" };
async function call(url = "/areas", body: unknown = valid, override: object = {}) {
  const handler = io.handler;
  if (!handler) throw Error("未绑定测试处理器");
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    socket: {},
    complete: true,
    ...override,
  });
  let status = 0;
  return new Promise<{ status: number; data: unknown }>((finish) => {
    const res = Object.assign(new EventEmitter(), {
      writeHead(code: number, headers: Record<string, string>) {
        status = code;
        expect(headers["Cache-Control"]).toBe("no-store");
        return this;
      },
      end(text: string) {
        finish({ status, data: JSON.parse(text) });
      },
    });
    handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  });
}
it.each([{ mode: 0o755 }, { uid: 1002 }, { link: true }])(
  "目录过宽、异主或软链接禁止绑定 %o",
  async (patch) => {
    Object.assign(io, patch);
    const f = setup();
    f.start();
    await f.close();
    expect(io.listen).not.toHaveBeenCalled();
    expect(f.failed).toHaveBeenCalledTimes(1);
  },
);
it("套接字权限未确认即关闭，来源不符与重复装配均拒绝", async () => {
  const f = setup();
  expect(() =>
    attachWeb(
      f.ports,
      { ...f.policy, origin: "https://other.example.invalid" },
      () => true,
      f.failed,
    ),
  ).toThrow();
  expect(() => attachWeb(f.ports, { ...f.policy, guildId: "21" }, () => true, f.failed)).toThrow();
  io.socket = 0o660;
  f.start();
  expect(f.start).toThrow();
  await vi.waitFor(() => expect(f.failed).toHaveBeenCalledOnce());
  expect(io.close).toHaveBeenCalledOnce();
  await f.close();
});
it("现役路由只在私有路径绑定一次，拒绝浏览器头、非本机、非固定路径和超长请求", async () => {
  const f = setup();
  f.start();
  try {
    await vi.waitFor(() => expect(io.chmod).toHaveBeenCalledOnce());
    const path = "/run/user/1001/odysseia-bot/production.sock";
    expect(io.listen.mock.calls).toEqual([[{ path }]]);
    expect(io.chmod).toHaveBeenCalledWith(path, 0o600);
    expect(await call()).toEqual({ status: 200, data: { ok: true, areas: [] } });
    for (const url of ["/entry", "/areas?x=1", "/channels/30", "/invite/"])
      expect((await call(url)).status).toBe(404);
    for (const extra of [
      { method: "GET" },
      { socket: { remoteAddress: "127.0.0.1" } },
      { headers: { "content-type": "application/json", cookie: "synthetic" } },
      { headers: { "content-type": "application/json", "x-user-id": "51" } },
    ])
      expect((await call("/areas", valid, extra)).status).toBe(404);
    expect((await call("/areas", "x".repeat(4100))).status).toBe(413);
    expect((await call("/areas", { ...valid, guildId: "21" })).data).toEqual({ ok: false });
    expect((await call("/areas", { ...valid, actor: { id: "53" } })).data).toEqual({ ok: false });
    f.offline();
    expect((await call()).status).toBe(503);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.rest).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
  expect(io.close).toHaveBeenCalledOnce();
  expect(f.failed).not.toHaveBeenCalled();
});
it("停机拒绝进入中的请求，原授权读取收尽才确认关闭", async () => {
  const f = setup();
  let finish: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  f.read.mockImplementationOnce(async () => {
    await gate;
    return f.rules;
  });
  f.start();
  try {
    await vi.waitFor(() => expect(io.chmod).toHaveBeenCalledOnce());
    const response = call();
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledOnce());
    let closed = false;
    const pending = f.close().then(() => {
      closed = true;
    });
    await vi.waitFor(() => expect(io.close).toHaveBeenCalledOnce());
    expect(closed).toBe(false);
    finish();
    expect((await response).status).toBe(503);
    await pending;
    expect(closed).toBe(true);
  } finally {
    finish();
    await f.close();
  }
});

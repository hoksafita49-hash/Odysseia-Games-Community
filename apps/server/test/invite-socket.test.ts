import { EventEmitter } from "node:events";
import cookie from "@fastify/cookie";
import { webPaths } from "@odysseia/core";
import { roomEvents } from "@odysseia/core/room";
import type { AuthAdapter } from "@odysseia/core/server";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { readConfig } from "../src/config.js";
import { mountRooms } from "../src/realtime.js";
import { hash } from "../src/rooms.js";
import type { Services } from "../src/services.js";
import { registerWeb } from "../src/web.js";

// 只替换传输。即使乙已有座位，查座绑定不符也不能上线或收到首帧。
type Peer = EventEmitter & { connected: boolean; request: object; handshake: object };
let authorize: (peer: Peer, next: (error?: Error) => void) => void;
let accept: (peer: Peer) => void;
vi.mock("socket.io", () => ({
  Server: class {
    readonly engine = { close() {} };
    use(fn: typeof authorize) {
      authorize = fn;
    }
    on(event: string, fn: typeof accept) {
      if (event === "connection") accept = fn;
    }
    disconnectSockets() {}
  },
}));

it.each([
  "切至有席乙",
  "乙请求接管",
  "乙仅原席资格",
  "同户换签",
  "甲仅原席资格",
  "换预会话",
  "错误绑定",
  "普通大厅",
] as const)("邀请读取甲后握手%s", async (mode) => {
  const app = Fastify();
  app.register(cookie);
  const config = readConfig({
    NODE_ENV: "test",
    LOCAL_PG_PASSWORD: "a".repeat(48),
    LOCAL_REDIS_PASSWORD: "b".repeat(48),
  });
  const first = "a".repeat(43),
    second = "b".repeat(43);
  const same =
    mode === "同户换签" || mode === "错误绑定" || mode === "甲仅原席资格" || mode === "换预会话";
  const ordinary = mode === "普通大厅";
  const accepted = mode === "同户换签" || mode === "甲仅原席资格" || ordinary;
  const ended = vi.fn();
  const disconnect = vi.fn<(close: boolean) => void>();
  const owner = (value: string | undefined) => (value === first || same ? "1001" : "1002");
  const verified = (value: string | undefined) => ({
    ok: true as const,
    target: "home" as const,
    identity: {
      discordId: owner(value),
      displayName: "同名",
      avatarUrl: null,
      guildId: null,
      roleIds: [],
      policyVersion: 1,
    },
  });
  const adapter: AuthAdapter = {
    kind: "fixture",
    session: vi.fn(async ({ cookie }: { cookie: string | undefined }) =>
      cookie === second && (mode === "乙仅原席资格" || mode === "甲仅原席资格")
        ? { ok: false as const, code: "ROLE_REQUIRED" as const }
        : verified(cookie),
    ),
    async originalSeat({ cookie }) {
      return { decision: verified(cookie) };
    },
  };
  const unused = async (): Promise<never> => {
    throw Error("未预期的写入");
  };
  const services: Services = {
    async check() {},
    async close() {},
    rooms: {
      async load() {
        return [];
      },
      save: unused,
      receipt: unused,
    },
    auth: {
      insertTransaction: unused,
      consumeTransaction: unused,
      account: unused,
      issue: unused,
      rotate: unused,
      revoke: unused,
      async read(key) {
        const value = [first, second].find((v) => hash(v) === key);
        if (!value) return null;
        return {
          accountId: `account-${owner(value)}`,
          discordId: owner(value),
          sessionId: key,
          sessionHash: key,
          authVersion: 1,
          payloadBox: "fixture",
          idleUntil: Date.now() + 30000,
          expiresAt: Date.now() + 60000,
        };
      },
    },
  };
  const presence = vi.fn(async () => {});
  const view = (id: string) =>
    id === "account-1002" || mode === "甲仅原席资格"
      ? { roomId: "table", readyEpoch: 2, phase: "playing" as const, gameId: "occupied", self: 1 }
      : null;
  const gate = mountRooms(app, config, services, adapter, undefined, () => ({
    async start() {},
    async pause() {},
    async pulse() {},
    onChange() {},
    presence,
    joinDigest: unused,
    command: unused,
    view,
    publishableView: view,
  }));
  gate.initialize(registerWeb(app, config, services, adapter, gate.join, gate.renew));
  try {
    const session = await app.inject({
      url: webPaths.session,
      headers: { cookie: `od_session=${first}`, "x-invitation-ref": "seat" },
    });
    const pre = session.cookies.find((c) => c.name === "od_pre")?.value;
    const boot = await app.inject({
      method: "POST",
      url: webPaths.bootstrap,
      headers: { origin: config.origin, cookie: mode === "换预会话" ? "" : `od_pre=${pre}` },
    });
    const signed = boot.cookies.find((c) => c.name === "od_pre")?.value;
    const invitationIntent = mode === "错误绑定" ? "z".repeat(43) : session.json().invitationIntent;
    expect(invitationIntent).toMatch(/^[\w-]{43}$/);
    const peer = Object.assign(new EventEmitter(), {
      connected: true,
      disconnect,
      request: { headers: { cookie: `od_pre=${signed}; od_session=${second}` } },
      handshake: {
        auth: {
          csrfToken: boot.json().csrfToken,
          takeover: mode === "乙请求接管",
          ...(ordinary ? {} : { invitationIntent }),
        },
      },
    });
    const frames: unknown[] = [];
    disconnect.mockImplementation(() => {
      peer.connected = false;
      peer.emit("disconnect", "server namespace disconnect");
    });
    peer.on("room:ended", ended);
    peer.on(roomEvents.state, (value) => frames.push(value));
    const result = await new Promise<string>((resolve) =>
      authorize(peer, (error) => resolve(error?.message ?? "通过")),
    );
    if (result === "通过") accept(peer);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(adapter.session).toHaveBeenCalledTimes(2);
    if (accepted) {
      expect(result).toBe("通过");
      const account = `account-${owner(second)}`;
      // 测试会话以读取键作为 sessionId。房间只接收这个标识的摘要。
      expect(presence).toHaveBeenCalledExactlyOnceWith(account, true, hash(hash(second)));
      expect(frames).toEqual([view(account)]);
    } else {
      expect([result, presence.mock.calls.length, frames]).toEqual(["未授权", 0, []]);
    }
    expect(disconnect).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
  if (accepted) {
    expect(ended).toHaveBeenCalledExactlyOnceWith("unavailable");
    expect(disconnect).toHaveBeenCalledExactlyOnceWith(true);
  } else {
    expect(ended).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
  }
});

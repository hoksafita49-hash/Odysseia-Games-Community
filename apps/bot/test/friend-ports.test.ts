import { EventEmitter } from "node:events";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { friendPorts, sevenFriendPorts } from "../src/friend.js";

const mock = vi.hoisted(() => ({
  files: new Map<string, string>(),
  requests: [] as { socket: string; body: unknown }[],
}));
vi.mock("../src/config/authorization.js", () => ({
  botApplicationId: "10",
  authorization: {
    developerId: "50",
    guildId: "21",
    playerRoleIds: ["61"],
    managerRoleIds: ["62"],
  },
}));
vi.mock("node:os", () => ({ homedir: () => resolve("memory") }));
vi.mock("node:fs", () => ({
  readFileSync(path: string) {
    const result = mock.files.get(path);
    if (result === undefined) throw Object.assign(Error(), { code: "ENOENT" });
    return result;
  },
}));
vi.mock("node:process", () => ({
  default: { platform: "linux", getuid: () => 1001 },
}));
vi.mock("node:http", () => ({
  request({ socketPath }: { socketPath: string }, respond: (res: EventEmitter) => void) {
    return Object.assign(new EventEmitter(), {
      end(input: string) {
        mock.requests.push({ socket: socketPath, body: JSON.parse(input) });
        const res = Object.assign(new EventEmitter(), {
          complete: true,
          statusCode: 200,
          setEncoding: () => {},
        });
        respond(res);
        res.emit("data", JSON.stringify({ status: "ok", online: 0, playing: 0, waiting: 0 }));
        res.emit("end");
      },
    });
  },
}));

it("正式服固定来源、六款游戏和业务端点，错误服号在发出请求前拒绝", async () => {
  const ports = friendPorts();
  expect(ports.applicationId).toBe("10");
  expect(ports.guildId).toBe("21");
  expect(ports.origin).toBe("https://games.example.invalid");
  expect(ports.panelDirectory).toBe(
    resolve("memory", "odysseia", "production", "state", "discord"),
  );
  expect([...ports.enabledGames].sort()).toEqual(["d1", "fog", "fuse", "m1", "m2", "x1"]);
  const signal = new AbortController().signal;
  const player = { actorId: "51", channelId: "30", interactionId: "90", op: "mine" } as const;
  expect(ports.allowsGuild("20")).toBe(false);
  await expect(async () =>
    ports.game.request({ ...player, guildId: "20" }, signal),
  ).rejects.toThrow();
  const current = { ...player, guildId: "21" };
  await ports.game.request(current, signal);
  await ports.cards?.request(
    { ...current, op: "decline", inviteRef: "a".repeat(22), messageId: "70" },
    signal,
  );
  const socket = "/run/user/1001/odysseia-production/discord.sock";
  expect(mock.requests).toMatchObject([
    { socket, body: { guildId: "21", op: "mine" } },
    { socket, body: { guildId: "21", op: "decline" } },
  ]);
});

it("正式服区域默认拒绝，仅接受本服同应用的绑定和有效开放标记", () => {
  const ports = friendPorts();
  const path = join(ports.panelDirectory, "10-21.areas.json");
  expect(ports.recruitAllowed?.("30")).toBe(false);
  const area = { applicationId: "10", guildId: "21", allowedIds: ["30"], excludedIds: [] };
  mock.files.set(path, JSON.stringify({ ...area, guildId: "20" }));
  expect(ports.recruitAllowed?.("30")).toBe(false);
  mock.files.set(path, JSON.stringify(area));
  expect(ports.recruitAllowed?.("30")).toBe(true);
  const mode = join(ports.panelDirectory, "entry-mode");
  mock.files.set(mode, "closed");
  expect(ports.entryRevision?.()).toBeNull();
  mock.files.set(mode, "open:new");
  expect(ports.entryRevision?.()).toBe("open:new");
});

it("七款独立入口仅追加五人和八人模式，沿用同一服务器及区域授权，不改变六款目录", () => {
  const ports = sevenFriendPorts();
  const six = friendPorts();
  expect([...ports.enabledGames].sort()).toEqual([
    "d1",
    "fh5",
    "fh8",
    "fog",
    "fuse",
    "m1",
    "m2",
    "x1",
  ]);
  expect([...six.enabledGames]).toHaveLength(6);
  expect(ports.panelDirectory).toBe(six.panelDirectory);
  expect(ports.guildId).toBe(six.guildId);
  expect(ports.applicationId).toBe(six.applicationId);
  expect(ports.origin).toBe(six.origin);
  expect(ports.allowsGuild("20")).toBe(false);
  expect(ports.recruitAllowed?.("99")).toBe(false);
});

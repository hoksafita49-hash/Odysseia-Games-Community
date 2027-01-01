import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { listenDiscord } from "../src/discord-socket.js";
import type { PrivateDirectory } from "../src/friend-entry.js";
import { gate } from "./entry-memory.js";

it("Bot 已断开时先排空未完成的本机请求，再通知关库", async () => {
  const name = "odysseia-" + randomUUID();
  const socketPath = process.platform === "win32" ? "\\\\.\\pipe\\" + name : join(tmpdir(), name);
  const start = gate();
  const finish = gate();
  const trace: string[] = [];
  const unused = (): never => {
    throw Error("本机请求收尾用例不应操作房间");
  };
  const directory = {
    games: [],
    features: [],
    onLobby: unused,
    social: unused,
    visibleTables: unused,
    incoming: unused,
    label: unused,
    capacity: unused,
    browse: unused,
    mayWatch: unused,
    spectating: unused,
    observe: unused,
    hostAccount: unused,
    releaseOffer: unused,
    enter: unused,
    reserve: unused,
    claim: unused,
    manage: unused,
    leave: unused,
    summary: () => ({ online: 0, waiting: 0, playing: 0 }),
    seat: () => null,
  } satisfies PrivateDirectory;
  const entry = {
    async request() {
      start.resolve();
      await finish.promise;
      trace.push("写入完成");
      return { ...directory.summary(), status: "ok" as const };
    },
  };
  const close = await listenDiscord(socketPath, entry, directory);
  const left = gate();
  const client = request({
    socketPath,
    path: "/entry",
    method: "POST",
    agent: false,
    headers: { "Content-Type": "application/json" },
  });
  client.once("error", () => {});
  client.once("close", () => left.resolve());
  client.end("{}");
  await start.promise;
  client.destroy();
  await left.promise;
  const stopping = close().then(() => {
    trace.push("允许关库");
  });
  await setImmediate();
  await setImmediate();
  finish.resolve();
  await stopping;
  expect(trace).toEqual(["写入完成", "允许关库"]);
});

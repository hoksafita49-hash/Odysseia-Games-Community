import { mkdtemp, readdir, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { type Rest, record } from "../src/discord-rest.js";
import { invitationCleanup } from "../src/invitation-cleanup.js";
import type { BotPorts, GameRequest } from "../src/live-types.js";
import { batchCard, cardAction } from "../src/target-card.js";

const teamId = "11111111-2222-4333-8444-000000000000";
const source = { guildId: "20", channelId: "30", parentId: "29", actorId: "51" };
const origin = "https://play.example.invalid";
const first = "a".repeat(22),
  second = "b".repeat(22);
async function fixture() {
  vi.useFakeTimers({ now: 1_900_000_000_000 });
  const directory = await mkdtemp(join(tmpdir(), "odysseia-invite-"));
  const writes: string[] = [];
  const queries: GameRequest[] = [];
  const pending = new Set([first, second]);
  const until = Date.now() / 1000 + 300;
  const tracked: Promise<unknown>[] = [];
  let actor = "10",
    blocked = false,
    failOnce = false;
  let data: Record<string, unknown> = {};
  function message() {
    return { ...data, id: "40", author: { id: actor }, channel_id: "30", guild_id: "20" };
  }
  const rest: Rest = async (method, path, body) => {
    writes.push(`${method} ${path}`);
    if (method === "DELETE") {
      if (failOnce) {
        failOnce = false;
        throw Error("暂时无法删除");
      }
      return;
    }
    if (method !== "GET") {
      if (!record(body)) throw Error();
      data = body;
    }
    return message();
  };
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(["m1"], origin),
    origin,
    applicationId: "10",
    guildId: "20",
    allowsGuild: (id) => id === "20",
    authorize: () => false,
    panelDirectory: directory,
    recruitAllowed: (id, parent) => id === "30" && parent === "29",
    game: {
      async request(req) {
        queries.push(req);
        const stats = { online: 0, waiting: 1, playing: 0 };
        if (blocked) return { ...stats, status: "busy" };
        if (!req.inviteId || !pending.has(req.inviteId) || Date.now() >= until * 1000)
          return { ...stats, status: "expired" };
        return {
          ...stats,
          status: "ok",
          teamId,
          expiresAt: until,
          game: "m1",
          members: 3 - pending.size,
          capacity: 4,
          mode: "mixed",
          publicSlots: 1,
        };
      },
    },
  };
  const card = batchCard(
    [first, second].map((inviteRef, index) => ({
      targetId: String(52 + index),
      inviteRef,
      summary: "大众麻将 · 免费混合房 · 1/4 人",
      expiresAt: until,
    })),
    "51",
    "123",
  );
  let stop = new AbortController();
  const start = () => invitationCleanup(ports, rest, stop.signal, (job) => tracked.push(job));
  let service = start();
  async function flush() {
    while (tracked.length) await Promise.all(tracked.splice(0));
  }
  return {
    writes,
    queries,
    pending,
    closeArea: () => {
      ports.recruitAllowed = () => false;
    },
    message,
    directory,
    async send() {
      await service.publish(source, "30", teamId, card);
      await flush();
    },
    async change() {
      service.notify(teamId);
      await flush();
    },
    async restart(id = "10") {
      stop.abort();
      await flush();
      actor = id;
      stop = new AbortController();
      service = start();
      await flush();
    },
    async wait(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    },
    busy(value: boolean) {
      blocked = value;
    },
    retry() {
      failOnce = true;
    },
    async close() {
      stop.abort();
      await flush();
      for (const name of await readdir(directory)) await unlink(join(directory, name));
      await rmdir(directory);
      vi.useRealTimers();
    },
  };
}

it("区域关闭后，混合招募已发邀请仍按房间回执更新，拒绝新发", async () => {
  const f = await fixture();
  try {
    await f.send();
    f.closeArea();
    f.pending.delete(first);
    await f.change();
    expect(f.writes).toEqual(["POST /channels/30/messages", "PATCH /channels/30/messages/40"]);
    expect(f.message()).toMatchObject({ content: "<@53>" });
    await f.restart();
    expect(f.writes.some((row) => row.startsWith("DELETE"))).toBe(false);
    f.pending.clear();
    await f.change();
    expect(f.writes.at(-1)).toBe("DELETE /channels/30/messages/40");
    await expect(f.send()).rejects.toThrow();
    expect(f.writes.filter((row) => row.startsWith("POST"))).toHaveLength(1);
  } finally {
    await f.close();
  }
});
it("多人邀请按有效原引用收缩，仅剩一人仍能接受。无人待回应时删除原卡，不新发或改个人入口", async () => {
  const f = await fixture();
  try {
    await f.send();
    const names = await readdir(f.directory);
    expect(names).toHaveLength(1);
    if (!names[0]) throw Error();
    expect(names[0]).not.toMatch(/52|53|aaaaaaaa|bbbbbbbb/);
    expect(await readFile(join(f.directory, names[0]), "utf8")).toBe("40\n");
    f.pending.delete(first);
    await f.change();
    expect(f.writes).toEqual(["POST /channels/30/messages", "PATCH /channels/30/messages/40"]);
    const message = f.message();
    expect(message).toMatchObject({ content: "<@53>", allowed_mentions: { parse: [] } });
    expect(JSON.stringify(message)).not.toMatch(/<@52>|aaaaaaaa|locator|webhooks/);
    expect(JSON.stringify(message)).toContain("2/4");
    const accept = { component_type: 2 as const, custom_id: `og:target:1:join:${second}` };
    expect(cardAction(accept, message, "10", "30", "53")).toMatchObject({
      op: "join",
      inviteRef: second,
    });
    expect(cardAction(accept, message, "10", "30", "52")).toBeNull();
    await f.change();
    expect(f.writes).toHaveLength(2);
    f.pending.clear();
    await f.restart();
    expect(f.writes.slice(-2)).toEqual([
      "GET /channels/30/messages/40",
      "DELETE /channels/30/messages/40",
    ]);
    expect(await readdir(f.directory)).toEqual([]);
    expect(
      f.queries.every(
        (r) =>
          r.op === "inviteState" &&
          r.actorId === "10" &&
          r.guildId === "20" &&
          r.channelId === "30" &&
          r.parentId === "29" &&
          r.teamId === teamId,
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});
it("短时无法核实时保留邀请，过期后自动清理，Discord 删除暂时失败不刷屏", async () => {
  const f = await fixture();
  try {
    await f.send();
    f.busy(true);
    await f.change();
    expect(f.writes).toEqual(["POST /channels/30/messages"]);
    f.busy(false);
    f.retry();
    await f.wait(301_000);
    await f.wait(31_000);
    expect(f.writes.filter((p) => p.startsWith("DELETE"))).toHaveLength(2);
    expect(f.writes.filter((p) => p.startsWith("POST"))).toHaveLength(1);
    expect(await readdir(f.directory)).toEqual([]);
  } finally {
    await f.close();
  }
});
it("重启只清理本应用本位置的有效邀请绑定，不改其他消息", async () => {
  const f = await fixture();
  try {
    await f.send();
    f.pending.clear();
    await f.restart("99");
    expect(f.writes).toEqual(["POST /channels/30/messages", "GET /channels/30/messages/40"]);
  } finally {
    await f.close();
  }
});

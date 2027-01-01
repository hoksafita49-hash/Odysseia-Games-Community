import { mkdtemp, readdir, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { type Rest, record } from "../src/discord-rest.js";
import type { BotPorts, GameRequest } from "../src/live-types.js";
import { recruitment } from "../src/recruitment.js";

const teamId = "11111111-2222-4333-8444-000000000000";
const entry = { channelId: "30", parentId: "29" };
const origin = "https://play.example.invalid";

// 不用外部进程。真读写临时消息绑定，Discord 和房间回执使用确定的合成响应。
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "odysseia-recruit-"));
  const binding = join(directory, `10-20-30-29-${teamId}.recruit`);
  const calls: string[] = [];
  const requests: GameRequest[] = [];
  const tasks: Promise<unknown>[] = [];
  let gameOpen = true;
  let actor = "10",
    allowed = true;
  let stop = new AbortController();
  let published: Record<string, unknown> = {};
  const message = () => ({
    ...published,
    id: "40",
    author: { id: actor },
    channel_id: "30",
    guild_id: "20",
  });
  let state: FriendResult = {
    status: "ok",
    online: 3,
    waiting: 1,
    playing: 0,
    teamId,
    hostId: "51",
    members: 2,
    capacity: 4,
    game: "fog",
    features: ["public", "mixed", "recruit", "browse"],
    publicSlots: 1,
    recruitUntil: Math.floor(Date.now() / 1000) + 600,
    recruitVersion: 4,
    // 即使传输层误附了私密字段，公开卡也只能根据允许的摘要重建。
    link: `${origin}/invite#locator=private`,
    team: {
      id: teamId,
      hostId: "51",
      memberIds: ["51", "52"],
      revision: 1,
      pending: [{ id: "53", expiresAt: Date.now() }],
    },
  };
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(["fog"], origin),
    origin,
    panelDirectory: directory,
    applicationId: "10",
    guildId: "20",
    allowsGuild: (id) => id === "20",
    authorize: () => false,
    recruitAllowed: (channel, parent, game) =>
      allowed && channel === "30" && parent === "29" && (game !== "fog" || gameOpen),
    game: {
      async request(req) {
        requests.push(req);
        return state;
      },
    },
  };
  const rest: Rest = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (method === "DELETE") return;
    if (method !== "GET") {
      if (!record(body)) throw Error("缺少消息");
      published = body;
    }
    return message();
  };
  const start = () => recruitment(ports, rest, stop.signal, (task) => tasks.push(task));
  let route = start();
  async function drain() {
    while (tasks.length) await Promise.all(tasks.splice(0));
  }
  return {
    message,
    calls,
    requests,
    directory,
    binding,
    update: (nonce?: string, parentId = "29") =>
      route.update(teamId, { ...entry, parentId }, nonce),
    fromWeb: (nonce?: string) =>
      route.update(
        teamId,
        entry,
        nonce,
        async (current) =>
          record(current) &&
          (nonce
            ? current.status === "ok" && current.hostId === "51"
            : current.status === "no_room"),
      ),
    click: (channel = "30", version = 4) =>
      route.decode(
        {
          custom_id: `og:r:join:${teamId}:fog:${version}`,
          component_type: 2,
        },
        message(),
        channel,
      ),
    set: (delta: Partial<FriendResult>) => {
      state = { ...state, ...delta };
    },
    revoke: () => {
      allowed = false;
    },
    closeGame: () => {
      gameOpen = false;
    },
    async restart(author = "10") {
      stop.abort();
      await drain();
      actor = author;
      stop = new AbortController();
      route = start();
      await drain();
    },
    async advance(ms: number) {
      await vi.advanceTimersByTimeAsync(ms);
      await drain();
    },
    async close() {
      stop.abort();
      await drain();
      if ((await readdir(directory)).length) await unlink(binding);
      await rmdir(directory);
      vi.useRealTimers();
    },
  };
}

it("网页招募与 Bot 共用一条队列，房主不符不首发，撤回不重建或误删更新后的招募", async () => {
  const f = await fixture();
  try {
    f.set({ hostId: "52" });
    await expect(f.fromWeb("110")).rejects.toThrow();
    expect(f.calls).toEqual([]);
    f.set({ hostId: "51" });
    expect(await f.fromWeb("111")).toBe(true);
    expect(await f.update("112")).toBe(true);
    await expect(f.fromWeb()).rejects.toThrow();
    expect(f.calls).toEqual(["POST /channels/30/messages"]);
    f.set({ status: "no_room" });
    expect(await f.fromWeb()).toBe(true);
    expect(await f.fromWeb()).toBe(true);
    expect(f.calls).toEqual(["POST /channels/30/messages", "DELETE /channels/30/messages/40"]);
  } finally {
    await f.close();
  }
});

it("只在原帖显式招募一张，名单和个人链接不外发，更新只改原消息。重启、满员、开局和清理", async () => {
  vi.useFakeTimers({ now: 1_900_000_000_000 });
  const f = await fixture();
  try {
    expect(await f.update()).toBe(false);
    expect(await f.update("101", "99")).toBe(false);
    expect(f.calls).toEqual([]);
    const result = await Promise.all([f.update("102"), f.update("103")]);
    expect(result).toEqual([true, true]);
    expect(f.calls).toEqual(["POST /channels/30/messages"]);
    expect(await readFile(f.binding, "utf8")).toBe("40\n");
    expect(
      f.requests.every(
        (r) =>
          r.op === "recruitState" &&
          r.actorId === "10" &&
          r.guildId === "20" &&
          r.parentId === "29" &&
          r.channelId === "30",
      ),
    ).toBe(true);
    expect(JSON.stringify(f.message())).toContain("<@51>");
    expect(JSON.stringify(f.message())).not.toMatch(
      /<@52>|<@53>|locator|pending|memberIds|thumbnail|attachments/,
    );
    expect(JSON.stringify(f.message())).toContain(`og:r:join:${teamId}:fog:4`);
    expect(await f.click()).toEqual({ op: "publicJoin", teamId, game: "fog", recruitVersion: 4 });
    expect(await f.click("30", 3)).toBeUndefined();
    expect(await f.click("32")).toBeUndefined();
    f.set({ status: "busy" });
    await f.advance(8000);
    expect(f.calls).toHaveLength(1);
    f.set({ status: "ok", members: 4, publicSlots: 0 });
    await f.restart();
    expect(f.calls.slice(-2)).toEqual([
      "GET /channels/30/messages/40",
      "PATCH /channels/30/messages/40",
    ]);
    expect(JSON.stringify(f.message())).toContain("暂无空位");
    expect(JSON.stringify(f.message())).not.toContain("加入游戏");
    expect(await f.click()).toBeUndefined();
    f.set({ started: true, recruitUntil: Math.floor(Date.now() / 1000) + 30 });
    await f.update();
    expect(JSON.stringify(f.message())).toContain("已开局");
    expect(f.calls.filter((s) => s.startsWith("POST"))).toHaveLength(1);
    await f.advance(29999);
    expect(f.calls.at(-1)).not.toContain("DELETE");
    await f.advance(51);
    expect(f.calls.at(-1)).toBe("DELETE /channels/30/messages/40");
    expect(await readdir(f.directory)).toEqual([]);
    expect(await f.click()).toBeUndefined();
  } finally {
    await f.close();
  }
});

it("同毫秒重新发布时仅新按钮可用，到期即失效，不等待卡片删除", async () => {
  vi.useFakeTimers({ now: 1_900_000_000_000 });
  const f = await fixture();
  try {
    await f.update("104");
    f.set({ recruitVersion: 5 });
    await f.update();
    expect(await f.click()).toBeUndefined();
    expect(await f.click("30", 5)).toMatchObject({ op: "publicJoin", recruitVersion: 5 });
    vi.setSystemTime(1_900_000_600_000);
    expect(await f.click("30", 5)).toBeUndefined();
  } finally {
    await f.close();
  }
});
it("关闭单款后不能补发新卡，已有卡在发起人撤回后由房态复核自动清理", async () => {
  vi.useFakeTimers({ now: 1_900_000_000_000 });
  const f = await fixture();
  try {
    await f.update("101");
    f.closeGame();
    await f.advance(8000);
    expect(await f.click()).toMatchObject({ op: "publicJoin", recruitVersion: 4 });
    f.set({ status: "no_room" });
    await f.advance(8000);
    expect(f.calls.at(-1)).toBe("DELETE /channels/30/messages/40");
    f.set({ status: "ok", recruitVersion: 5 });
    expect(await f.update("102")).toBe(false);
    expect(f.calls.filter((v) => v.startsWith("POST"))).toHaveLength(1);
  } finally {
    await f.close();
  }
});
it("关闭区域后禁止新发，已有招募原卡仍可加入和重启恢复，发起人撤回后正常清理", async () => {
  const f = await fixture();
  const fresh = await fixture();
  try {
    await f.update("107");
    f.revoke();
    fresh.revoke();
    expect(await fresh.update("108")).toBe(false);
    expect(fresh.calls).toEqual([]);
    expect(await f.click()).toMatchObject({ op: "publicJoin", recruitVersion: 4 });
    await f.restart();
    expect(await f.click()).toMatchObject({ op: "publicJoin", recruitVersion: 4 });
    expect(f.calls.filter((s) => s.startsWith("DELETE"))).toHaveLength(0);
    expect(await f.click("30", 3)).toBeUndefined();
    f.set({ status: "no_room" });
    await f.update();
    expect(f.calls.at(-1)).toBe("DELETE /channels/30/messages/40");
    expect(await f.click()).toBeUndefined();
  } finally {
    await f.close();
    await fresh.close();
  }
});
it.each(["仅撤回", "区域不符", "绑定异常"] as const)(
  "重启时复核原卡和有效区域，%s 后不补发也不动无关消息",
  async (reason) => {
    const f = await fixture();
    try {
      await f.update("104");
      if (reason === "仅撤回") f.set({ status: "no_room" });
      if (reason === "区域不符") f.set({ status: "wrong_area" });
      await f.restart(reason === "绑定异常" ? "99" : "10");
      expect(f.calls.filter((s) => s.startsWith("POST"))).toHaveLength(1);
      expect(f.calls.filter((s) => s.startsWith("DELETE"))).toHaveLength(
        reason === "绑定异常" ? 0 : 1,
      );
      expect(f.calls.filter((s) => s.startsWith("PATCH"))).toHaveLength(0);
      expect(await f.click()).toBeUndefined();
    } finally {
      await f.close();
    }
  },
);

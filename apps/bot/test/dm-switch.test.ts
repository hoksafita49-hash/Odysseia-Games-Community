import { expect, it } from "vitest";
import { createFriendCards, type FriendResult, friendGames as publicGames } from "../src/cards.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts, GameRequest, Message } from "../src/live-types.js";
import { targeted } from "../src/target-card.js";

const friendGames = [...publicGames, "fh5", "fh8"] as const;
const origin = "https://play.example.invalid";
const waiting = "11111111-2222-4333-8444-000000000000";
const first = "11111111-2222-4333-8444-000000000001";
const second = "11111111-2222-4333-8444-000000000002";
const early = "a".repeat(22);
const latest = "b".repeat(22);
const entry = { guildId: "20", channelId: "30", parentId: "29", actorId: "52" };
const state = {
  status: "ok",
  online: 3,
  playing: 0,
  waiting: 3,
  games: friendGames,
  features: ["friends", "switch", "dm"],
  game: "x1",
} as const;

function envelope(inviteId: string, sender: string) {
  const card = targeted("52", inviteId, "中国象棋", "101", undefined, sender);
  return {
    ...card,
    components: card.components.map((row) => ({
      ...row,
      components: row.components.map((button) => ({
        ...button,
        custom_id: `og:dm:${button.style === 1 ? "j" : "d"}:30:52:${inviteId}`,
      })),
    })),
  };
}
function action(message: Message, label: string) {
  const rows = message.components as { components: { label: string; custom_id: string }[] }[];
  const button = rows.flatMap((row) => row.components).find((item) => item.label === label);
  if (!button?.custom_id) throw Error(`缺少${label}`);
  expect(button.custom_id.length).toBeLessThanOrEqual(100);
  return button.custom_id;
}

function setup(game: "x1" | "fh5" | "fh8" = "x1") {
  const stop = new AbortController();
  const checks: string[] = [];
  const callbacks: unknown[] = [];
  const writes: GameRequest[] = [];
  const reads: string[] = [];
  const unexpected: string[] = [];
  const access = {
    guild: "20",
    role: "60",
    visible: true,
    dm: true,
    expired: false,
    closed: false,
  };
  const confirmations: string[] = [];
  let reply: Message | undefined;
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(friendGames, origin),
    applicationId: "10",
    guildId: "20",
    panelDirectory: process.cwd(),
    origin,
    allowsGuild: (id) => id === "20",
    recruitAllowed: () => !access.closed,
    authorize: (auth) =>
      auth.actorId === "52" &&
      auth.channelId === "30" &&
      auth.parentId === "29" &&
      auth.roleIds.includes("60"),
    cards: {
      reference: () => undefined,
      async request(req) {
        reads.push(req.inviteRef);
        return {
          kind: "join",
          result: {
            ...state,
            game,
            status: "confirm_switch",
            teamId: req.inviteRef === early ? first : second,
            switchFrom: waiting,
            inviteId: req.inviteRef,
          },
        };
      },
    },
    game: {
      async request(req) {
        if (req.op === "inviteState") {
          confirmations.push(req.inviteId ?? "");
          return { ...state, game, features: access.dm ? state.features : (["switch"] as const) };
        }
        if (req.op === "panel") return access.dm ? state : { ...state, features: ["switch"] };
        writes.push(req);
        if (access.expired) return { ...state, status: "expired" };
        const teamId = (req.inviteId ?? latest) === early ? first : second;
        return {
          ...state,
          game,
          teamId,
          members: 2,
          capacity: game === "fh8" ? 8 : game === "fh5" ? 5 : 2,
          link: `${origin}/invite#locator=personal`,
          team: { id: teamId, hostId: "51", memberIds: ["51", "52"], revision: 2, pending: [] },
        };
      },
    },
  };
  const route = liveInteractions(
    ports,
    async (method, path, body) => {
      if (method === "GET") {
        checks.push(path);
        if (path === "/channels/30")
          return { guild_id: access.guild, id: "30", type: 11, parent_id: "29" };
        if (path === "/channels/30/permissions/member/52")
          return { permissions: access.visible ? "1024" : "0" };
        if (path === "/guilds/20/members/52") return { user: { id: "52" }, roles: [access.role] };
      }
      if (method === "POST" && path.startsWith("/interactions/")) callbacks.push(body);
      else if (method === "PATCH" && path.startsWith("/webhooks/10/")) reply = body as Message;
      else unexpected.push(path);
      return;
    },
    new Map(),
    stop.signal,
  );
  async function click(
    stamp: number,
    message: Message,
    label: string,
    extra: Record<string, unknown> = {},
    user = "52",
  ): Promise<Message> {
    reply = undefined;
    await route({
      application_id: "10",
      type: 3,
      id: String(stamp),
      token: `event${stamp}`,
      context: 1,
      channel: { id: "41", type: 1 },
      channel_id: "41",
      user: { id: user },
      message: {
        ...message,
        author: { id: "10" },
        id: "50",
        channel_id: "41",
        ...(label === "接受邀请"
          ? {}
          : { flags: 64, webhook_id: "10", interaction_metadata: { user: { id: "52" } } }),
        ...extra,
      },
      data: { component_type: 2, custom_id: action(message, label) },
    });
    expect(unexpected).toEqual([]);
    return reply ?? {};
  }
  return { stop, checks, callbacks, writes, reads, access, click, confirmations };
}

it("原区域关闭后仍以已发私信的原引用核实换桌，不访问已关闭的新桌目录", async () => {
  const h = setup("fh8");
  try {
    h.access.closed = true;
    const dialog = await h.click(101, envelope(early, "51"), "接受邀请");
    await h.click(102, dialog, "确认换桌");
    expect(h.confirmations).toEqual([early, early]);
    expect(h.writes).toMatchObject([
      { op: "join", game: "fh8", inviteId: early, switchFrom: waiting, teamId: first },
    ]);
  } finally {
    h.stop.abort();
  }
});

it.each(["fh5", "fh8"] as const)(
  "%s 私信确认换桌同时绑定受邀引用、原席、目标与规格",
  async (game) => {
    const h = setup(game);
    try {
      const dialog = await h.click(101, envelope(early, "51"), "接受邀请");
      expect(action(dialog, "确认换桌").length).toBeLessThanOrEqual(100);
      expect(h.writes).toHaveLength(0);
      await h.click(102, dialog, "确认换桌");
      expect(h.writes).toMatchObject([
        { op: "join", game, inviteId: early, switchFrom: waiting, teamId: first },
      ]);
    } finally {
      h.stop.abort();
    }
  },
);

it("同帖同玩法两封私信各自确认，先点第一封只换到第一桌，重复确认不重写", async () => {
  const h = setup();
  try {
    const firstCard = await h.click(101, envelope(early, "51"), "接受邀请");
    const laterCard = await h.click(102, envelope(latest, "53"), "接受邀请");
    expect(h.reads).toEqual([early, latest]);
    expect(h.writes).toEqual([]);
    expect(firstCard.content).toContain("邀请人 <@51>");
    expect(laterCard.content).toContain("<@53>");
    expect(JSON.stringify(firstCard)).not.toMatch(/加入房间|locator/);
    expect(action(firstCard, "确认换桌")).not.toEqual(action(laterCard, "确认换桌"));
    const result = await h.click(103, firstCard, "确认换桌");
    await h.click(103, firstCard, "确认换桌");
    expect(h.writes).toEqual([
      {
        ...entry,
        op: "join",
        teamId: first,
        switchFrom: waiting,
        inviteId: early,
        interactionId: "103",
      },
    ]);
    expect(h.callbacks).toEqual([
      { type: 5, data: { flags: 64 } },
      { type: 5, data: { flags: 64 } },
      { type: 6 },
    ]);
    expect(h.checks.filter((path) => path === "/guilds/20/members/52")).toHaveLength(3);
    expect(JSON.stringify(result)).toContain("#locator=personal");
    expect(JSON.stringify(result)).not.toMatch(/custom_id|加入房间/);
  } finally {
    h.stop.abort();
  }
});

it("同一受邀人两张私信确认卡的按钮混用时不换桌", async () => {
  const h = setup();
  try {
    const a = await h.click(101, envelope(early, "51"), "接受邀请");
    const b = await h.click(102, envelope(latest, "53"), "接受邀请");
    const components = [
      { type: 2, custom_id: action(a, "确认换桌") },
      { type: 2, custom_id: action(b, "留在原桌") },
    ];
    await h.click(103, a, "确认换桌", { components: [{ type: 1, components }] });
    expect(h.callbacks).toHaveLength(2);
    expect(h.writes).toEqual([]);
  } finally {
    h.stop.abort();
  }
});

it("私信保留原席不接受或拒绝邀请，转发、换人和错误来源不操作", async () => {
  const h = setup();
  try {
    const card = await h.click(101, envelope(early, "51"), "接受邀请");
    await h.click(102, card, "确认换桌", { message_reference: { message_id: "77" } });
    await h.click(103, card, "确认换桌", {}, "53");
    await h.click(104, card, "确认换桌", { webhook_id: "11" });
    await h.click(105, card, "确认换桌", { flags: 0 });
    await h.click(106, card, "确认换桌", { channel_id: "42" });
    expect(h.callbacks).toHaveLength(1);
    const kept = await h.click(107, card, "留在原桌");
    expect(JSON.stringify(kept)).toContain("原席");
    expect(h.reads).toEqual([early]);
    expect(h.writes).toEqual([]);
  } finally {
    h.stop.abort();
  }
});

it.each(["跨服", "失去角色", "不可见", "关闭私信", "邀请过期"])(
  "私信换桌确认时重新检查，%s 不签发入口、不选择最近邀请",
  async (change) => {
    const h = setup();
    try {
      const card = await h.click(101, envelope(early, "51"), "接受邀请");
      if (change === "跨服") h.access.guild = "21";
      if (change === "失去角色") h.access.role = "61";
      if (change === "不可见") h.access.visible = false;
      if (change === "关闭私信") h.access.dm = false;
      if (change === "邀请过期") h.access.expired = true;
      const reply = await h.click(102, card, "确认换桌");
      expect(reply.embeds).toBeDefined();
      expect(JSON.stringify(reply)).not.toMatch(/locator|加入房间|确认换桌/);
      expect(h.reads).toEqual([early]);
      if (change === "邀请过期")
        expect(h.writes).toMatchObject([{ inviteId: early, switchFrom: waiting, teamId: first }]);
      else expect(h.writes).toEqual([]);
    } finally {
      h.stop.abort();
    }
  },
);

import { expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult, friendGames } from "../src/cards.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts, GameRequest, Intent, Message } from "../src/live-types.js";
import { games } from "../src/lobby.js";

const origin = "https://play.example.invalid";
const cards = createFriendCards(friendGames, origin);
const teamId = "11111111-2222-4333-8444-000000000000";
const ref = "a".repeat(22);
const link = `${origin}/invite#locator=${"b".repeat(43)}`;
const state = {
  status: "ok",
  online: 3,
  waiting: 1,
  playing: 1,
  games: friendGames,
  features: ["friends", "public", "mixed", "browse", "recruit", "switch", "watch"],
} as const;
const room = { teamId, game: "fuse", count: 3, ref } as const;
const list = { ...state, page: 1, pages: 1, spectating: [room] };
const until = () => Math.floor(Date.now() / 1000) + 300;
const watch = { op: "watch", game: room.game, teamId, watchRef: ref, page: 1 } as const;
const team = { id: teamId, hostId: "51", memberIds: ["51", "52"], pending: [], revision: 3 };
const waiting = { ...state, team, teamId, game: room.game, members: 2, capacity: 5 };
const more = { op: "team", teamId, view: "more" } as const;
const controls = (view: ReturnType<typeof cards.render>) =>
  view.components.flatMap((row) => row.components);
function action(view: ReturnType<typeof cards.render>, label: string) {
  const item = controls(view).find((c) => c.type === 2 && c.label === label);
  if (item?.type !== 2 || !("custom_id" in item)) throw Error(`找不到「${label}」`);
  expect(item.custom_id.length).toBeLessThanOrEqual(100);
  return item.custom_id;
}
function decode(view: ReturnType<typeof cards.render>, label: string): Intent {
  const intent = cards.decode({ component_type: 2, custom_id: action(view, label) });
  if (!intent) throw Error(`无法识别「${label}」`);
  return intent;
}

it("常驻面板不变，六款个人卡只在开放时展示观战，列表不混入入席按钮", () => {
  const prior = { ...state, features: state.features.filter((f) => f !== "watch") };
  expect(cards.render({ op: "publish" }, state)).toEqual(cards.render({ op: "publish" }, prior));
  for (const game of friendGames) {
    const intent = { op: "game", game } as const;
    const view = cards.render(intent, state, "51");
    const request = decode(view, "观战");
    expect(view.flags).toBe(64);
    expect(request).toEqual({ op: "watchList", game, page: 1 });
    for (const reply of [prior, { ...state, siteClosed: true }, { ...state, games: [] }] as const)
      expect(JSON.stringify(cards.render(intent, reply, "51"))).not.toContain("观战");
    for (let count = games[game][1]; count <= games[game][2]; count++) {
      const rows = cards.render(request, { ...list, spectating: [{ ...room, game, count }] }, "51");
      expect(rows.flags).toBe(64);
      expect(rows.embeds[0]?.description).toContain(`${count} 人`);
      expect(JSON.stringify(rows.embeds)).not.toMatch(/<@|11111111-|locator/);
      expect(JSON.stringify(rows)).not.toMatch(/publicJoin|加入 1|快速加入/);
      expect(decode(rows, "观战 1")).toEqual({ ...watch, game });
    }
  }
});

it("原位筛选、翻页和退出后返回保留观战列表与原入座列表，空页有刷新", () => {
  const browse = cards.render(
    { op: "browse", page: 4, game: "x1" },
    {
      ...state,
      page: 4,
      pages: 5,
      rooms: [],
    },
    "51",
  );
  const request = decode(browse, "观战");
  const empty = cards.render(request, { ...list, spectating: [] }, "51");
  expect(empty.embeds[0]?.description).toContain("暂无");
  expect(decode(empty, "刷新")).toEqual(request);
  const filter = controls(empty).find((item) => item.type === 3);
  if (!filter) throw Error("缺少观战筛选菜单");
  const select = cards.decode({ component_type: 3, custom_id: filter.custom_id, values: ["all"] });
  if (!select) throw Error("无法筛选全部游戏");
  expect(select).toMatchObject({ op: "watchList", page: 1 });
  expect(select).not.toHaveProperty("game");
  const first = cards.render(select, { ...list, pages: 2 }, "51");
  const next = decode(first, "下一页");
  const second = cards.render(next, { ...list, page: 2, pages: 2 }, "51");
  expect(decode(second, "上一页")).toEqual(select);
  const choice = decode(second, "观战 1");
  expect(choice).toMatchObject({ ...watch, browseAll: true, page: 2 });
  const entry = cards.render(choice, { ...state, game: room.game, link, expiresAt: until() }, "51");
  expect(entry.flags).toBe(64);
  expect(entry.embeds[0]?.description).toMatch(/不占席.*不能操作/);
  expect(controls(entry)).toContainEqual(
    expect.objectContaining({ label: "进入观战", style: 5, url: link }),
  );
  expect(decode(entry, "返回观战列表")).toEqual(next);
  expect(decode(second, "返回可入座列表")).toEqual({ op: "browse", game: "x1", page: 4 });
  expect(JSON.stringify(entry)).not.toMatch(/<@|入座|邀请好友|加入房间|og:team:/);
  for (const status of ["expired", "occupied", "no_room"] as const) {
    const failure = cards.render(choice, { ...state, status }, "51");
    expect(decode(failure, "返回观战列表")).toEqual(next);
    expect(JSON.stringify(failure)).not.toMatch(/locator|邀请已/);
    if (status === "occupied") expect(decode(failure, "我的房间")).toEqual({ op: "mine" });
  }
});

it("仅待开局房主能设置本区观战。关闭、开局和无功能均不开放额外操作", () => {
  const settings = cards.render(more, waiting, "51");
  const open = decode(settings, "允许本区观战");
  expect(open).toEqual({ op: "openWatch", game: room.game, teamId });
  expect(settings.embeds[0]?.description).toMatch(/公开牌桌.*不公开成员名单.*不开放加入/);
  const enabled = { ...waiting, team: { ...team, watchable: true } } as const;
  expect(decode(cards.render(more, enabled, "51"), "关闭观战")).toEqual({
    op: "closeWatch",
    game: room.game,
    teamId,
  });
  expect(JSON.stringify(cards.render(open, enabled, "51"))).toContain("已允许本区观战");
  expect(JSON.stringify(cards.render(open, waiting, "51"))).not.toMatch(/<@|已允许本区观战/);
  for (const actor of ["52", "53"])
    expect(JSON.stringify(cards.render(more, enabled, actor))).not.toMatch(
      /og:p:(open|close)Watch/,
    );
  for (const reply of [
    { ...enabled, features: ["friends"] },
    { ...enabled, team: { ...team, locked: true } },
    { ...enabled, team: { ...team, locked: true, watchable: true } },
    { ...enabled, team: { ...team, playing: true } },
    { ...enabled, team: { ...team, playing: true, finished: true } },
  ] as const)
    expect(JSON.stringify(cards.render(more, reply, "51"))).not.toMatch(/og:p:(open|close)Watch/);
});

it("观战拒绝混入名册、错误玩法或人数、超页、重复桌、无效批次和非本人入口", () => {
  const listRequest = { op: "watchList", page: 1, game: room.game };
  for (const bad of [
    { spectating: [{ ...room, hostId: "52" }] },
    { spectating: [{ ...room, count: 6 }] },
    { spectating: [{ ...room, count: 1.5 }] },
    { spectating: [{ ...room, game: "x1", count: 2 }] },
    { spectating: [{ ...room, ref: "a".repeat(21) }] },
    { spectating: [{ ...room, teamId: "1" }] },
    { spectating: [room, room] },
    {
      spectating: Array.from({ length: 5 }, (_, i) => ({
        ...room,
        teamId: teamId.slice(0, -1) + i,
      })),
    },
    { page: 2 },
    { pages: 1000000 },
    { games: ["x1"] },
    { features: [] },
    { team },
    { rooms: [] },
    { link },
  ]) {
    const view = cards.render(listRequest, { ...list, ...bad } as FriendResult, "51");
    expect(JSON.stringify(view)).not.toMatch(/og:p:watch:|locator|<@|11111111-/);
  }
  const entry = { ...state, game: room.game, link, expiresAt: until() };
  for (const bad of [
    { game: "d1" },
    { games: ["x1"] },
    { expiresAt: 1 },
    { expiresAt: undefined },
    { link: `${origin}/` },
    { link: `${link}&seat=1` },
    { link: link.replace("play.", "other.") },
    { link: link.slice(0, -1) },
    { siteClosed: true },
    { features: [] },
    { teamId },
    { team },
    { members: 3 },
    { spectating: [room] },
  ]) {
    const view = cards.render(watch, { ...entry, ...bad } as FriendResult, "51");
    expect(JSON.stringify(view)).not.toMatch(/进入观战|locator|<@|11111111-/);
  }
  expect(JSON.stringify(cards.render(watch, entry))).not.toContain("locator");
  const valid = action(cards.render(listRequest, list, "51"), "观战 1");
  for (const custom_id of [
    `${valid}:extra`,
    valid.replace(ref, "a"),
    valid.replace("fuse", "all"),
    valid.replace(teamId, "bad"),
    valid.replace(ref, `${"a".repeat(21)}!`),
    "og:p:watchList:all:0",
    "og:p:watchList:all:1000000",
    "og:p:watchList:x1:1:!",
  ])
    expect(cards.decode({ component_type: 2, custom_id })).toBeUndefined();
  expect(cards.decode({ component_type: 2, custom_id: valid, values: ["x1"] })).toBeUndefined();
  expect(cards.decode({ component_type: 3, custom_id: valid, values: ["x1"] })).toBeUndefined();
});

function fixture(reply: (req: GameRequest) => FriendResult) {
  const abort = new AbortController();
  const requests: GameRequest[] = [];
  const checked: string[] = [];
  const callbacks: unknown[] = [];
  const edits: Message[] = [];
  const other: string[] = [];
  let allowed = true;
  const ports: BotPorts<FriendResult> = {
    ...cards,
    origin,
    applicationId: "10",
    guildId: "20",
    panelDirectory: process.cwd(),
    allowsGuild: (id) => id === "20",
    authorize: (auth) => {
      checked.push(auth.op);
      return (
        allowed &&
        auth.actorId === "51" &&
        auth.guildId === "20" &&
        auth.channelId === "30" &&
        auth.parentId === "29" &&
        auth.roleIds.includes("60") &&
        auth.proof.canView
      );
    },
    game: {
      async request(req) {
        requests.push(req);
        return reply(req);
      },
    },
  };
  const route = liveInteractions(
    ports,
    async (method, path, body) => {
      if (method === "GET" && path === "/channels/30/permissions/member/51")
        return { permissions: "1024" };
      if (method === "GET" && path === "/guilds/20/members/51")
        return { user: { id: "51" }, roles: ["60"] };
      if (method === "POST" && path.startsWith("/interactions/")) callbacks.push(body);
      else if (method === "PATCH" && path.startsWith("/webhooks/")) edits.push(body as Message);
      else other.push(method);
      return undefined;
    },
    new Map(),
    abort.signal,
  );
  async function press(
    id: number,
    view: Message,
    custom_id: string,
    {
      owner = "51",
      channel = "30",
      flags = 64,
      role = "60",
      messageId = "40",
      values,
    }: {
      owner?: string;
      channel?: string;
      flags?: number;
      role?: string;
      messageId?: string;
      values?: string[];
    } = {},
  ) {
    await route({
      type: 3,
      id: String(id),
      token: `test${id}`,
      application_id: "10",
      guild_id: "20",
      channel_id: channel,
      channel: { type: 11, id: channel, parent_id: "29" },
      member: { user: { id: "51" }, permissions: "1024", roles: [role] },
      message: {
        ...view,
        flags,
        author: { id: "10" },
        channel_id: channel,
        id: messageId,
        interaction_metadata: { user: { id: owner } },
      },
      data: { custom_id, component_type: values ? 3 : 2, values },
    });
  }
  return {
    requests,
    checked,
    callbacks,
    edits,
    other,
    press,
    revoke: () => {
      allowed = false;
    },
    stop: () => abort.abort(),
  };
}

it("本人原位打开与返回，授权沿用观战与组队，交互去重，不发频道消息或菜单来源", async () => {
  const h = fixture((req) => {
    if (req.op === "watchList") return list;
    if (req.op === "watch") return { ...state, game: room.game, link, expiresAt: until() };
    if (req.op === "openWatch") return { ...waiting, team: { ...team, watchable: true } };
    if (req.op === "closeWatch") return waiting;
    throw Error("意外的业务调用");
  });
  try {
    const game = cards.render({ op: "game", game: room.game }, state, "51");
    await h.press(101, game, action(game, "观战"));
    const rows = cards.render({ op: "watchList", game: room.game, page: 1 }, list, "51");
    await h.press(102, h.edits[0] ?? {}, action(rows, "观战 1"));
    await h.press(102, rows, action(rows, "观战 1"));
    const meta = { guildId: "20", channelId: "30", parentId: "29", actorId: "51" };
    expect(h.requests).toEqual([
      { ...meta, interactionId: "101", op: "watchList", game: room.game, page: 1 },
      { ...meta, interactionId: "102", op: "watch", game: room.game, watchRef: ref, teamId },
    ]);
    expect(h.callbacks).toEqual([{ type: 6 }, { type: 6 }]);
    expect(h.edits).toHaveLength(2);
    expect(h.edits[1]).toMatchObject({ allowed_mentions: { parse: [] } });
    expect(JSON.stringify(h.edits[1])).toContain(link);
    expect(new Set(h.checked)).toEqual(new Set(["spectate"]));
    const before = cards.render(more, waiting, "51");
    await h.press(103, before, action(before, "允许本区观战"));
    const after = cards.render(more, { ...waiting, team: { ...team, watchable: true } }, "51");
    await h.press(104, after, action(after, "关闭观战"));
    expect(h.requests.slice(2)).toEqual([
      { ...meta, interactionId: "103", op: "openWatch", game: room.game, teamId },
      { ...meta, interactionId: "104", op: "closeWatch", game: room.game, teamId },
    ]);
    expect(new Set(h.checked)).toEqual(new Set(["spectate", "team"]));
    expect(h.other).toEqual([]);
  } finally {
    h.stop();
  }
});

it.each([
  ["openWatch", "允许本区观战"],
  ["closeWatch", "关闭观战"],
] as const)("同房换游戏后拒绝旧卡 %s 的异玩法回执，旧格式无玩法不能操作", async (op, label) => {
  const enabled = { ...team, watchable: true } as const;
  const old = {
    ...waiting,
    game: "m1",
    capacity: 4,
    team: op === "openWatch" ? team : enabled,
  } as const;
  const changed = {
    ...waiting,
    game: "m2",
    capacity: 4,
    team: op === "closeWatch" ? team : enabled,
  } as const;
  const view = cards.render(more, old, "51");
  const h = fixture(() => changed);
  try {
    const custom_id = action(view, label);
    await h.press(601, view, custom_id);
    expect(JSON.stringify(h.edits[0])).toContain("重新查看观战设置");
    expect(JSON.stringify(h.edits[0])).not.toMatch(/<@|已允许本区观战|观战已关闭|locator/);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]).toMatchObject({ op, game: "m1", teamId });
    expect(JSON.stringify(cards.render({ op, teamId, game: "m1" }, changed, "51"))).toContain(
      "重新查看观战设置",
    );
    const legacy = `og:p:${op}:${teamId}`;
    const legacyCard = { components: [{ type: 1, components: [{ type: 2, custom_id: legacy }] }] };
    await h.press(602, legacyCard, legacy);
    expect(h.requests).toHaveLength(1);
    for (const invalid of [legacy, `${legacy}:all`, `${custom_id}:m2`])
      expect(cards.decode({ component_type: 2, custom_id: invalid })).toBeUndefined();
    expect(
      createFriendCards(["m2"], origin).decode({ component_type: 2, custom_id }),
    ).toBeUndefined();
    expect(h.other).toEqual([]);
  } finally {
    h.stop();
  }
});

it("刚选桌就返回原列表不误报连点，重复获取个人入口仍受限", async () => {
  const entry = { ...state, game: room.game, link, expiresAt: until() };
  const h = fixture((r) => (r.op === "watchList" ? list : entry));
  try {
    const game = cards.render({ op: "game", game: room.game }, state, "51");
    const rows = cards.render({ op: "watchList", game: room.game, page: 1 }, list, "51");
    const personal = cards.render(watch, entry, "51");
    await h.press(301, game, action(game, "观战"));
    await h.press(302, h.edits[0] ?? {}, action(rows, "观战 1"));
    await h.press(303, h.edits[1] ?? {}, action(personal, "返回观战列表"));
    expect(h.requests.map((r) => r.op)).toEqual(["watchList", "watch", "watchList"]);
    expect(JSON.stringify(h.edits[2])).not.toContain("locator");
    await h.press(304, h.edits[2] ?? {}, action(rows, "观战 1"));
    expect(h.callbacks.at(-1)).toMatchObject({ type: 4, data: { flags: 64 } });
    expect(h.requests).toHaveLength(3);
  } finally {
    h.stop();
  }
});

it("在另一张个人卡查看观战列表，原组队卡仍会自动核对邀请过期", async () => {
  vi.useFakeTimers();
  const pending = [{ id: "53", expiresAt: until() }];
  const h = fixture((r) => {
    if (r.op === "mine") return { ...waiting, team: { ...team, pending } };
    if (r.op === "watchList") return { ...list, spectating: [] };
    if (r.op === "team") return { ...waiting, team: { ...team, revision: 4 } };
    throw Error("意外业务调用");
  });
  try {
    const game = cards.render({ op: "game", game: room.game }, state, "51");
    await h.press(401, game, action(game, "我的房间"));
    expect(JSON.stringify(h.edits[0])).toContain("<@53>");
    await h.press(402, game, action(game, "观战"), { messageId: "41" });
    expect(JSON.stringify(h.edits[1])).toContain("暂无");
    await vi.advanceTimersByTimeAsync(302000);
    expect(h.requests.map((r) => r.op)).toEqual(["mine", "watchList", "team"]);
    expect(h.requests.at(-1)).toMatchObject({ interactionId: "401", actorId: "51", teamId });
    expect(JSON.stringify(h.edits[2])).toContain("<@51>");
    expect(JSON.stringify(h.edits[2])).not.toContain("<@53>");
  } finally {
    h.stop();
    vi.useRealTimers();
  }
});

it("非本人、非私密、换帖、撤权或菜单外选择均不交付观战入口", async () => {
  const h = fixture(() => ({ ...state, game: room.game, link, expiresAt: until() }));
  try {
    const rows = cards.render({ op: "watchList", game: room.game, page: 1 }, list, "51");
    const button = action(rows, "观战 1");
    await h.press(101, rows, button, { owner: "52" });
    await h.press(102, rows, button, { flags: 0 });
    await h.press(103, rows, button, { channel: "31" });
    await h.press(104, rows, button, { role: "61" });
    await h.press(105, rows, button.replace(ref, "z".repeat(22)));
    const selector = controls(rows).find((item) => item.type === 3);
    if (!selector) throw Error("缺少观战筛选");
    await h.press(
      106,
      { components: [{ type: 1, components: [{ ...selector, options: [] }] }] },
      selector.custom_id,
      { values: ["fuse"] },
    );
    expect(h.requests).toHaveLength(0);
    expect(JSON.stringify(h.edits)).not.toContain("locator");
    expect(h.other).toEqual([]);
  } finally {
    h.stop();
  }
  const revoked = fixture(() => {
    revoked.revoke();
    return { ...state, game: room.game, link, expiresAt: until() };
  });
  try {
    const rows = cards.render({ op: "watchList", game: room.game, page: 1 }, list, "51");
    await revoked.press(201, rows, action(rows, "观战 1"));
    expect(revoked.requests).toHaveLength(1);
    expect(JSON.stringify(revoked.edits)).not.toContain("locator");
    expect(revoked.other).toEqual([]);
  } finally {
    revoked.stop();
  }
});

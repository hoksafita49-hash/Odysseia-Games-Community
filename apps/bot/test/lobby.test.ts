import { expect, it } from "vitest";
import { createFriendCards, type FriendResult, friendGames as publicGames } from "../src/cards.js";
import { directInvite } from "../src/delivery.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts, GameRequest, Message } from "../src/live-types.js";
import { games } from "../src/lobby.js";
import { cardAction } from "../src/target-card.js";

const friendGames = [...publicGames, "fh5", "fh8"] as const;
const origin = "https://play.example.invalid";
const cards = createFriendCards(friendGames, origin);
const teamId = "11111111-2222-4333-8444-000000000000";
const other = "11111111-2222-4333-8444-000000000001";
const now = () => Math.floor(Date.now() / 1000);
const state = {
  status: "ok",
  online: 1,
  waiting: 1,
  playing: 0,
  games: friendGames,
  features: ["friends", "public", "mixed", "recruit", "browse", "switch"],
} as const;
const description = (view: ReturnType<typeof cards.render>) => view.embeds[0]?.description;
const controls = (view: ReturnType<typeof cards.render>) =>
  view.components.flatMap((row) => row.components);
function action(view: ReturnType<typeof cards.render>, label: string) {
  const c = controls(view).find((c) => c.type === 2 && c.label === label);
  if (c?.type !== 2 || !("custom_id" in c)) throw Error(`缺少控件 ${label}`);
  return c.custom_id;
}

it("常驻卡与各款二级菜单只开放已装配的能力，先选人不会创建空房", () => {
  const homepage = cards.render({ op: "publish" }, state);
  expect(controls(homepage)).toHaveLength(6);
  expect(homepage.flags).toBeUndefined();
  expect(JSON.stringify(homepage)).not.toMatch(/<@|locator|targetId|teamId/);
  for (const game of friendGames) {
    const ceiling = games[game][2] - 1;
    const choice = cards.render({ op: "game", game }, { ...state, game, available: 1 });
    expect(description(choice)).toContain("可用房间 1 间");
    for (const label of ["和好友玩", "创建房间", "浏览房间", "快速加入", "游戏规则"])
      expect(action(choice, label)).toBeTruthy();
    expect(cards.decode({ component_type: 2, custom_id: action(choice, "创建房间") })).toEqual({
      op: "create",
      game,
    });
    const first = cards.decode({ component_type: 2, custom_id: action(choice, "和好友玩") });
    expect(first).toEqual({ op: "friends", game });
    if (!first) throw Error();
    const view = cards.render(first, { ...state, game, remaining: ceiling }, "51");
    expect(view.flags).toBe(64);
    expect(controls(view).find((c) => c.type === 5)).toMatchObject({
      max_values: ceiling,
      min_values: 1,
    });
    expect(cards.decode({ component_type: 2, custom_id: action(view, "取消") })).toEqual({
      op: "panel",
    });
    expect(JSON.stringify(view)).not.toMatch(/确认并|加入游戏|进入游戏|私信/);
    const foreign = cards.render(
      { op: "friends", game },
      { ...state, game, remaining: ceiling, games: [] },
      "51",
    );
    expect(JSON.stringify(foreign)).not.toMatch(/pick|channel|创建/);
    const old = cards.render({ op: "game", game }, { ...state, features: [] });
    expect(JSON.stringify(old)).not.toMatch(/og:p:|快速加入|和好友玩/);
  }
});
it("当桌公开、仅撤卡和锁定分离，名册仅给有权本人，解散单独确认", () => {
  const room = {
    ...state,
    game: "fog",
    members: 2,
    capacity: 4,
    link: `${origin}/invite#locator=personal`,
    team: {
      id: teamId,
      hostId: "51",
      revision: 2,
      mode: "mixed",
      recruiting: true,
      publicSlots: 1,
      memberIds: ["51", "52"],
      pending: [{ id: "53", inviteId: "a".repeat(22), expiresAt: now() + 300 }],
      seats: [
        { id: "51", status: "ready" },
        { id: "52", status: "offline" },
      ],
    },
  } as const;
  const host = cards.render({ op: "team", teamId }, room, "51");
  expect(description(host)).toContain("免费混合房");
  expect(description(host)).toContain("空位  × 1");
  expect(description(host)).toMatch(/已准备[\s\S]*暂时掉线/);
  expect(action(host, "邀请好友")).toBe(`og:p:friends:fog:${teamId}`);
  const options = cards.render({ op: "team", teamId, view: "more" }, room, "51");
  for (const [label, op] of [
    ["停止公开", "stopPublic"],
    ["仅撤回招募", "withdraw"],
    ["锁定房间", "lock"],
  ] as const)
    expect(cards.decode({ component_type: 2, custom_id: action(options, label) })).toEqual({
      op,
      teamId,
    });
  const cancel = controls(options).find(
    (c) => c.type === 3 && c.custom_id.startsWith("og:p:cancel:"),
  );
  if (cancel?.type !== 3) throw Error("缺少取消入口");
  const inviteId = "a".repeat(22);
  expect(cancel.options.map((o) => o.value)).toEqual([inviteId]);
  const pick = (value: string) =>
    cards.decode({ component_type: 3, custom_id: cancel.custom_id, values: [value] });
  expect(pick(inviteId)).toEqual({ op: "cancelInvite", teamId, inviteId });
  expect(pick("53")).toBeUndefined();
  const renewed = {
    ...room,
    team: {
      ...room.team,
      pending: [{ id: "53", inviteId: "b".repeat(22), expiresAt: now() + 300 }],
    },
  };
  expect(
    JSON.stringify(cards.render({ op: "team", teamId, view: "more" }, renewed, "51")),
  ).not.toContain(inviteId);
  const before = cards.decode({ component_type: 2, custom_id: action(options, "解散房间") });
  expect(before).toEqual({ op: "team", teamId, view: "disband" });
  if (!before) throw Error();
  const confirm = cards.render(before, room, "51");
  expect(cards.decode({ component_type: 2, custom_id: action(confirm, "确认解散") })).toEqual({
    op: "teamDisband",
    teamId,
  });
  for (const actor of ["52", "53", "54"]) {
    const member = JSON.stringify(cards.render(before, room, actor));
    expect(member).not.toMatch(/确认解散|og:p:confirm|<@53>|停止公开|锁定房间/);
    if (actor !== "52") expect(member).not.toMatch(/locator|<@51>|<@52>/);
  }
  const unlisted = {
    ...room,
    team: { ...room.team, mode: "friends" as const, publicSlots: 0, recruiting: false },
  };
  expect(action(cards.render({ op: "team", teamId }, unlisted, "51"), "公开招人")).toBe(
    `og:p:recruit:${teamId}`,
  );
  expect(
    action(cards.render({ op: "team", teamId, view: "more" }, unlisted, "51"), "仅在大厅公开"),
  ).toBe(`og:p:publishRoom:${teamId}`);
});
it("浏览仅列有空位的当前筛选项，保留页码。换桌携带原席和目标，公开与定向分别确认", () => {
  const row = {
    game: "fog",
    teamId,
    hostId: "51",
    mode: "mixed",
    members: 2,
    capacity: 4,
    publicSlots: 1,
  } as const;
  const browse = cards.render(
    { op: "browse", game: "fog", page: 2 },
    {
      ...state,
      page: 2,
      pages: 3,
      rooms: [row, { ...row, publicSlots: 0, hostId: "99" }, { ...row, game: "m1", hostId: "98" }],
    },
    "52",
  );
  expect(browse.flags).toBe(64);
  expect(description(browse)).toContain("<@51>");
  expect(JSON.stringify(browse)).not.toMatch(/<@99>|<@98>|locator/);
  expect(cards.decode({ component_type: 2, custom_id: action(browse, "下一页") })).toEqual({
    op: "browse",
    game: "fog",
    page: 3,
  });
  const enter = cards.decode({ component_type: 2, custom_id: action(browse, "加入 1") });
  if (!enter) throw Error();
  expect(enter).toEqual({ op: "publicJoin", teamId, game: "fog", page: 2 });
  const changing = {
    ...state,
    game: "fog",
    teamId,
    switchFrom: other,
    status: "confirm_switch",
  } as const;
  const personal = cards.render(enter, changing, "52");
  expect(cards.decode({ component_type: 2, custom_id: action(personal, "返回列表") })).toEqual({
    op: "browse",
    game: "fog",
    page: 2,
  });
  const swapPublic = cards.decode({ component_type: 2, custom_id: action(personal, "确认换桌") });
  expect(swapPublic).toEqual({ op: "publicJoin", teamId, game: "fog", switchFrom: other, page: 2 });
  const all = cards.render(
    { op: "browse", page: 2 },
    { ...state, page: 2, pages: 3, rooms: [row] },
    "52",
  );
  const joined = cards.decode({ component_type: 2, custom_id: action(all, "加入 1") });
  expect(joined).toEqual({ op: "publicJoin", game: "fog", teamId, page: 2, browseAll: true });
  if (!joined) throw Error();
  const swapAll = cards.render(joined, changing, "52");
  const confirmAll = cards.decode({ component_type: 2, custom_id: action(swapAll, "确认换桌") });
  expect(confirmAll).toEqual({ ...joined, switchFrom: other });
  if (!confirmAll) throw Error();
  const noPlace = cards.render(confirmAll, { ...state, status: "full" }, "52");
  expect(cards.decode({ component_type: 2, custom_id: action(noPlace, "浏览房间") })).toEqual({
    op: "browse",
    page: 2,
  });
  expect(
    cards.decode({ component_type: 2, custom_id: `og:p:publicJoin:${teamId}:all:2` }),
  ).toBeUndefined();
  expect(
    cards.decode({
      component_type: 2,
      custom_id: `og:p:switch:${teamId.replaceAll("-", "")}:${other.replaceAll("-", "")}`,
    }),
  ).toBeUndefined();
  expect(JSON.stringify(cards.render(joined, { ...changing, game: "m2" }, "52"))).not.toContain(
    "确认换桌",
  );
  const inviteId = "a".repeat(22);
  const invitation = cards.render({ op: "join" }, { ...changing, inviteId }, "52");
  const swap = action(invitation, "确认换桌");
  expect(swap.length).toBeLessThanOrEqual(100);
  expect(cards.decode({ component_type: 2, custom_id: swap })).toEqual({
    op: "join",
    teamId,
    switchFrom: other,
    inviteId,
  });
  const full = cards.render(
    { ...enter, switchFrom: other },
    { ...state, status: "full", hasSeat: true },
    "52",
  );
  expect(description(full)).toContain("原席");
  expect(cards.decode({ component_type: 2, custom_id: action(full, "换一桌") })).toEqual({
    op: "quick",
    game: "fog",
  });
  expect(JSON.stringify(full)).not.toContain("建桌招人");
  expect(action(full, "我的房间")).toBeTruthy();
  const vacant = cards.render(enter, { ...state, status: "full" }, "52");
  expect(cards.decode({ component_type: 2, custom_id: action(vacant, "建桌招人") })).toEqual({
    op: "create",
    game: "fog",
    recruit: true,
  });
});

it("招募换桌沿用来源版本，快速加入携带实际玩法，最长确认按钮适配手机", () => {
  const game = "fuse";
  const source = { ...state, game, teamId, switchFrom: other, status: "confirm_switch" } as const;
  const recruitVersion = Number.MAX_SAFE_INTEGER;
  const menu = cards.render(
    { op: "publicJoin", teamId, game, recruitVersion },
    { ...source, recruitVersion },
    "52",
  );
  const confirm = action(menu, "确认换桌");
  expect(confirm.length).toBeLessThanOrEqual(100);
  expect(cards.decode({ component_type: 2, custom_id: confirm })).toEqual({
    op: "publicJoin",
    teamId,
    game,
    recruitVersion,
    switchFrom: other,
  });
  for (const stamp of ["0", "-1", "9007199254740992", "x"]) {
    expect(
      cards.decode({
        component_type: 2,
        custom_id: confirm.replace(String(recruitVersion), stamp),
      }),
    ).toBeUndefined();
  }
  expect(
    JSON.stringify(cards.render({ op: "publicJoin", teamId, game, recruitVersion }, source, "52")),
  ).not.toContain("确认换桌");
  const quick = cards.render({ op: "quick" }, source, "52");
  expect(cards.decode({ component_type: 2, custom_id: action(quick, "确认换桌") })).toEqual({
    op: "publicJoin",
    teamId,
    game,
    switchFrom: other,
  });
});
it("房主从本人面板选队员，待开局可移出，转让只给仍在队的合资格成员", () => {
  const room = {
    ...state,
    game: "m1",
    members: 3,
    capacity: 4,
    team: {
      id: teamId,
      hostId: "51",
      memberIds: ["51", "52", "53"],
      pending: [],
      revision: 1,
      seats: [
        { id: "51", status: "online" },
        { id: "52", status: "reserved" },
        { id: "53", status: "offline" },
      ],
    },
  } as const;
  const more = { op: "team", teamId, view: "more" } as const;
  const choose = (roomState: FriendResult, actor = "51") =>
    controls(cards.render(more, roomState, actor)).find(
      (c) => c.type === 3 && c.custom_id === `og:p:member:${teamId}`,
    );
  const menu = choose(room);
  if (menu?.type !== 3) throw Error("缺少队员菜单");
  expect(menu.options.map((o) => o.value)).toEqual(["52", "53"]);
  const view = (id: string, roomState: FriendResult = room) => {
    const who = cards.decode({ component_type: 3, custom_id: menu.custom_id, values: [id] });
    if (!who) throw Error();
    expect(who).toEqual({ op: "team", teamId, view: "member", memberId: id });
    return cards.render(who, roomState, "51");
  };
  const live = view("52");
  expect(description(live)).toContain("<@52>");
  for (const [op, label] of [
    ["transfer", "转让房主"],
    ["kick", "移出队伍"],
  ]) {
    if (!label) throw Error();
    expect(cards.decode({ component_type: 2, custom_id: action(live, label) })).toEqual({
      op,
      teamId,
      targetId: "52",
    });
  }
  expect(JSON.stringify(view("53"))).not.toContain("转让房主");
  expect(JSON.stringify(view("54"))).not.toMatch(/移出队伍|转让房主|<@54>/);
  expect(choose(room, "52")).toBeUndefined();
  const playing = { ...room, team: { ...room.team, playing: true } } as const;
  expect(choose(playing)).toBeUndefined();
  const finished = { ...room, team: { ...playing.team, finished: true } } as const;
  const after = choose(finished);
  if (after?.type !== 3) throw Error();
  expect(after.options.map((o) => o.value)).toEqual(["52"]);
  expect(JSON.stringify(view("52", finished))).toContain("转让房主");
  expect(JSON.stringify(view("52", finished))).not.toMatch(/移出队伍|解散房间|公开招人/);
});
function harness(
  options: {
    game?: "fuse" | "fh5" | "fh8";
    missingRoute?: boolean;
    dm?: boolean;
    deny?: string;
    failDM?: boolean;
    response?: (req: GameRequest) => FriendResult;
  } = {},
) {
  const controller = new AbortController();
  const until = now() + 300;
  const requests: GameRequest[] = [];
  const posts: { path: string; body: unknown }[] = [];
  const responses = new Map<number, Message>();
  const callbacks: unknown[] = [];
  const authorization: string[] = [];
  const routeGame = options.game ?? "fuse";
  const capacity = games[routeGame][2];
  const exposed: FriendResult = {
    ...state,
    ...(options.dm ? { features: [...state.features, "dm"] } : {}),
  };
  const ports: BotPorts<FriendResult> = {
    ...cards,
    origin,
    applicationId: "10",
    guildId: "20",
    panelDirectory: process.cwd(),
    allowsGuild: (id) => id === "20",
    authorize: (auth) => {
      authorization.push(auth.actorId);
      return (
        auth.guildId === "20" &&
        auth.channelId === "30" &&
        auth.parentId === "29" &&
        auth.roleIds.includes("60")
      );
    },
    game: {
      async request(req) {
        requests.push(req);
        if (options.response) return options.response(req);
        if (req.op === "panel")
          return options.missingRoute ? { ...exposed, games: ["fh8"] } : exposed;
        if (req.op === "friends") return { ...exposed, game: routeGame, remaining: capacity - 1 };
        if (req.op !== "inviteMany" || !req.targetIds) throw Error("未预期的写操作");
        const invitations = req.targetIds.map((targetId, i) => ({
          targetId,
          inviteId: String(i + 1).repeat(22),
          expiresAt: until,
        }));
        return {
          ...exposed,
          game: routeGame,
          teamId,
          members: 1,
          capacity,
          link: `${origin}/invite#locator=only-host`,
          invitations,
          team: {
            id: teamId,
            hostId: "51",
            memberIds: ["51"],
            revision: 1,
            pending: invitations.map(({ targetId, expiresAt }) => ({ id: targetId, expiresAt })),
          },
        };
      },
    },
    cards: {
      reference: () => undefined,
      async request(req) {
        if (req.op !== "sendInvite") return { kind: "unavailable" };
        return {
          kind: "send",
          targetId: String(51 + Number(req.inviteRef.at(0))),
          expiresAt: until,
          summary: `${games[routeGame][0]} · 免费私人房 · 1/${capacity} 人`,
        };
      },
    },
  };
  const route = liveInteractions(
    ports,
    async (method, path, body) => {
      if (method === "GET") {
        const target = path.split("/").at(-1);
        if (path.startsWith("/channels/30/permissions/member/"))
          return { permissions: target === options.deny ? "0" : "1024" };
        if (path.startsWith("/guilds/20/members/")) return { user: { id: target }, roles: ["60"] };
        throw Error("越区访问");
      }
      if (path.startsWith("/interactions/")) {
        callbacks.push(body);
        return;
      }
      if (path.startsWith("/webhooks/")) {
        const stamp = Number(path.split("/")[3]?.slice(5));
        responses.set(stamp, body as Message);
        return;
      }
      posts.push({ path, body });
      if (path === "/users/@me/channels") {
        if (options.failDM) throw Error("不接收私信");
        return {
          id: "41",
          type: 1,
          recipients: [{ id: (body as { recipient_id: string }).recipient_id }],
        };
      }
      return { id: "50", channel_id: path.split("/")[2], author: { id: "10" } };
    },
    new Map(),
    controller.signal,
  );
  async function press(
    stamp: number,
    message: Message,
    control: string,
    ids?: string[],
    owner = "51",
    channel = "30",
  ) {
    const resolved = ids && {
      users: Object.fromEntries(ids.map((id) => [id, { id }])),
      members: Object.fromEntries(ids.map((id) => [id, { roles: ["60"] }])),
    };
    await route({
      type: 3,
      application_id: "10",
      guild_id: "20",
      id: String(stamp),
      token: `event${stamp}`,
      channel_id: channel,
      channel: { type: 11, id: channel, parent_id: "29" },
      member: { user: { id: "51" }, permissions: "1024", roles: ["60"] },
      message: {
        ...message,
        flags: 64,
        author: { id: "10" },
        channel_id: channel,
        id: "50",
        interaction_metadata: { user: { id: owner } },
      },
      data: {
        custom_id: control,
        component_type: ids ? (/^og:(?:1:game$|p:(member|cancel):)/.test(control) ? 3 : 5) : 2,
        ...(ids ? { values: ids, resolved } : {}),
      },
    });
    return responses.get(stamp);
  }
  async function choose(ids: string[]) {
    const game = cards.render({ op: "game", game: routeGame }, exposed, "51");
    const picker = await press(101, game, action(game, "和好友玩"));
    if (!picker) throw Error("选择器未打开");
    const selection = await press(102, picker, `og:p:pick:${routeGame}:`, ids);
    if (!selection) throw Error("选择未确认");
    expect(requests.map((r) => r.op)).toEqual(["friends", "friends"]);
    expect(requests.every((r) => !r.targetIds && !r.delivery && !r.view)).toBe(true);
    expect(posts).toHaveLength(0);
    return selection;
  }
  return {
    posts,
    requests,
    callbacks,
    authorization,
    press,
    choose,
    stop: () => controller.abort(),
  };
}
it("面板到房间只传实际游戏、招募代次和切换目标，浏览页码与筛选留在本人面板", async () => {
  const h = harness({ response: () => ({ ...state, status: "full" }) });
  try {
    const row = {
      teamId,
      game: "d1",
      hostId: "52",
      mode: "public",
      members: 1,
      capacity: 3,
      publicSlots: 2,
    } as const;
    const browse = cards.render(
      { op: "browse" },
      { ...state, page: 4, pages: 4, rooms: [row] },
      "51",
    );
    await h.press(101, browse, action(browse, "加入 1"));
    const req = h.requests[0];
    expect(req).toMatchObject({ op: "publicJoin", teamId, game: "d1" });
    expect(req).not.toHaveProperty("page");
    expect(req).not.toHaveProperty("browseAll");
    const recruitVersion = 172;
    const next = cards.render(
      { op: "publicJoin", game: "d1", teamId, recruitVersion },
      {
        ...state,
        status: "confirm_switch",
        game: "d1",
        switchFrom: other,
        teamId,
        recruitVersion,
      },
      "51",
    );
    await h.press(102, next, action(next, "确认换桌"));
    expect(h.requests[1]).toMatchObject({
      op: "publicJoin",
      teamId,
      game: "d1",
      switchFrom: other,
      recruitVersion,
    });
    expect(h.posts).toHaveLength(0);
  } finally {
    h.stop();
  }
});
it("转让前复核接任者，离线成员可移出，旧取消菜单只发原邀请引用", async () => {
  const inviteId = "t".repeat(22);
  const room = {
    ...state,
    game: "m2",
    members: 2,
    capacity: 4,
    team: {
      id: teamId,
      hostId: "51",
      memberIds: ["51", "52"],
      revision: 1,
      seats: [
        { id: "51", status: "online" },
        { id: "52", status: "ready" },
      ],
      pending: [{ id: "53", inviteId, expiresAt: now() + 300 }],
    },
  } as const;
  const h = harness({ response: () => room });
  const denied = harness({ deny: "52", response: () => room });
  try {
    const menu = cards.render({ op: "team", teamId, view: "more" }, room, "51");
    const person = await h.press(101, menu, `og:p:member:${teamId}`, ["52"]);
    expect(h.requests.at(-1)).toMatchObject({ op: "team", teamId });
    expect(h.requests[0]).not.toHaveProperty("memberId");
    if (!person) throw Error();
    const rendered = cards.render(
      { op: "team", teamId, view: "member", memberId: "52" },
      room,
      "51",
    );
    const transfer = action(rendered, "转让房主");
    await denied.press(101, person, transfer);
    expect(denied.requests).toHaveLength(0);
    await denied.press(102, person, action(rendered, "移出队伍"));
    expect(denied.requests[0]).toMatchObject({ op: "kick", teamId, targetId: "52" });
    await h.press(102, person, transfer);
    expect(h.requests.at(-1)).toMatchObject({ op: "transfer", teamId, targetId: "52" });
    expect(h.authorization).toContain("52");
    await h.press(103, menu, `og:p:cancel:${teamId}`, [inviteId]);
    expect(h.requests.at(-1)).toMatchObject({ op: "cancelInvite", teamId, inviteId });
    expect(h.requests.at(-1)).not.toHaveProperty("targetId");
    await h.press(104, menu, `og:p:cancel:${teamId}`, ["z".repeat(22)]);
    expect(h.requests).toHaveLength(3);
    expect(h.posts).toHaveLength(0);
  } finally {
    h.stop();
    denied.stop();
  }
});
it.each(["fh5", "fh8"] as const)("%s 先选游戏再选规格，无规格时不建房或邀请", async (game) => {
  const h = harness({
    game,
    response: (req) => ({ ...state, ...(req.game ? { game: req.game } : {}) }),
  });
  try {
    const root = cards.render({ op: "panel" }, state);
    const choice = await h.press(151, root, "og:1:game", ["fh"]);
    expect(choice).toBeDefined();
    expect(h.requests.map((r) => [r.op, r.game])).toEqual([["game", undefined]]);
    if (!choice) throw Error();
    const view = await h.press(152, choice, `og:p:game:${game}`);
    expect(h.requests.map((r) => [r.op, r.game])).toEqual([
      ["game", undefined],
      ["game", game],
    ]);
    expect(JSON.stringify(view)).toContain("和好友玩");
    expect(h.posts).toHaveLength(0);
  } finally {
    h.stop();
  }
});
it.each(["fuse", "fh5", "fh8"] as const)(
  "%s 满额多选一次确认只发送一张频道邀请卡。逐人授权，不转移受邀资格，不发个人入口",
  async (game) => {
    const h = harness({ game });
    try {
      const ids = Array.from({ length: games[game][2] - 1 }, (_, i) => String(52 + i));
      const choice = await h.choose(ids);
      expect(JSON.stringify(choice)).not.toContain("确认并发私信");
      const confirm = `og:p:channel:${game}:`;
      const team = await h.press(103, choice, confirm);
      await h.press(103, choice, confirm);
      expect(JSON.stringify(team)).toContain("only-host");
      expect(h.requests.at(-1)).toMatchObject({
        op: "inviteMany",
        targetIds: ids,
        game,
        channelId: "30",
        parentId: "29",
        actorId: "51",
      });
      expect(h.requests.at(-1)).not.toHaveProperty("delivery");
      expect(ids.every((id) => h.authorization.includes(id))).toBe(true);
      expect(h.posts).toHaveLength(1);
      const published = h.posts[0]?.body as ReturnType<
        typeof import("../src/target-card.js").batchCard
      >;
      expect(published.allowed_mentions).toEqual({ parse: [], users: ids });
      expect(JSON.stringify(published)).not.toMatch(/only-host|locator|teamId/);
      const content = { ...published, id: "40", author: { id: "10" }, channel_id: "30" };
      for (const button of published.components[0]?.components ?? []) {
        expect(button.custom_id.length).toBeLessThanOrEqual(100);
        const input = { component_type: 2 as const, custom_id: button.custom_id };
        for (const [index, id] of ids.entries()) {
          expect(cardAction(input, content, "10", "30", id)).toMatchObject({
            inviteRef: String(index + 1).repeat(22),
          });
        }
        expect(cardAction(input, content, "10", "30", "59")).toBeNull();
        expect(cardAction(input, content, "10", "31", "52")).toBeNull();
      }
    } finally {
      h.stop();
    }
  },
);

it("七人私信只发本人，目录退回单规格或末位失去权限时零投递", async () => {
  const ids = Array.from({ length: 7 }, (_, i) => String(52 + i));
  for (const scenario of ["normal", "directory", "denied"]) {
    const h = harness({
      game: "fh8",
      dm: true,
      missingRoute: scenario === "directory",
      ...(scenario === "denied" ? { deny: "58" } : {}),
    });
    try {
      const menu = await h.choose(ids);
      await h.press(103, menu, "og:p:dm:fh8:");
      expect(h.requests.filter((r) => r.op === "inviteMany")).toHaveLength(
        scenario === "normal" ? 1 : 0,
      );
      if (scenario !== "normal") {
        expect(h.posts).toHaveLength(0);
        continue;
      }
      const sent = h.posts.filter((p) => p.path === "/channels/41/messages");
      expect(sent).toHaveLength(7);
      expect(
        h.posts.every(
          (p) => p.path === "/channels/41/messages" || p.path === "/users/@me/channels",
        ),
      ).toBe(true);
      for (const [index, id] of ids.entries()) {
        expect(sent[index]?.body).toMatchObject({
          content: `<@${id}>`,
          nonce: `103-${index}`,
          allowed_mentions: { parse: [] },
        });
      }
    } finally {
      h.stop();
    }
  }
});

it("已有席位时无其他桌可加，保留我的房间、筛选和返回，不提示另建桌", () => {
  const game = "m2";
  const seated = { ...state, hasSeat: true } as const;
  const menu = cards.render({ op: "game", game }, { ...seated, available: 0 }, "51");
  const browse = cards.render(
    { op: "browse", game },
    { ...seated, page: 1, pages: 1, rooms: [] },
    "51",
  );
  const quick = cards.render({ op: "quick", game }, { ...seated, status: "no_room" }, "51");
  const join = cards.render({ op: "join" }, { ...state, status: "occupied" }, "51");
  for (const view of [menu, browse, quick, join]) {
    expect(view.flags).toBe(64);
    expect(action(view, "我的房间")).toBe("og:1:mine");
    expect(JSON.stringify(view)).toContain("og:1:panel");
    expect(JSON.stringify(view)).not.toMatch(/创建房间|建桌招人|自己建桌|重新邀请|locator/);
  }
  expect(description(menu)).toContain("可用房间 0 间");
  expect(JSON.stringify(menu)).not.toContain("和好友玩");
  const host = cards.render({ op: "game", game }, { ...seated, available: 0, remaining: 1 }, "51");
  expect(action(host, "和好友玩")).toBe("og:p:friends:m2:");
  expect(JSON.stringify(host)).not.toContain("创建房间");
  const closed = cards.render(
    { op: "game", game },
    { ...seated, remaining: 1, siteClosed: true },
    "51",
  );
  expect(JSON.stringify(closed)).not.toMatch(/创建房间|建桌招人|和好友玩|快速加入/);
  const old = cards.render({ op: "panel", view: "recruit" }, { ...state, siteClosed: true }, "51");
  expect(JSON.stringify(old)).not.toMatch(/建桌招人|og:p:new|选择游戏并在此发布招募/);
  expect(action(quick, "浏览房间")).toBe("og:p:browse:m2:1");
  expect(action(browse, "刷新")).toBe("og:p:browse:m2:1");
  expect(controls(browse)).toContainEqual(expect.objectContaining({ custom_id: "og:p:filter" }));
});

it("筛选全部玩法时无桌可加，先选已开放玩法，明确建桌才公开", () => {
  const empty = cards.render({ op: "quick" }, { ...state, status: "no_room" }, "51");
  const first = cards.decode({ component_type: 2, custom_id: action(empty, "建桌招人") });
  expect(first).toEqual({ op: "panel", view: "recruit" });
  if (!first) throw Error();
  const choose = cards.render(first, { ...state, games: ["fog", "x1"] }, "51");
  const menu = controls(choose).find((c) => c.type === 3);
  if (!menu) throw Error();
  expect(menu.options.map((o) => o.value)).toEqual(["fog", "x1"]);
  expect(cards.decode({ component_type: 3, custom_id: menu.custom_id, values: ["x1"] })).toEqual({
    op: "create",
    game: "x1",
    recruit: true,
  });
  expect(cards.decode({ component_type: 2, custom_id: action(choose, "取消并返回列表") })).toEqual({
    op: "browse",
    page: 1,
  });
});
it("取消选人原位清除确认入口，不留空队、不发送卡片", async () => {
  const h = harness();
  try {
    const choice = await h.choose(["52", "53"]);
    const cancelled = await h.press(103, choice, "og:1:panel");
    expect(h.callbacks.at(-1)).toEqual({ type: 6 });
    expect(h.requests.map((r) => r.op)).toEqual(["friends", "friends", "panel"]);
    expect(h.posts).toHaveLength(0);
    expect(JSON.stringify(cancelled)).not.toMatch(/<@52>|<@53>|确认并在此提及/);
  } finally {
    h.stop();
  }
});
it("非房主只需余位汇总即可区分空位与待回应，不得收到受邀名单", () => {
  const view = cards.render(
    { op: "team", teamId },
    {
      ...state,
      game: "fuse",
      members: 2,
      capacity: 5,
      remaining: 1,
      team: { id: teamId, hostId: "51", memberIds: ["51", "52"], pending: [], revision: 3 },
    },
    "52",
  );
  expect(description(view)).toContain("2 位好友待回应");
  expect(description(view)).toContain("空位  × 1");
  expect(JSON.stringify(view)).not.toMatch(/<@53>|<@54>|邀请好友|解散房间/);
});
it("成员菜单不可交给他人发送，换帖、暗中改目标、频道不可见全部在创建前拒绝", async () => {
  const h = harness({ deny: "53" });
  try {
    const choice = await h.choose(["52", "53"]);
    const send = "og:p:channel:fuse:";
    await h.press(103, choice, send, undefined, "52");
    await h.press(104, choice, send, undefined, "51", "31");
    await h.press(105, { components: choice.components?.slice(1) ?? [] }, send);
    await h.press(106, choice, send);
    expect(h.posts).toHaveLength(0);
    expect(h.requests.map((r) => r.op)).toEqual(["friends", "friends"]);
  } finally {
    h.stop();
  }
});
it.each([true, false])("收件人明确、私信失败 %s，绝不自动转为公开邀请", async (failDM) => {
  const h = harness({ dm: true, failDM });
  try {
    const choice = await h.choose(["52"]);
    const receipt = await h.press(103, choice, "og:p:dm:fuse:");
    expect(h.posts.every((p) => p.path !== "/channels/30/messages")).toBe(true);
    if (failDM) {
      expect(JSON.stringify(receipt)).toContain("未公开发送");
      expect(h.posts).toHaveLength(1);
      return;
    }
    const message = h.posts.find((p) => p.path === "/channels/41/messages")?.body as Message;
    const data = { component_type: 2, custom_id: `og:dm:j:30:52:${"1".repeat(22)}` };
    const dm = {
      application_id: "10",
      type: 3,
      user: { id: "52" },
      channel_id: "41",
      channel: { id: "41", type: 1 },
      data,
      message: { ...message, author: { id: "10" }, id: "50", channel_id: "41" },
    };
    expect(directInvite(dm, "10")).toMatchObject({
      actorId: "52",
      channelId: "30",
      card: { op: "join" },
    });
    expect(directInvite({ ...dm, user: { id: "53" } }, "10")).toBeUndefined();
    expect(directInvite({ ...dm, guild_id: "20" }, "10")).toBeUndefined();
  } finally {
    h.stop();
  }
});

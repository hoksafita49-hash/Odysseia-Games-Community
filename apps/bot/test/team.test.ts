import { afterEach, expect, it, vi } from "vitest";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts, GameRequest } from "../src/live-types.js";
import { targeted } from "../src/target-card.js";

afterEach(() => {
  vi.useRealTimers();
});

const origin = "https://play.example.invalid";
const link = `${origin}/invite#locator=personal`;
const cards = createFriendCards(["x1", "d1", "m1", "m2"], origin);
const teamId = "11111111-2222-4333-8444-000000000000";
const team = { id: teamId, hostId: "51", memberIds: ["51"], pending: [], revision: 1 };
const room = {
  status: "ok",
  online: 0,
  playing: 0,
  waiting: 1,
  members: 1,
  capacity: 2,
  game: "x1",
  team,
  link,
} as const;

function controls(view: ReturnType<typeof cards.render>) {
  return view.components.flatMap((row) => row.components);
}

it.each([
  ["fuse", "炸弹猫", 2, 5],
  ["fog", "骗子酒馆", 4, 4],
] as const)(
  "%s 根据实际人数组队，换端仅恢复本人入口，未装配不签发",
  (game, name, minimum, capacity) => {
    const ports = createFriendCards(["x1", "fuse", "fog"], origin);
    for (let count = 1; count <= capacity; count++) {
      const memberIds = Array.from({ length: count }, (_, i) => String(51 + i));
      const state = {
        ...room,
        game,
        games: [game],
        members: count,
        capacity,
        team: { ...team, memberIds },
      };
      const view = ports.render({ op: "mine" }, state, "51");
      const card = view.embeds[0];
      expect(card?.title).toContain(name);
      expect(card?.description).toContain(`${count}/${capacity} 人`);
      expect(card?.title).toContain(
        count < minimum ? "等待好友" : count < capacity ? "可以开始" : "人员已齐",
      );
      expect(controls(view).some((c) => c.type === 5)).toBe(count < capacity);
      if (game === "fuse") expect(card?.description).toContain("2 人即可开局");
      const hidden = { ...state, games: ["x1"] as const };
      expect(ports.privateLink(hidden)).toBeUndefined();
      expect(JSON.stringify(ports.render({ op: "mine" }, hidden, "51"))).not.toMatch(
        /<@|personal|teamLeave|teamDisband/,
      );
      if (count < minimum) continue;
      const mobile = ports.render({ op: "join" }, state, "52");
      expect(mobile.flags).toBe(64);
      expect(JSON.stringify(mobile)).not.toMatch(/解散房间|邀请好友/);
      const desktop = ports.render(
        { op: "mine" },
        { ...state, link: `${origin}/`, team: { ...state.team, playing: true } },
        "52",
      );
      expect(controls(desktop).filter((c) => c.type === 2 && c.style === 5)).toMatchObject([
        { label: "进入游戏", url: `${origin}/` },
      ]);
      expect(JSON.stringify(desktop)).not.toMatch(/personal|退出组队|解散房间|邀请好友/);
      expect(JSON.stringify(ports.render({ op: "mine" }, state, "99"))).not.toMatch(
        /<@|personal|teamLeave|teamDisband/,
      );
    }
  },
);

it("Discord 先组队，房主可直接选人，人数齐全仍需网页准备", () => {
  const view = cards.render({ op: "create", game: "x1" }, room, "51");
  expect(view.flags).toBe(64);
  expect(view.allowed_mentions.parse).toEqual([]);
  expect(view.embeds[0]?.description).toContain("<@51>");
  expect(view.embeds[0]?.description).not.toContain("再回到这里");
  const selector = controls(view).find((c) => c.type === 5);
  if (!selector) throw Error("缺少好友选择器");
  expect(
    cards.decode({ component_type: 5, custom_id: selector.custom_id, values: ["52"] }),
  ).toEqual({ op: "invite", teamId, game: "x1", targetId: "52" });
  for (const [op, label] of [
    ["team", "刷新"],
    ["teamLeave", "退出组队"],
    ["teamDisband", "解散房间"],
  ]) {
    const button = controls(view).find((c) => c.type === 2 && c.label === label);
    if (!button || !("custom_id" in button)) throw Error("缺少队伍操作");
    expect(cards.decode({ component_type: 2, custom_id: button.custom_id })).toEqual(
      op === "teamDisband" ? { op: "team", view: "disband", teamId } : { op, teamId },
    );
  }
  const joined = cards.render(
    { op: "join" },
    { ...room, members: 2, team: { ...team, memberIds: ["51", "52"], revision: 2 } },
    "52",
  );
  expect(JSON.stringify(joined)).toContain("人员已齐");
  expect(JSON.stringify(joined)).toContain("准备");
  expect(JSON.stringify(joined)).not.toMatch(/解散房间|邀请好友/);
  expect(controls(joined)).toContainEqual(
    expect.objectContaining({ label: "进入游戏", style: 5, url: link }),
  );
});

it("队伍名单和个人按钮只交给本人，已开局不再退队或解散", () => {
  for (const op of ["publish", "panel", "rules", "help", "invite"]) {
    expect(JSON.stringify(cards.render({ op }, room, "51"))).not.toMatch(/<@|personal|11111111-/);
  }
  expect(JSON.stringify(cards.render({ op: "mine" }, room, "53"))).not.toMatch(
    /<@|personal|11111111-/,
  );
  const playing = cards.render({ op: "mine" }, { ...room, team: { ...team, playing: true } }, "51");
  expect(JSON.stringify(playing)).not.toMatch(/退出组队|解散房间|邀请好友/);
  expect(JSON.stringify(playing)).toContain("进入游戏");
});

it("对局暂不展示名册时原席本人可以直接返回，个人入口不透出其他信息", () => {
  const hidden = {
    online: 4,
    waiting: 0,
    playing: 1,
    status: "ok",
    game: "m1",
    games: ["m1"],
    teamId,
    capacity: 4,
    members: 4,
    link: `${origin}/`,
  } as const;
  for (const op of ["mine", "team", "enter"] as const) {
    const view = cards.render({ op, teamId }, hidden, "51");
    expect(view.flags).toBe(64);
    expect(controls(view)).toEqual([
      expect.objectContaining({ label: "返回原桌", style: 5, url: `${origin}/` }),
    ]);
    expect(JSON.stringify(view)).not.toMatch(/<@|11111111-|组队已更新|[0-9]人/);
  }
  for (const result of [
    { ...hidden, link },
    { ...hidden, siteClosed: true },
    { ...hidden, status: "forbidden" },
    { ...hidden, games: [] },
  ] as const)
    expect(JSON.stringify(cards.render({ op: "mine" }, result, "51"))).not.toContain(origin);
  expect(JSON.stringify(cards.render({ op: "mine" }, hidden))).not.toContain(origin);
  expect(
    JSON.stringify(cards.render({ op: "team", teamId: teamId.replace("1", "2") }, hidden, "51")),
  ).not.toContain(origin);
  expect(JSON.stringify(cards.render({ op: "create", game: "m1" }, hidden, "51"))).not.toContain(
    origin,
  );
});

it("等待回应的邀请不占名额，排除非法成员信息和过期控件", () => {
  const pending = [{ id: "52", expiresAt: 2_000_000_000 }];
  const view = cards.render({ op: "team", teamId }, { ...room, team: { ...team, pending } }, "51");
  expect(view.embeds[0]?.description).toContain("1/2");
  expect(view.embeds[0]?.description).toContain("<t:2000000000:R>");
  expect(controls(view).some((c) => c.type === 5)).toBe(true);
  for (const malformed of [
    { ...team, hostId: "@everyone" },
    { ...team, memberIds: ["51", "51"] },
    { ...team, pending: [{ id: "@here", expiresAt: 1 }] },
  ]) {
    expect(
      JSON.stringify(cards.render({ op: "team", teamId }, { ...room, team: malformed }, "51")),
    ).not.toMatch(/<@|personal|11111111-|@here|@everyone/);
  }
  expect(cards.decode({ component_type: 2, custom_id: "og:team:teamDisband:bad" })).toBeUndefined();
});

function fixture(readTeam?: () => FriendResult, slowEdit?: number) {
  const stop = new AbortController();
  const tasks: Promise<unknown>[] = [];
  const requests: GameRequest[] = [];
  const writes: { path: string; body: unknown }[] = [];
  let edits = 0;
  let host = true;
  let joined = false;
  let revision = 1;
  let pending = 0;
  const clock = () => Math.floor(Date.now() / 1000);
  const snapshot = (actor: string): FriendResult => ({
    ...room,
    link: `${origin}/invite#locator=only-${actor}`,
    members: joined ? 2 : 1,
    team: {
      ...team,
      memberIds: joined ? ["51", "52"] : ["51"],
      revision,
      pending: pending > clock() ? [{ id: "52", expiresAt: pending }] : [],
    },
  });
  const ports: BotPorts<FriendResult> = {
    ...cards,
    origin,
    panelDirectory: process.cwd(),
    applicationId: "10",
    guildId: "20",
    allowsGuild: (id) => id === "20",
    authorize: (request) => request.roleIds.includes("60") && request.channelId === "30",
    game: {
      async request(request) {
        requests.push(request);
        if (request.op === "invite") {
          pending = clock() + 300;
          return {
            status: "invited",
            teamId,
            game: "x1",
            inviteId: "ref",
            expiresAt: pending,
            online: 0,
            waiting: 1,
            playing: 0,
          };
        }
        if (request.op === "teamLeave" || request.op === "teamDisband") {
          revision++;
          joined = false;
          return { status: "ok", teamId, online: 0, waiting: 1, playing: 0 };
        }
        return readTeam?.() ?? snapshot(request.actorId);
      },
    },
    cards: {
      reference: (result) => result.inviteId,
      async request(req) {
        if (req.actorId !== "52" || req.inviteRef !== "ref") return { kind: "unavailable" };
        pending = 0;
        if (req.op === "decline") return { kind: "declined", teamId };
        joined = true;
        revision++;
        return { kind: "join", result: snapshot(req.actorId) };
      },
    },
  };
  const route = liveInteractions(
    ports,
    async (method, path, body) => {
      if (method === "GET") {
        if (path === "/guilds/20/members/51")
          return { user: { id: "51" }, roles: host ? ["60"] : [] };
        if (/^\/channels\/30\/permissions\/member\/5[12]$/.test(path))
          return { permissions: "1024" };
        throw Error("未授权的查询");
      }
      writes.push({ path, body });
      if (method === "PATCH" && ++edits === slowEdit)
        await new Promise((resolve) => setTimeout(resolve, 1_100));
      return {};
    },
    new Map([["游戏", "100"]]),
    stop.signal,
    (t) => tasks.push(t),
  );
  const drain = async () => {
    while (tasks.length) await Promise.all(tasks.splice(0));
  };
  const latest = (i: number) =>
    writes.filter((c) => c.path === `/webhooks/10/example${i}/messages/@original`);
  const show = (i: number) => JSON.stringify(latest(i).at(-1)?.body);
  const component = async (i: number, actor: string, customId: string, privateOwner?: string) => {
    const card = customId.startsWith("og:target:")
      ? targeted("52", "ref", "好友邀请", "500")
      : undefined;
    const userSelect = customId.startsWith("og:team:invite:");
    const type = userSelect ? 5 : 2;
    await route({
      application_id: "10",
      guild_id: "20",
      channel_id: "30",
      channel: { id: "30", type: 0 },
      id: String(1000 + i),
      token: `example${i}`,
      type: 3,
      member: { user: { id: actor }, roles: ["60"], permissions: "1024" },
      message: {
        id: "40",
        channel_id: "30",
        author: { id: "10" },
        flags: privateOwner ? 64 : 0,
        interaction_metadata: { user: { id: privateOwner } },
        components: [{ type: 1, components: [{ type, custom_id: customId }] }],
        ...card,
      },
      data: {
        custom_id: customId,
        component_type: type,
        ...(userSelect
          ? {
              values: ["52"],
              resolved: { users: { "52": { id: "52" } }, members: { "52": { roles: ["60"] } } },
            }
          : {}),
      },
    });
    await drain();
  };
  const create = () => component(1, "51", "og:1:create:x1", "51");
  const invite = () => component(2, "51", `og:team:invite:${teamId}:x1`, "51");
  const accept = () => component(3, "52", "og:target:1:join:ref");
  return {
    create,
    invite,
    accept,
    component,
    drain,
    show,
    latest,
    writes,
    requests,
    stop,
    revoke: () => {
      host = false;
    },
  };
}

it("接受与退队原位更新两人面板，只发本人入口，绝不写回公开邀请", async () => {
  const f = fixture();
  try {
    await f.create();
    expect(f.show(1)).toContain("等待好友");
    await f.invite();
    expect(f.show(1)).toContain("等待回应");
    expect(f.show(2)).toContain("在此公开邀请");
    expect(f.show(2)).not.toContain("locator");
    await f.accept();
    expect(f.show(1)).toContain("人员已齐");
    expect(f.show(1)).toContain("only-51");
    expect(f.show(1)).not.toContain("only-52");
    expect(f.show(3)).toContain("人员已齐");
    expect(f.show(3)).toContain("only-52");
    expect(f.show(3)).not.toMatch(/only-51|解散房间/);
    await f.component(4, "52", `og:team:teamLeave:${teamId}`, "52");
    expect(f.writes.find((c) => c.path === "/interactions/1004/example4/callback")?.body).toEqual({
      type: 6,
    });
    expect(f.show(4)).toContain("已退出组队");
    expect(f.show(1)).toContain("等待好友");
    expect(f.show(1)).not.toContain("<@52>");
    expect(f.writes.every((c) => !c.path.startsWith("/channels/"))).toBe(true);
    expect(JSON.stringify(f.requests)).not.toMatch(/roles|token|example|locator/);
  } finally {
    f.stop.abort();
  }
});

it("退出、解散只从操作者私密卡片发起，跨人、公开转贴和旧发送均不能代操作", async () => {
  const f = fixture();
  try {
    const disband = `og:team:teamDisband:${teamId}`;
    await f.component(1, "52", disband, "51");
    await f.component(2, "51", disband);
    expect(f.requests).toEqual([]);
    await f.component(3, "51", disband, "51");
    await f.component(3, "51", disband, "51");
    expect(f.show(3)).toContain("确认解散");
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]).toMatchObject({ teamId, op: "team", actorId: "51" });
    expect(f.requests[0]).not.toHaveProperty("view");
    await f.component(4, "51", `og:p:confirm:${teamId}`, "51");
    await f.component(4, "51", `og:p:confirm:${teamId}`, "51");
    expect(f.show(4)).toContain("房间已解散");
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]).toMatchObject({ teamId, op: "teamDisband", actorId: "51" });
  } finally {
    f.stop.abort();
  }
});

it("快速重复刷新保留原面板和控件，接受邀请仅刷新最近的本人消息", async () => {
  const f = fixture();
  try {
    await f.create();
    await f.invite();
    const action = `og:team:team:${teamId}`;
    await f.component(4, "51", action, "51");
    await f.component(5, "51", action, "51");
    expect(
      f.writes.find((w) => w.path === "/interactions/1005/example5/callback")?.body,
    ).toMatchObject({ type: 4, data: { flags: 64 } });
    expect(f.latest(5)).toHaveLength(0);
    const before = f.latest(1).length;
    await f.accept();
    expect(f.latest(1)).toHaveLength(before);
    expect(f.show(4)).toContain("人员已齐");
    expect(f.show(4)).toContain("only-51");
  } finally {
    f.stop.abort();
  }
});

// 房间按毫秒释放名额，给 Discord 的到期时间只保留整数秒。
function publicRoom(reservedUntil: number, recruitUntil: number): FriendResult {
  const held = reservedUntil > Date.now();
  const recruiting = recruitUntil > Date.now();
  return {
    ...room,
    features: ["friends", "public", "mixed", "recruit"],
    remaining: held ? 0 : 1,
    team: {
      ...team,
      mode: held ? "mixed" : "public",
      publicSlots: held ? 0 : 1,
      pending: held ? [{ id: "52", expiresAt: Math.floor(reservedUntil / 1000) }] : [],
      recruiting,
      ...(recruiting ? { recruitUntil: Math.floor(recruitUntil / 1000) } : {}),
    },
  };
}

it.each([
  ["预留", 300_000, 0],
  ["招募", 0, 600_000],
  ["预留与招募同秒", 299_999, 300_000],
] as const)("%s到期秒结束后只重读一次，房主恢复公开招人", async (_, reserved, recruit) => {
  const now = 1_900_000_000_999;
  vi.useFakeTimers({ now });
  const f = fixture(() => publicRoom(now + reserved, now + recruit));
  try {
    await f.component(1, "51", `og:team:team:${teamId}`, "51");
    expect(f.show(1)).not.toContain("公开招人");
    await vi.advanceTimersByTimeAsync(Math.max(reserved, recruit));
    await f.drain();
    expect(f.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await f.drain();
    expect(f.show(1)).toContain("公开招人");
    expect(f.show(1)).not.toMatch(/正在招募|等待回应|<@52>/);
    await vi.advanceTimersByTimeAsync(900_000);
    await f.drain();
    expect(f.requests.map((r) => r.op)).toEqual(["team", "team"]);
    expect(f.latest(1)).toHaveLength(2);
  } finally {
    f.stop.abort();
  }
});

it("混合房预留先到期，保留招募至下一次到期再恢复公开招人", async () => {
  const now = 1_900_000_000_999;
  vi.useFakeTimers({ now });
  const f = fixture(() => publicRoom(now + 300_000, now + 600_000));
  try {
    await f.component(1, "51", `og:team:team:${teamId}`, "51");
    expect(f.show(1)).toContain("等待回应");
    await vi.advanceTimersByTimeAsync(300_001);
    await f.drain();
    expect(f.show(1)).toContain("公开空位 1");
    expect(f.show(1)).toContain("正在招募");
    expect(f.show(1)).not.toContain("公开招人");
    await vi.advanceTimersByTimeAsync(300_000);
    await f.drain();
    expect(f.show(1)).toContain("公开招人");
    expect(f.requests.map((r) => r.op)).toEqual(["team", "team", "team"]);
  } finally {
    f.stop.abort();
  }
});

it.each([
  ["首次绑定", 1, 0],
  ["预留释放后的编辑", 2, 1_000],
] as const)("%s等候回执时招募过期，回执到达后只补读一次", async (_, edit, elapsed) => {
  const now = 1_900_000_000_000;
  vi.useFakeTimers({ now });
  const f = fixture(() => publicRoom(now + elapsed - 1, now + elapsed + 999), edit);
  try {
    const opening = f.component(1, "51", `og:team:team:${teamId}`, "51");
    await vi.advanceTimersByTimeAsync(elapsed + 1_099);
    expect(f.show(1)).toContain("正在招募");
    expect(f.requests).toHaveLength(edit);
    await vi.advanceTimersByTimeAsync(2);
    await opening;
    await f.drain();
    expect(f.show(1)).toContain("公开招人");
    expect(f.show(1)).not.toContain("正在招募");
    await vi.advanceTimersByTimeAsync(900_000);
    await f.drain();
    expect(f.requests).toHaveLength(edit + 1);
    expect(f.latest(1)).toHaveLength(edit + 1);
  } finally {
    f.stop.abort();
  }
});

it("补读仍返回同秒过期预留时不轮询，更晚的招募到期照常刷新", async () => {
  const now = 1_900_000_000_000;
  vi.useFakeTimers({ now });
  const read = () => publicRoom(now + 999, now + 3_999);
  const stale = read();
  let reads = 0;
  const f = fixture(() => (++reads <= 2 ? stale : read()), 1);
  try {
    const opening = f.component(1, "51", `og:team:team:${teamId}`, "51");
    await vi.advanceTimersByTimeAsync(3_999);
    await opening;
    await f.drain();
    expect(f.requests).toHaveLength(2);
    expect(f.show(1)).toContain("正在招募");
    await vi.advanceTimersByTimeAsync(1);
    await f.drain();
    expect(f.requests).toHaveLength(3);
    expect(f.show(1)).toContain("公开招人");
  } finally {
    f.stop.abort();
  }
});

it.each(["拒绝", "到期", "撤组", "停机", "编辑凭据到期"])(
  "组队面板按事件刷新，%s 后不持续轮询",
  async (reason) => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      await f.create();
      await f.invite();
      const before = f.latest(1).length;
      if (reason === "拒绝") await f.component(3, "52", "og:target:1:decline:ref");
      if (reason === "撤组") {
        f.revoke();
        await f.accept();
      }
      if (reason === "停机") f.stop.abort();
      await vi.advanceTimersByTimeAsync(302000);
      await f.drain();
      expect(f.latest(1)).toHaveLength(reason === "停机" ? before : before + 1);
      if (reason !== "停机") expect(f.show(1)).not.toMatch(/等待回应|<@52>/);
      if (reason === "撤组") expect(f.show(1)).not.toMatch(/only-|邀请好友/);
      const count = f.latest(1).length;
      await vi.advanceTimersByTimeAsync(1_000_000);
      if (reason === "编辑凭据到期") await f.accept();
      expect(f.latest(1)).toHaveLength(count);
    } finally {
      f.stop.abort();
    }
  },
);

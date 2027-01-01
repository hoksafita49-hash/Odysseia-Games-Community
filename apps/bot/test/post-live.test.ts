import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allowsGuild } from "../src/access.js";
import { areaInteractions } from "../src/area-interactions.js";
import { areaStore } from "../src/area-store.js";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import { type Rest, record } from "../src/discord-rest.js";
import { liveInteractions } from "../src/live-interactions.js";
import type { BotPorts } from "../src/live-types.js";
import { postInteractions } from "../src/post-interactions.js";

vi.mock("../src/config/authorization.js", () => ({
  authorization: {
    guildId: "20",
    developerId: "50",
    playerRoleIds: ["60"],
    managerRoleIds: ["61"],
  },
}));

const forum = { guild_id: "20", id: "31", name: "交流区", type: 15 };
const topic = {
  guild_id: "20",
  id: "30",
  name: "周末棋局",
  type: 11,
  parent_id: "31",
  owner_id: "51",
};
const owner = { user: { id: "51" }, roles: ["60"], permissions: "1024" };
const reader = { ...owner, user: { id: "52" } };
const manager = { ...owner, user: { id: "53" }, roles: ["61"] };
const ids = new Map([
  ["游戏", "80"],
  ["游戏管理", "81"],
]);
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bot-post-"));
  vi.stubGlobal("fetch", () => {
    throw Error("离线测试禁止外联");
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const name of await readdir(directory)) {
    if (
      ["10-20.areas.json", "10-20.areas.json.tmp", "mystery.json", "game-access.json"].includes(
        name,
      )
    )
      await unlink(join(directory, name));
  }
  await rmdir(directory);
});

function fixture(type = 11, controls = false) {
  const data = new Map<string, unknown>([
    ["/channels/30", { ...topic }],
    ["/channels/31", { ...forum }],
  ]);
  const rest = vi.fn<Rest>(async (method, path) => {
    if (method === "GET" && data.has(path)) return structuredClone(data.get(path));
    if (method === "POST" && path.startsWith("/interactions/")) return;
    if (method === "PATCH" && path.startsWith("/webhooks/")) return {};
    throw Error("未预期的 Discord 请求");
  });
  const areas = areaStore(directory, "10", "20");
  const origin = "https://play.example.org";
  const request = vi.fn<BotPorts<FriendResult>["game"]["request"]>(async () => ({
    status: "ok",
    games: ["x1"],
    online: 1,
    waiting: 0,
    playing: 0,
  }));
  const ports: BotPorts<FriendResult> = {
    applicationId: "10",
    guildId: "20",
    origin,
    allowsGuild,
    panelDirectory: directory,
    ...(controls ? { tableAreas: areas } : {}),
    ...createFriendCards(["x1"], origin),
    game: { request },
    authorize: areas.authorize,
    postArea: postInteractions(areas),
    manageArea: areaInteractions(areas, request),
  };
  const stop = new AbortController();
  const route = liveInteractions(ports, rest, ids, stop.signal);
  let sequence = 700;
  async function send(member: typeof owner, interaction: object) {
    const id = String(++sequence);
    const token = `case-${id}`;
    const start = rest.mock.calls.length;
    await route({
      guild_id: "20",
      application_id: "10",
      channel_id: "30",
      channel: { ...topic, type },
      id,
      token,
      member,
      ...interaction,
    });
    const writes = rest.mock.calls.slice(start).filter(([method]) => method !== "GET");
    expect(writes).toEqual([
      ["POST", `/interactions/${id}/${token}/callback`, { type: 5, data: { flags: 64 } }],
      [
        "PATCH",
        `/webhooks/10/${token}/messages/@original`,
        expect.objectContaining({ allowed_mentions: { parse: [] } }),
      ],
    ]);
    const body = writes[1]?.[2];
    if (!record(body)) throw Error("未收到私密回复");
    return body;
  }
  function command(name: string, member = owner) {
    return send(member, {
      type: 2,
      data: { guild_id: "20", id: "80", type: 1, name: "游戏", options: [{ type: 1, name }] },
    });
  }
  function manage(name: string, target: string) {
    return send(manager, {
      type: 2,
      data: {
        guild_id: "20",
        id: "81",
        type: 1,
        name: "游戏管理",
        options: [
          {
            type: 2,
            name: "区域",
            options: [{ type: 1, name, options: [{ name: "id", type: 3, value: target }] }],
          },
        ],
      },
    });
  }
  function click(reply: Record<string, unknown>, member = owner) {
    const { components } = reply;
    if (
      !Array.isArray(components) ||
      !record(components[0]) ||
      !Array.isArray(components[0].components)
    )
      throw Error("缺少按钮行");
    const button: unknown = components[0].components[0];
    if (
      !record(button) ||
      button.label !== "开启本帖游戏" ||
      button.type !== 2 ||
      typeof button.custom_id !== "string"
    )
      throw Error("缺少开启本帖游戏按钮");
    return send(member, {
      type: 3,
      data: { component_type: 2, custom_id: button.custom_id },
      message: {
        id: "91",
        channel_id: "30",
        author: { id: "10" },
        flags: 64,
        components,
        interaction_metadata: { user: owner.user },
      },
    });
  }
  return { areas, command, manage, click, data, rest, request, stop };
}
it("原区域排除仅向私有房间端传递已核准的目标，未知位置不触发清理", async () => {
  const f = fixture(11, true);
  try {
    await f.manage("排除", "36");
    expect(f.request).not.toHaveBeenCalled();
    const reply = await f.manage("排除", "31");
    expect(reply).not.toHaveProperty("closedArea");
    expect(f.request.mock.calls.map(([v]) => [v.op, v.channelId])).toEqual([
      ["releaseClosed", "31"],
    ]);
  } finally {
    f.stop.abort();
  }
});

it("旧按钮仍核对上级禁用，原自助关闭按实际操作者和交互号重新检查关闭范围", async () => {
  const f = fixture(11, true);
  try {
    const button = await f.command("开放状态");
    await writeFile(
      join(directory, "game-access.json"),
      JSON.stringify({ areas: { "31": { manager: { table: false } } }, cooldowns: {} }),
    );
    expect(JSON.stringify(await f.click(button))).toContain("管理组");
    expect(f.areas.allowed("30", "31")).toBe(false);
    await unlink(join(directory, "game-access.json"));
    await fixture().command("自助开启");
    expect(f.areas.allowed("30", "31")).toBe(true);
    await f.command("自助关闭");
    expect(f.request.mock.calls[0]?.[0]).toMatchObject({
      actorId: "51",
      interactionId: "703",
      channelId: "30",
      op: "releaseClosed",
    });
  } finally {
    f.stop.abort();
  }
});
it.each([11, 12])(
  "旧文字频道授权在类型 %i 的子区首次交互核实后继续生效，保留其它记录",
  async (type) => {
    const f = fixture(type);
    await writeFile(
      join(directory, "10-20.areas.json"),
      JSON.stringify({
        applicationId: "10",
        guildId: "20",
        allowedIds: ["31", "33"],
        excludedIds: ["35"],
      }),
    );
    f.data.set("/channels/31", { ...forum, type: 0 });
    f.data.set("/channels/30", { ...topic, type });
    await f.command("面板");
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(await fixture().areas.read()).toEqual({
      guildId: "20",
      allowedIds: ["33"],
      excludedIds: ["35"],
      textIds: ["31"],
    });
    expect(f.areas.allowed("30", "31")).toBe(true);
    expect(f.areas.allowed("35", "31")).toBe(false);
  },
);
it("默认关闭只提示帖主开启本帖，无需公开发面板，重建路由仍能进游戏，关闭后阻止新组局", async () => {
  const f = fixture();
  const reply = await f.command("面板");
  expect(JSON.stringify(reply)).toContain("默认关闭");
  expect(await readdir(directory)).toEqual([]);
  expect(JSON.stringify(await f.click(reply))).toContain("帖主自助开启");
  expect(f.request).not.toHaveBeenCalled();
  const g = fixture();
  expect(g.areas.allowed("30", "31")).toBe(true);
  expect(g.areas.allowed("32", "31")).toBe(false);
  expect(JSON.stringify(await g.command("面板", reader))).toContain("中国象棋");
  expect(g.request).toHaveBeenCalledTimes(1);
  expect(g.request.mock.calls[0]?.[0]).toMatchObject({
    op: "panel",
    actorId: "52",
    guildId: "20",
    channelId: "30",
    parentId: "31",
  });
  expect(JSON.stringify(await g.command("自助关闭"))).toContain("进行中的对局");
  expect(f.areas.allowed("30", "31")).toBe(false);
  expect(JSON.stringify(await g.command("创建", reader))).toContain("默认关闭");
  expect(g.request).toHaveBeenCalledTimes(1);
});

it("普通成员能看状态，不能开启或关闭，帖主可用三项原生命令控制本帖", async () => {
  const f = fixture();
  const reply = JSON.stringify(await f.command("开放状态", reader));
  expect(reply).toContain("默认关闭");
  expect(reply).not.toContain("开启本帖游戏");
  expect(JSON.stringify(await f.command("自助开启", reader))).toContain("只有当前帖主");
  expect(await readdir(directory)).toEqual([]);
  expect(JSON.stringify(await f.command("自助开启"))).toContain("帖主自助开启");
  expect(JSON.stringify(await f.command("自助关闭", reader))).toContain("只有当前帖主");
  expect(JSON.stringify(await f.command("开放状态"))).toContain("帖主自助开启");
  expect((await f.areas.read()).ownerIds).toEqual(["30"]);
  expect(f.request).not.toHaveBeenCalled();
});

it("按下开启按钮时重新核对帖主和本次交互的玩家身份，旧卡片不能代替新资格", async () => {
  const f = fixture();
  const reply = await f.command("开放状态");
  f.data.set("/channels/30", { ...topic, owner_id: reader.user.id });
  expect(JSON.stringify(await f.click(reply))).toContain("只有当前帖主");
  expect(
    f.rest.mock.calls.filter(([method, path]) => method === "GET" && path === "/channels/30"),
  ).toHaveLength(2);
  expect(JSON.stringify(await fixture().click(reply, { ...owner, roles: [] }))).toContain(
    "玩家身份组",
  );
  const hidden = fixture();
  expect(JSON.stringify(await hidden.click(reply, { ...owner, permissions: "0" }))).toContain(
    "暂时无法使用",
  );
  expect(hidden.rest.mock.calls.some(([method]) => method === "GET")).toBe(false);
  expect(await readdir(directory)).toEqual([]);
});

it("普通成员的查看资格只允许查状态，没有玩家身份组不发操作按钮也不能改设置", async () => {
  const f = fixture();
  const member = { ...owner, roles: [] };
  const info = await f.command("开放状态", member);
  expect(JSON.stringify(info)).toContain("默认关闭");
  expect(info.components).toEqual([]);
  expect(JSON.stringify(await f.command("自助开启", member))).toContain("玩家身份组");
  expect(await readdir(directory)).toEqual([]);
  expect(f.request).not.toHaveBeenCalled();
});

it.each([11, 12])("普通文字子区 %i 只允许创建者自助开放，不能解除父级排除", async (type) => {
  const f = fixture(type);
  f.data.set("/channels/30", { ...topic, type });
  f.data.set("/channels/31", { ...forum, type: 0 });
  expect(JSON.stringify(await f.command("自助开启", reader))).toContain("只有当前");
  expect(await readdir(directory)).toEqual([]);
  await f.command("自助开启");
  expect(f.areas.allowed("30", "31")).toBe(true);
  expect(f.areas.allowed("32", "31")).toBe(false);
  await f.command("自助关闭");
  expect(f.areas.allowed("30", "31")).toBe(false);
  await f.manage("排除", "31");
  await f.command("自助开启");
  expect(f.areas.allowed("30", "31")).toBe(false);
  expect(f.request).not.toHaveBeenCalled();
});

it.each(["30", "31"])("管理排除 %s 优先于此前的私密按钮和后续自助指令", async (target) => {
  const f = fixture();
  const reply = await f.command("开放状态");
  await f.manage("排除", target);
  expect((await f.areas.read()).excludedIds).toEqual([target]);
  const reason = target === "30" ? "排除本帖" : "排除整个论坛";
  expect(JSON.stringify(await f.click(reply))).toContain(reason);
  expect(JSON.stringify(await fixture().command("自助开启"))).toContain(reason);
  expect(f.areas.allowed("30", "31")).toBe(false);
  expect(await f.areas.read()).toEqual({ guildId: "20", allowedIds: [], excludedIds: [target] });
});

it("管理组直接授权帖子后，帖主不能撤掉授权，单帖排除也无法自行解除", async () => {
  const f = fixture();
  await f.command("自助开启");
  await f.manage("授权", "30");
  expect(JSON.stringify(await f.command("自助关闭"))).toContain("管理组直接授权");
  expect(await fixture().areas.read()).toEqual({
    guildId: "20",
    allowedIds: ["30"],
    excludedIds: [],
  });
  await f.manage("排除", "30");
  expect(JSON.stringify(await fixture().command("自助开启"))).toContain("管理组已排除本帖");
  expect(f.areas.allowed("30", "31")).toBe(false);
});
it("仅查询不要求玩家身份组，普通成员在未开放的帖子得到联系帖主的提示", async () => {
  const f = fixture();
  expect(JSON.stringify(await f.command("开放状态", { ...reader, roles: [] }))).toContain(
    "默认关闭",
  );
  const text = JSON.stringify(await f.command("创建", reader));
  expect(text).toContain("请联系帖主");
  expect(text).not.toContain("开启本帖游戏");
  expect(await readdir(directory)).toEqual([]);
});
it("普通论坛授权不替代帖主决定，全论坛开启仅能由管理覆盖，帖主不可关闭", async () => {
  const f = fixture();
  await f.manage("授权", "31");
  expect(f.areas.allowed("30", "31")).toBe(false);
  await f.manage("全论坛开启", "31");
  expect(JSON.stringify(await f.command("自助关闭"))).toContain("管理组全论坛开启");
  expect((await f.areas.read()).forumIds).toEqual(["31"]);
  expect(f.areas.allowed("30", "31")).toBe(true);
  expect(f.areas.allowed("32", "31")).toBe(true);
});

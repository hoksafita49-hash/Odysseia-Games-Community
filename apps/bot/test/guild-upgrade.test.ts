import { expect, it, vi } from "vitest";
import { type Rest, record } from "../src/discord-rest.js";
import { guildCommands, postCommand, slash } from "../src/guild-commands.js";

const path = "/applications/10/guilds/20/commands";
const ids = new Map([
  ["游戏", "30"],
  ["游戏管理", "31"],
]);
const actions = [
  ["自助开启", "open"],
  ["自助关闭", "close"],
  ["开放状态", "status"],
] as const;

function sub(name: string, description: string) {
  return { type: 1, name, description };
}

function fixture() {
  const parent = { type: 1, guild_id: "20", application_id: "10" };
  const game = {
    ...parent,
    id: "30",
    name: "游戏",
    description: "打开游戏大厅或使用免费私人房间",
    options: [
      sub("面板", "打开游戏大厅"),
      sub("创建", "选择游戏并创建免费私人房间"),
      sub("加入", "查看可接受的邀请"),
      sub("邀请", "选择要邀请的好友"),
      sub("我的房间", "查看或返回自己的房间"),
      sub("帮助", "查看游戏指南"),
    ],
  };
  const arg = {
    type: 3,
    name: "id",
    description: "本服文字频道、论坛、帖子或子区的 Discord ID",
    required: true,
  };
  const byId = (name: string, description: string) => ({
    ...sub(name, description),
    options: [arg],
  });
  const region = {
    type: 2,
    name: "区域",
    description: "管理本服允许使用游戏的区域",
    options: [
      byId("授权", "允许在指定区域使用游戏"),
      byId("移除", "移除指定区域的本级记录，按上级规则判断"),
      byId("排除", "禁止在指定区域使用游戏，优先于授权"),
      byId("查询", "查看指定区域的记录及实际生效状态"),
      sub("列表", "查看本服已授权或排除的区域"),
    ],
  };
  const admin = {
    ...parent,
    id: "31",
    name: "游戏管理",
    description: "管理本服游戏面板",
    options: [
      sub("面板", "查看本服管理面板"),
      sub("发布面板", "在当前位置发布或刷新游戏面板"),
      region,
    ],
  };
  const rows: Record<string, unknown>[] = [game, admin];
  const rest = vi.fn<Rest>(async (method, url, body) => {
    if (method === "GET" && url === path) return structuredClone(rows);
    if (
      method === "POST" &&
      record(body) &&
      (body.name === "神秘小游戏" || body.name === "游戏设置" || body.name === "全服游戏管理")
    ) {
      const mini = {
        ...parent,
        ...body,
        id: body.name === "游戏设置" ? "33" : body.name === "全服游戏管理" ? "34" : "32",
      };
      rows.push(mini);
      return structuredClone(mini);
    }
    const row = rows.find((r) => url === `${path}/${r.id}`);
    if (!row || method !== "PATCH" || !record(body)) throw Error("禁止额外写入");
    expect(Object.keys(body)).toEqual(
      row.name === "游戏" ? ["name", "options"] : ["description", "options"],
    );
    return structuredClone(Object.assign(row, body));
  });
  return {
    game,
    admin,
    region,
    rest,
    run: (register = false) => guildCommands(rest, "10", "20", register),
  };
}

it("帖子三项只识别本服玩家指令的单个无参子项，不进入游戏动作", () => {
  for (const [name, op] of actions) {
    const item = { name, type: 1 };
    const data = { type: 1, name: "游戏", id: "30", options: [item] };
    expect(postCommand(data, ids)).toBe(op);
    expect(postCommand({ ...data, options: [{ ...item, options: [] }] }, ids)).toBe(op);
    expect(slash(data, ids)).toBeUndefined();
    for (const change of [
      { id: "31" },
      { id: 30 },
      { name: "游戏管理", id: "31" },
      { type: 2 },
      { options: [item, item] },
      { options: [{ ...item, type: 2 }] },
      { options: [{ ...item, value: "30" }] },
      { options: [{ ...item, options: [{ name: "id", type: 3, value: "40" }] }] },
      { options: [sub("面板", "打开游戏大厅")] },
    ])
      expect(postCommand({ ...data, ...change }, ids)).toBeUndefined();
  }
});

it.each(["两条旧版", "仅玩家旧版", "仅管理旧版"])(
  "%s 可只读启动，显式注册只修订旧项再严格回读",
  async (which) => {
    const f = fixture();
    const game = structuredClone(f.game);
    const admin = structuredClone(f.admin);
    if (which !== "两条旧版") {
      await f.run(true);
      if (which === "仅玩家旧版") Object.assign(f.game, game);
      else Object.assign(f.admin, admin);
      f.rest.mockClear();
    }
    const next = new Map([
      ["桌游", "30"],
      ["游戏管理", "31"],
      ["神秘小游戏", "32"],
      ["游戏设置", "33"],
      ["全服游戏管理", "34"],
    ]);
    expect(await f.run()).toEqual(
      which === "两条旧版"
        ? ids
        : which === "仅玩家旧版"
          ? new Map([...ids, ["神秘小游戏", "32"], ["游戏设置", "33"], ["全服游戏管理", "34"]])
          : next,
    );
    expect(f.rest.mock.calls).toEqual([["GET", path]]);
    f.rest.mockClear();
    expect(await f.run(true)).toEqual(next);
    const changed = which === "两条旧版" ? ["30", "31"] : [which === "仅玩家旧版" ? "30" : "31"];
    expect(f.rest.mock.calls.map(([method, url]) => [method, url])).toEqual([
      ["GET", path],
      ...changed.map((id) => ["PATCH", `${path}/${id}`]),
      ...(which === "两条旧版"
        ? [
            ["POST", path],
            ["POST", path],
            ["POST", path],
          ]
        : []),
      ["GET", path],
    ]);
    expect(f.game.options.slice(0, 6)).toEqual(game.options);
    expect(f.game.options).toEqual(game.options);
    expect(f.game.name).toBe("桌游");
    expect(f.admin.options.map((o) => o.name)).toEqual(["设置", "关闭", "开启", "查看"]);
    f.rest.mockClear();
    expect(await f.run(true)).toEqual(next);
    expect(f.rest.mock.calls).toEqual([["GET", path]]);
  },
);

it("任一旧指令子项变化或非整组升级都在写入前停止", async () => {
  for (const change of ["游戏", "管理", "部分子项"]) {
    const f = fixture();
    if (change === "游戏") f.game.options.pop();
    else if (change === "管理") f.region.options.reverse();
    else f.game.options.push(sub("自助开启", "未核准的动作"));
    await expect(f.run()).rejects.toMatchObject({ code: "BOT_CONFIG" });
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls).toEqual([
      ["GET", path],
      ["GET", path],
    ]);
  }
});

it("写入回执正确但回读仍为任一旧结构则停止，不能用启动兼容放行", async () => {
  for (const name of ids.keys()) {
    const f = fixture();
    const row = name === "游戏" ? f.game : f.admin;
    const old = structuredClone(row);
    const send = f.rest.getMockImplementation();
    if (!send) throw Error();
    f.rest.mockImplementation(async (method, url, body) => {
      const result = await send(method, url, body);
      if (method === "PATCH" && url === `${path}/${row.id}`) Object.assign(row, old);
      return result;
    });
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls.map(([method]) => method)).toEqual([
      "GET",
      "PATCH",
      "PATCH",
      "POST",
      "POST",
      "POST",
      "GET",
    ]);
  }
});

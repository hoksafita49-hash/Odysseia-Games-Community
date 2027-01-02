import { expect, it, vi } from "vitest";
import { type Rest, record } from "../src/discord-rest.js";
import { areaGroup, ensureManagementId, guildCommands, slash } from "../src/guild-commands.js";
import { adminControls, parseMystery, settingsCommand } from "../src/mystery/commands.js";

const path = "/applications/10/guilds/20/commands";
const previous = [
  { type: 1, name: "面板", description: "查看本服管理面板" },
  { type: 1, name: "发布面板", description: "在当前位置发布或刷新游戏面板" },
];
const notice = { type: 1, id: "300", name: "公告", description: "保留原公告" };

function fixture() {
  const rows: Record<string, unknown>[] = [{ ...notice }];
  const rest = vi.fn<Rest>(async (method, url, body) => {
    if (method === "GET" && url === path) return structuredClone(rows);
    if (!record(body)) throw Error("缺少指令内容");
    if (method === "POST" && url === path) {
      const row = { ...body, id: String(300 + rows.length), application_id: "10", guild_id: "20" };
      rows.push(row);
      return structuredClone(row);
    }
    const item = rows.find((row) => url === `${path}/${row.id}`);
    if (!item || method !== "PATCH") throw Error("非预期的指令写入");
    return structuredClone(Object.assign(item, structuredClone(body)));
  });
  return { rows, rest, run: (register = false) => guildCommands(rest, "10", "20", register) };
}

function children(item: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(item.options) || !item.options.every(record)) throw Error("缺少子指令");
  return item.options;
}

async function installed() {
  const f = fixture();
  await f.run(true);
  const [_, player, admin] = f.rows;
  if (!admin || !player) throw Error("未创建本服指令");
  f.rest.mockClear();
  return { ...f, admin, player };
}

function expectArea(item: Record<string, unknown>) {
  const options = children(item);
  expect(options.map((row) => row.name)).toEqual(["设置", "关闭", "开启", "查看"]);
  for (const child of options) {
    expect(child.type).toBe(1);
    expect(children(child)).toEqual([
      { name: "区域id", type: 3, description: expect.any(String), required: true },
    ]);
  }
}

function legacy(f: Awaited<ReturnType<typeof installed>>) {
  f.admin.description = "管理本服游戏面板";
  f.admin.options = structuredClone([...previous, areaGroup(true), ...adminControls]);
}
it("新装区域四个子指令及两个无参入口，旧版只按精确形状兼容，保持父指令编号", async () => {
  const f = await installed();
  const owner = f.rows.find((x) => x.name === "游戏设置");
  if (!owner) throw Error();
  expectArea(f.admin);
  expect(children(owner)).toEqual([]);
  legacy(f);
  owner.options = structuredClone(settingsCommand.options);
  const ids = await f.run();
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
  f.rest.mockClear();
  expect(await f.run(true)).toEqual(ids);
  expect(f.rest.mock.calls.map(([method]) => method)).toEqual(["GET", "PATCH", "PATCH", "GET"]);
  expectArea(f.admin);
  expect(children(owner)).toEqual([]);
  f.rest.mockClear();
  expect(await f.run(true)).toEqual(ids);
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
});
it("兼容旧版面板和区域指令，名单和参数精确匹配", async () => {
  const f = await installed();
  legacy(f);
  const options = children(f.admin);
  expect(options.slice(0, 2)).toEqual(previous);
  expect(options.slice(3).map((row) => row.name)).toEqual([
    "开启",
    "关闭",
    "继承",
    "单款设置",
    "冷却设置",
    "开放状态",
    "删除面板",
    "解散招募",
    "昵称库",
    "运行统计",
    "重置战绩",
    "参数",
  ]);
  const group = options[2];
  if (!group) throw Error();
  expect(group).toMatchObject({
    type: 2,
    name: "区域",
    description: expect.stringMatching(/[\u4e00-\u9fff]/),
  });
  const actions = children(group);
  expect(actions.map((item) => item.name)).toEqual([
    "授权",
    "移除",
    "排除",
    "查询",
    "列表",
    "全论坛开启",
  ]);
  for (const item of actions) {
    expect(item.type).toBe(1);
    expect(item.description).toMatch(/[\u4e00-\u9fff]/);
    if (item.name === "列表") expect(item.options ?? []).toEqual([]);
    else
      expect(item.options).toEqual([
        {
          type: 3,
          name: "id",
          description: expect.stringMatching(/[\u4e00-\u9fff]/),
          required: true,
        },
      ]);
  }
  const ids = await f.run();
  expect(await f.run()).toEqual(ids);
  expect(f.rest.mock.calls).toEqual([
    ["GET", path],
    ["GET", path],
  ]);
  for (const [i, op] of ["admin", "publish"].entries())
    expect(
      slash(
        {
          id: f.admin.id,
          type: 1,
          name: "游戏管理",
          options: [{ type: 1, name: previous[i]?.name }],
        },
        ids,
      ),
    ).toEqual({ op });
  expect(
    slash({ id: f.admin.id, type: 1, name: "游戏管理", options: [group] }, ids),
  ).toBeUndefined();
});

it("精确旧版只更新原管理指令，启动不迁移，注册后重新读取并核对", async () => {
  const f = await installed();
  const player = structuredClone(f.player);
  f.admin.description = "管理本服游戏面板";
  f.admin.options = structuredClone(previous);
  await expect(f.run()).rejects.toMatchObject({ code: "BOT_CONFIG" });
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
  f.rest.mockClear();
  expect((await f.run(true)).get("游戏管理")).toBe("302");
  expect(f.rest.mock.calls.map(([method, url]) => [method, url])).toEqual([
    ["GET", path],
    ["PATCH", `${path}/302`],
    ["GET", path],
  ]);
  expect(f.rows[0]).toEqual(notice);
  expect(f.player).toEqual(player);
  expectArea(f.admin);
});

it("启动兼容旧版小游戏管理命令，仅注册流程移除旧选项，选项按顺序核对", async () => {
  const f = await installed();
  legacy(f);
  const param = children(f.admin).pop();
  if (!param) throw Error();
  expect(param.name).toBe("参数");
  expect(children(param)).toMatchObject([
    {
      name: "项目",
      type: 3,
      required: false,
      choices: expect.arrayContaining([{ name: "死斗出拳（秒）", value: "duelTurn" }]),
    },
    { name: "数值", type: 4, min_value: 1, max_value: 3600, required: false },
  ]);
  expect((await f.run()).get("游戏管理")).toBe(f.admin.id);
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
  f.rest.mockClear();
  expect((await f.run(true)).get("游戏管理")).toBe(f.admin.id);
  expect(f.rest.mock.calls.map(([method]) => method)).toEqual(["GET", "PATCH", "GET"]);
  expectArea(f.admin);
  legacy(f);
  const latest = children(f.admin).at(-1);
  if (!latest) throw Error();
  const choices = children(latest)[0]?.choices;
  if (!Array.isArray(choices)) throw Error();
  expect(choices).toHaveLength(15);
  choices[0].name_localizations = null;
  await f.run();
  f.rest.mockClear();
  choices.reverse();
  await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
});

it("空默认字段不触发改写，重复同名或与公告共用 ID 则停止", async () => {
  const f = await installed();
  for (const option of children(f.player)) {
    Object.assign(option, {
      required: false,
      name_localizations: null,
      description_localizations: null,
    });
    if (option.type === 1 && option.options === undefined) option.options = [];
  }
  await f.run(true);
  f.rows.push({ ...f.admin, id: "330" });
  await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
  f.rows.pop();
  f.admin.id = notice.id;
  await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
  expect(f.rest.mock.calls.map(([method]) => method)).toEqual(["GET", "GET", "GET"]);
});

it("玩家父指令出现其他业务时，不能借区域增补覆盖玩家或管理指令", async () => {
  const f = await installed();
  f.admin.description = "管理本服游戏面板";
  f.admin.options = structuredClone(previous);
  children(f.player).push({ type: 1, name: "公告", description: "保留原业务" });
  await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
});

it("已写入但回读丢失区域组或指令换号时停止，不自动重写", async () => {
  for (const change of [{ id: "909" }, { options: previous }]) {
    const f = await installed();
    f.admin.description = "管理本服游戏面板";
    f.admin.options = structuredClone(previous);
    const original = f.rest.getMockImplementation();
    if (!original) throw Error();
    f.rest.mockImplementation(async (method, url, body) => {
      const reply = await original(method, url, body);
      if (method === "PATCH") Object.assign(f.admin, change);
      return reply;
    });
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls.map(([method]) => method)).toEqual(["GET", "PATCH", "GET"]);
  }
});

it("同名冲突、陌生或缺损旧结构一律先停，不能先写缺失的玩家父指令", async () => {
  for (const change of [
    { type: 2 },
    { guild_id: "90" },
    { application_id: "90" },
    { options: [null] },
    { options: previous.slice(1) },
    { options: [previous[0], previous[0]] },
    { options: [previous[0], { ...previous[1], description: "其他管理工具" }] },
    { options: [previous[0], { ...previous[1], options: [{ type: 3, name: "id" }] }] },
    { options: [...previous, { type: 2, name: "公告" }] },
  ]) {
    const f = await installed();
    f.rows.splice(1, 1);
    Object.assign(f.admin, change);
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls).toEqual([["GET", path]]);
  }
});

it("已安装区域组出现陌生子项、改名参数、可选参数、额外嵌套或列表带参均拒绝覆盖", async () => {
  for (const change of [
    { name: "ID" },
    { type: 4 },
    { required: false },
    { choices: [{ name: "预设", value: "1" }] },
    { options: [{ type: 3, name: "额外" }] },
    { autocomplete: true },
  ]) {
    const f = await installed();
    legacy(f);
    const group = children(f.admin)[2];
    if (!group) throw Error();
    const first = children(group)[0];
    if (!first) throw Error();
    const param = children(first)[0];
    if (!param) throw Error();
    Object.assign(param, change);
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls).toEqual([["GET", path]]);
  }
  for (const extra of [false, true]) {
    const f = await installed();
    legacy(f);
    const group = children(f.admin)[2];
    if (!group) throw Error();
    const actions = children(group);
    const list = actions.find((item) => item.name === "列表");
    if (!list) throw Error();
    if (extra) actions.push({ type: 1, name: "其他" });
    else list.options = [{ type: 3, name: "id" }];
    await expect(f.run(true)).rejects.toMatchObject({ code: "BOT_CONFIG" });
    expect(f.rest.mock.calls).toEqual([["GET", path]]);
  }
});

it("只识别升级前的指令结构，不再执行旧的代解散子指令", () => {
  for (const name of ["游戏管理", "游戏设置"]) {
    expect(
      parseMystery({
        name,
        type: 1,
        options: [
          { type: 1, name: "解散招募", options: [{ type: 3, name: "类别", value: "两类全部" }] },
        ],
      }),
    ).toBeUndefined();
  }
});

it("四指令升级保留原编号，启动不写入，重新注册不重复；缓存仅在新指令首次命中时更新", async () => {
  const f = await installed();
  f.rows.splice(
    f.rows.findIndex((r) => r.name === "全服游戏管理"),
    1,
  );
  f.admin.description = "管理本服游戏面板";
  delete f.admin.options;
  const cache = await f.run();
  expect(cache.size).toBe(4);
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
  f.rest.mockClear();
  const target = await f.run(true);
  expect([...target]).toEqual([...cache, ["全服游戏管理", "305"]]);
  expect(f.rest.mock.calls.map(([method]) => method)).toEqual(["GET", "PATCH", "POST", "GET"]);
  expect(f.rest.mock.calls[1]?.[1]).toBe(`${path}/302`);
  expectArea(f.admin);
  expect(children(f.rows.find((row) => row.name === "全服游戏管理") ?? {})).toEqual([]);
  f.rest.mockClear();
  expect(await f.run(true)).toEqual(target);
  f.rest.mockClear();
  const event = { type: 1, name: "全服游戏管理", guild_id: "20", id: "305" };
  for (const patch of [{ name: "游戏管理" }, { guild_id: "999" }, { type: 2 }, { id: 305 }]) {
    expect(await ensureManagementId(f.rest, "10", "20", cache, { ...event, ...patch })).toBe(cache);
  }
  expect(f.rest).not.toHaveBeenCalled();
  const next = await ensureManagementId(f.rest, "10", "20", cache, event);
  expect(next).toEqual(target);
  expect(await ensureManagementId(f.rest, "10", "20", next, event)).toBe(next);
  expect(f.rest.mock.calls).toEqual([["GET", path]]);
});

it("全服入口不能借陌生 ID 或串服缓存更新映射", async () => {
  const f = await installed();
  const cache = await f.run();
  cache.delete("全服游戏管理");
  const event = { type: 1, name: "全服游戏管理", guild_id: "20", id: "999" };
  expect(await ensureManagementId(f.rest, "10", "20", cache, event)).toBe(cache);
  cache.set("游戏设置", "670");
  expect(await ensureManagementId(f.rest, "10", "20", cache, { ...event, id: "305" })).toBe(cache);
});

it("区域指令要求必填字符串，保留 19 位 ID 精度；旧入口和高级子指令不再执行", () => {
  const id = "1234567890123456789";
  for (const name of ["设置", "关闭", "开启", "查看"]) {
    const arg = { name: "区域id", type: 3, value: id };
    const event = (options: unknown[]) => ({
      name: "游戏管理",
      type: 1,
      options: [{ type: 1, name, options }],
    });
    expect(parseMystery(event([arg]))).toEqual({ name, values: { 区域id: id } });
    for (const options of [
      [],
      [arg, arg],
      [{ ...arg, value: "" }],
      [{ ...arg, type: 4 }],
      [{ ...arg, value: 42 }],
      [{ ...arg, name: "区域" }],
    ]) {
      expect(parseMystery(event(options))).toBeUndefined();
    }
  }
  expect(parseMystery({ name: "游戏管理", type: 1 })).toBeUndefined();
  for (const name of ["游戏设置", "全服游戏管理"]) {
    expect(parseMystery({ name, type: 1 })).toEqual({ name: "首页", values: {} });
    expect(
      parseMystery({ name, type: 1, options: [{ type: 1, name: "重置战绩" }] }),
    ).toBeUndefined();
  }
  for (const name of ["游戏设置", "游戏管理"]) {
    expect(parseMystery({ name, type: 1, options: [{ type: 1, name: "参数" }] })).toBeUndefined();
  }
});

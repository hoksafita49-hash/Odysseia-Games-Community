import { expect, it, vi } from "vitest";
import { areaStatus, describeArea } from "../src/area-directory.js";
import { areaAction, areaFeedback, areaList, areaPage, areaPanel } from "../src/area-panel.js";
import type { Message } from "../src/live-types.js";

vi.mock("../src/config/authorization.js", () => ({
  authorization: { developerId: "", guildId: "", playerRoleIds: [], managerRoleIds: [] },
}));

const guildName = "特洛伊棋社";
const guild = "101";
const text = { guild_id: guild, id: "201", type: 0, name: "棋室", parent_id: "600" };
const forum = { guild_id: guild, id: "202", type: 15, name: "棋谱" };
const thread = { guild_id: guild, id: "203", type: 12, name: "慢棋", parent_id: text.id };
const post = { guild_id: guild, id: "204", type: 11, name: "残局", parent_id: forum.id };
const rules = { guildId: guild, allowedIds: ["201", "203", "204"], excludedIds: ["202"] };
const areas = [
  describeArea(guild, text.id, text),
  describeArea(guild, forum.id, forum),
  describeArea(guild, thread.id, thread, text),
  describeArea(guild, post.id, post, forum),
] as const;
const list = { guildName, rules, areas, page: 0 };

function buttons(message: Message) {
  const row = message.components?.[0] as {
    components: { label: string; custom_id: string; disabled: boolean }[];
  };
  expect(new Set(row.components.map((item) => item.custom_id)).size).toBe(row.components.length);
  return row.components.map(({ label, custom_id, disabled }) => ({
    label,
    disabled,
    route: areaAction({ component_type: 2, custom_id }),
  }));
}

it("同服元数据区分文字、论坛、子区和帖子，类别不参与继承", () => {
  expect(areas.map((a) => a.kind)).toEqual(["text", "forum", "thread", "post"]);
  expect(areas[0].parentId).toBeUndefined();
  expect(describeArea(guild, thread.id, { ...thread, type: 11 }, text).kind).toBe("thread");
  expect(areas[3].parentId).toBe(forum.id);
  for (const invalid of [
    null,
    {},
    { ...text, type: 2 },
    { ...text, id: 201 },
    { ...text, name: " " },
    { ...text, guild_id: "105" },
  ])
    expect(() => describeArea(guild, text.id, invalid)).toThrow();
  for (const parent of [undefined, text, { ...forum, guild_id: "102" }, { ...forum, type: 4 }])
    expect(() => describeArea(guild, post.id, post, parent)).toThrow();
  expect(() => describeArea(guild, post.id, { ...post, type: 12 }, forum)).toThrow();
  expect(() => describeArea(guild, "0201", text)).toThrow();
});

it("管理总览只开放导航，展示本服运行状态、房间数与直接记录，未知状态不报零", () => {
  const panel = areaPanel({ guildName, rules, running: true, roomCount: 7 });
  const data = JSON.stringify(panel);
  for (const value of [
    guildName,
    "运行正常",
    "**7** 间",
    "已授权 **3**",
    "已排除 **1**",
    "管理区域",
  ])
    expect(data).toContain(value);
  expect(buttons(panel)).toEqual([
    { label: "区域列表", disabled: false, route: { view: "list", page: 0 } },
  ]);
  const missing = JSON.stringify(areaPanel({ guildName, rules, running: null, roomCount: null }));
  expect(missing).toContain("暂未取得");
  expect(missing).not.toContain("**0** 间");
  for (const custom_id of [
    "og:area:1:allow",
    "og:area:1:exclude",
    "og:area:1:remove",
    "og:area:2:list:-1",
    "og:area:2:list:01",
    "og:area:2:list:1000000000",
    "og:area:2:allow",
  ])
    expect(areaAction({ component_type: 2, custom_id })).toBeUndefined();
  expect(areaAction({ component_type: 5, custom_id: "og:area:2:overview" })).toBeUndefined();
});

it("反馈区分本级记录和实际状态，移除后仍继承时提示单独排除", () => {
  const blocked = JSON.stringify(areaFeedback(areaStatus(rules, areas[3], "allow", true)));
  for (const value of [
    "<#204>",
    "残局",
    "论坛帖子",
    "ID `204`",
    "已授权",
    "禁止游戏",
    "上级已排除",
    "<#202>",
  ])
    expect(blocked).toContain(value);
  const inherited = { ...rules, allowedIds: [], forumIds: ["202"], excludedIds: [] };
  const parent = JSON.stringify(areaFeedback(areaStatus(inherited, areas[1], "read", false)));
  expect(parent).toContain("下属帖子");
  expect(parent).not.toContain("允许游戏及发布面板");
  const result = areaFeedback(areaStatus(inherited, areas[3], "remove", true));
  expect(JSON.stringify(result)).toContain("单独排除");
  expect(JSON.stringify(result)).toContain("允许游戏");
  expect(buttons(result).at(-1)?.route).toEqual({ view: "overview" });
  expect(JSON.stringify(areaFeedback(areaStatus(rules, areas[1], "exclude", false)))).toContain(
    "无变化",
  );
  expect(JSON.stringify(areaFeedback(areaStatus(rules, areas[0], "read", false)))).toContain(
    "区域查询",
  );
});

it("管理列表与单帖查询同时显示帖主来源和上级排除", () => {
  const opened = { ...rules, allowedIds: [], ownerIds: ["204"] };
  const status = areaStatus(opened, areas[3], "read", false);
  for (const message of [areaList({ ...list, rules: opened }), areaFeedback(status)]) {
    expect(JSON.stringify(message)).toContain("帖主自助开启");
    expect(JSON.stringify(message)).toMatch(/上级已?排除/);
  }
});
it("列表按类型及排除分区，保留未核实记录，拒绝跨服资料并隔离名称中的提及", () => {
  const body = JSON.stringify(areaList(list));
  for (const fragment of [
    "文字频道",
    "论坛频道",
    "子区和帖子",
    "排除区域",
    "默认策略",
    "上级排除",
    "<#201>",
    "`204`",
  ])
    expect(body).toContain(fragment);
  expect(() => areaList({ ...list, areas: [{ ...areas[0], guildId: "102" }] })).toThrow();
  const partial = JSON.stringify(
    areaList({
      ...list,
      guildName: "@everyone\n<#999> #locator=fake",
      areas: [{ ...areas[0], name: "@here <@333> https://unsafe.invalid" }],
    }),
  );
  expect(partial).toContain("资料暂不可用");
  expect(partial).not.toMatch(/<#999>|@here|@everyone|<@333>|https:|<#202>|#locator=/);
  const empty = areaList({
    ...list,
    areas: [],
    rules: { guildId: guild, allowedIds: [], excludedIds: [] },
  });
  expect(JSON.stringify(empty)).toContain("尚未设置");
  for (const message of [empty, areaList(list)])
    expect(buttons(message)).toEqual([
      { label: "返回总览", disabled: false, route: { view: "overview" } },
    ]);
});

it("翻页覆盖授权与排除交界，尾页收缩不越界，长名称不会撑破单栏", () => {
  const ids = Array.from({ length: 15 }, (_, i) => String(18000000000000000000n + BigInt(i)));
  const snapshot = { guildId: guild, allowedIds: ids.slice(0, 8), excludedIds: ids.slice(8) };
  const pages = [0, 1, 2].map((page) => areaPage(snapshot, page));
  expect(pages.flatMap((p) => p.ids)).toEqual(ids);
  expect(areaPage(snapshot, 99)).toEqual(pages[2]);
  expect(() => areaPage(snapshot, -1)).toThrow();
  for (const { page, ids } of pages) {
    const entries = ids.map((id) =>
      describeArea(guild, id, { ...text, id, name: "棋".repeat(100) }),
    );
    const output = areaList({ guildName, rules: snapshot, areas: entries, page });
    const navigation = buttons(output);
    expect(navigation[0]?.disabled).toBe(page === 0);
    expect(navigation[2]?.disabled).toBe(page === 2);
    expect(navigation[2]?.route).toEqual({ view: "list", page: Math.min(2, page + 1) });
    const embed = output.embeds?.[0] as { fields: { value: string }[] };
    expect(embed.fields.every((field) => field.value.length <= 1024)).toBe(true);
    for (const id of ids) expect(JSON.stringify(output)).toContain(`<#${id}>`);
  }
});

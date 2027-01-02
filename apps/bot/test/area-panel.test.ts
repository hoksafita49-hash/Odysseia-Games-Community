import { expect, it, vi } from "vitest";
import { describeArea } from "../src/area-directory.js";
import { areaAction, areaPanel } from "../src/area-panel.js";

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

it("管理总览取消旧区域目录，展示本服运行状态、房间数与直接记录，未知状态不报零", () => {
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
  expect(panel.components).toEqual([]);
  expect(data).toContain("/全服游戏管理");
  expect(data).not.toContain("区域列表");
  expect(areaAction({ component_type: 2, custom_id: "og:area:2:overview" })).toEqual({
    view: "overview",
  });
  expect(areaAction({ component_type: 2, custom_id: "og:area:2:list:0" })).toBeUndefined();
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

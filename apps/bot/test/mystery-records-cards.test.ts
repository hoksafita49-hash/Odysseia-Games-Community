import { expect, it } from "vitest";
import { boardNames, emptyRecords, fresh, recordPage } from "../src/mystery/records.js";
import { guide } from "../src/mystery/records-guide.js";
import { isRecordKind, recordIdentity } from "../src/mystery/records-view.js";

it("优先使用被查询者的本服昵称和头像，翻页不写入战绩、不混入查询者的头像", () => {
  const member = { nick: "查阅人", user: { id: "1", username: "本人", avatar: "a".repeat(32) } };
  const b = emptyRecords();
  const data = {
    resolved: {
      users: { 2: { id: "2", global_name: "显示名称" } },
      members: { 2: { nick: "被查人", avatar: "b".repeat(32) } },
    },
  };
  const other = recordIdentity("1", "2", member, data, null, "3");
  expect(other).toEqual({
    name: "被查人",
    icon_url: `https://cdn.discordapp.com/guilds/3/users/${data.resolved.users[2].id}/avatars/${"b".repeat(32)}.png`,
  });
  const page = recordPage(b, "1", "2", "all", "profile", 1, other);
  expect(recordIdentity("1", "2", member, {}, page, "3")).toEqual(other);
  expect(recordIdentity("1", "1", member, data, null, "3")).toEqual({
    name: "查阅人",
    icon_url: `https://cdn.discordapp.com/avatars/1/${"a".repeat(32)}.png`,
  });
  expect(recordIdentity("1", "2", member, {}, page, "4").icon_url).not.toContain("guilds/3/");
  expect(b).toEqual(emptyRecords());
});

it("只按查询对象真实战绩计算胜率、收藏进度、手势及趣味，空记录不编造故事", () => {
  const b = emptyRecords();
  expect(recordPage(b, "2", "1", "all", "fun", 1).embeds[0]?.fields).toEqual([]);
  const p = fresh();
  b.players["1"] = p;
  Object.assign(p.duel, { games: 42, wins: 26, rock: 68, scissors: 20, paper: 12, muted: 12360 });
  Object.assign(p.devil, { games: 39, wins: 21, steals: 37, items: { phone: 5, beer: 1 } });
  Object.assign(p.pressure, { games: 47, wins: 16, shots: 54 });
  const page = recordPage(b, "2", "1", "all", "profile", 1);
  expect(page.embeds[0]?.description).toContain("128 局");
  expect(page.embeds[0]?.description).toContain("63 次");
  expect(page.embeds[0]?.description).not.toContain("胜率");
  expect(page.embeds[0]?.fields.slice(0, 3).map((f) => f.value.match(/\d+\.\d%/)?.[0])).toEqual([
    "61.9%",
    "53.8%",
    "34.0%",
  ]);
  const fun = JSON.stringify(recordPage(b, "2", "1", "all", "fun", 1));
  for (const s of ["石头", "68.0%", "37", "3 小时 26 分钟"]) expect(fun).toContain(s);
  expect(fun).not.toContain("主动逃跑");
  expect(JSON.stringify(recordPage(b, "2", "1", "devil", "profile", 1))).toContain(
    "最常用　**手机**",
  );
  const album = JSON.stringify(recordPage(b, "2", "1", "pressure", "achievements", 1).embeds);
  expect(album).toContain("54 / 100");
  const special = recordPage(b, "2", "1", "duel", "achievements", 3).embeds[0]?.fields.find((f) =>
    f.name.includes("石头到底"),
  );
  expect(special?.value).toContain("全局只出石头获胜");
  expect(special?.value).not.toContain("/");
});

it("独占按最新榜首转移、成就保留；榜单从查询者本人计算门槛与名次", () => {
  const b = emptyRecords();
  const a = fresh(),
    p = fresh();
  b.players["1"] = a;
  b.players["2"] = p;
  Object.assign(a.duel, { games: 18, wins: 4, rivals: 2 });
  const scope = (filter: number) =>
    JSON.stringify(recordPage(b, "2", "1", "duel", "exclusive", filter).embeds);
  expect(scope(2)).toContain("猜拳之王");
  Object.assign(p.duel, { games: 12, wins: 5, rivals: 3 });
  expect(scope(2)).not.toContain("猜拳之王");
  expect(scope(3)).toContain("猜拳之王");
  expect(JSON.stringify(recordPage(b, "2", "1", "duel", "achievements", 2))).toContain("初来乍打");
  const board = JSON.stringify(recordPage(b, "2", "1", "duel", "board", 2).embeds);
  expect(board).toContain("12 / 20 场");
  expect(board).toContain("3 / 5 人");
  expect(board).not.toContain("猜拳之王");
  expect(board).not.toContain("18 / 20 场");
});

it("四个分类、34 个榜单、73 个称号全部可分页且组件编号互斥，格式满足 Discord 限制", () => {
  const b = emptyRecords();
  const id = "18446744073709551615";
  expect(Object.keys(guide)).toHaveLength(73);
  expect(
    Object.values(guide).every(([emoji, intro, condition]) => emoji && intro && condition),
  ).toBe(true);
  expect(isRecordKind("constructor")).toBe(false);
  expect(isRecordKind(undefined)).toBe(false);
  let count = 0;
  const seen = new Set<string>();
  for (const scope of ["duel", "devil", "pressure", "all"] as const) {
    const boards = boardNames(scope);
    count += boards.length;
    for (const kind of [
      "profile",
      "statistics",
      "board",
      "exclusive",
      "achievements",
      "fun",
    ] as const) {
      const options =
        kind === "board"
          ? boards.map((_, n) => n + 1)
          : kind === "profile"
            ? [1, 2]
            : kind === "exclusive" || kind === "achievements"
              ? [1, 2, 3, 101, 103, 201, 203, 301, 303]
              : [1];
      for (const index of options) {
        const page = recordPage(b, id, "11", scope, kind, index);
        const c = page.components.flatMap((r) => r.components);
        const ids = c.map((m) => m.custom_id);
        expect(new Set(ids).size, ids.join(" ")).toBe(c.length);
        expect(page.components.length).toBeLessThanOrEqual(5);
        for (const row of page.components) {
          expect(row.components.length).toBeGreaterThan(0);
          expect(row.components.length).toBeLessThanOrEqual(5);
        }
        for (const control of c) {
          expect(control.custom_id.startsWith(`mr:${id}:11:`)).toBe(true);
          expect(control.custom_id.length).toBeLessThanOrEqual(100);
          expect(isRecordKind(control.custom_id.split(":")[4])).toBe(true);
          if (control.type === 2) expect(control.label.length).toBeLessThanOrEqual(80);
          if (control.type === 3) expect(control.options.length).toBeLessThanOrEqual(25);
        }
        for (const embed of page.embeds) {
          expect(embed.title.length).toBeLessThanOrEqual(256);
          expect(embed.description.length).toBeLessThanOrEqual(4096);
          expect(embed.fields.length).toBeLessThanOrEqual(25);
          expect(JSON.stringify(embed).length).toBeLessThan(6000);
          for (const field of embed.fields) {
            expect(field.value.length).toBeLessThanOrEqual(1024);
            expect(field.name.length).toBeLessThanOrEqual(256);
            if (kind === "exclusive" || kind === "achievements")
              seen.add(field.name.split("　")[0] ?? "");
          }
        }
      }
    }
  }
  expect(count).toBe(34);
  expect(seen).toEqual(new Set(Object.entries(guide).map(([title, [icon]]) => `${icon} ${title}`)));
  expect(b).toEqual(emptyRecords());
});

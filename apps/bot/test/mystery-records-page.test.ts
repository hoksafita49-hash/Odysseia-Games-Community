import { describe, expect, it } from "vitest";
import {
  boardNames,
  emptyRecords,
  type PlayerStats,
  type RecordGame,
  recordBoard,
  recordMatch,
  recordPage,
  recordPenalty,
  recordProfile,
} from "../src/mystery/records.js";

function duel(a: PlayerStats = {}, b: PlayerStats = {}) {
  return {
    game: "duel" as const,
    done: true,
    players: ["1", "2"],
    winner: "1",
    stats: {
      "1": { points: 2, rounds: 2, rock: 2, rockPoints: 2, ...a },
      "2": { points: 0, rounds: 2, scissors: 2, ...b },
    },
  };
}
function devil(a: PlayerStats = {}, b: PlayerStats = {}) {
  return {
    ...duel(),
    game: "devil" as const,
    stats: { "1": { manual: 1, defeated: true, ...a }, "2": { manual: 1, ...b } },
  };
}
function pressure() {
  return {
    game: "pressure" as const,
    done: true,
    players: ["1", "2", "3"],
    stats: { "1": { survived: 1 }, "2": { survived: 1 }, "3": { quits: 1 } },
  };
}
describe("三款多人正式对局", () => {
  it("无效局不改变连胜、复仇资格及其他记录", () => {
    const b = emptyRecords();
    recordMatch(b, "1", { ...duel(), winner: "2" }, 0);
    const saved = structuredClone(b);
    const rows = [
      { simulated: true },
      { test: true },
      { cancelled: true },
      { aborted: true },
      { done: false },
      { winner: undefined },
    ];
    for (const row of rows) expect(recordMatch(b, "2", { ...duel(), ...row }, 1)).toBe(false);
    expect(b).toEqual(saved);
    expect(recordMatch(b, "2", duel(), 2)).toBe(true);
    expect(recordProfile(b, "1")).toContain("今天轮到我");
    expect(recordProfile(b, "1")).not.toContain("谁来管管");
    recordMatch(b, "3", duel(), 3);
    recordMatch(b, "4", duel(), 4);
    expect(recordProfile(b, "1")).toContain("谁来管管");
  });
  it("任一方超时只计普通分数，保留实际手势及得分，双方技巧停计", () => {
    for (const m of [duel({ rock: 1, timeouts: 1 }), duel({}, { scissors: 1, timeouts: 1 })]) {
      const b = emptyRecords();
      recordMatch(b, "a", m, 0);
      expect(b.players["1"]?.duel).toMatchObject({
        wins: 1,
        rockPoints: 2,
        single: 0,
        sweeps: 0,
        started: 1,
      });
      expect(b.players["2"]?.duel).toMatchObject({ losses: 1, swept: 0, started: 0 });
      expect(recordProfile(b, "1", "duel")).not.toMatch(/零封 1|石头到底/);
    }
  });
  it("平拳与连平门槛分开，七轮翻盘及被翻盘计数成对", () => {
    const b = emptyRecords();
    recordMatch(
      b,
      "a",
      duel(
        { rounds: 7, maxTies: 2, rock: 7, ties: 4, comeback: true },
        { points: 1, rounds: 7, scissors: 7, ties: 4, maxTies: 2 },
      ),
      0,
    );
    expect(b.players["1"]?.duel).toMatchObject({ ties: 4, maxTies: 2, seventh: 1, comebacks: 1 });
    expect(b.players["2"]?.duel.overtaken).toBe(1);
    expect(recordProfile(b, "1")).toContain("脑电波同步");
    expect(recordProfile(b, "1")).not.toContain("复制粘贴");
    expect(JSON.stringify(recordPage(b, "1", "1", "duel", "statistics", 1).embeds)).toContain(
      "平拳 4 轮",
    );
  });
  it("认输、赢家自动行动及无手动对手不提供特殊获胜奖励", () => {
    const b = emptyRecords();
    const special = {
      critical: true,
      reversed: true,
      health: 1,
      stolen: true,
      stolenSaw: true,
      kinds: 4,
    };
    const all = [
      devil(special, { quits: 1 }),
      devil({ ...special, auto: 1 }),
      devil(special, { manual: 0 }),
      devil({ ...special, manual: 0 }),
    ];
    for (const [i, m] of all.entries()) recordMatch(b, String(i), m, 0);
    expect(b.players["1"]?.devil).toMatchObject({
      games: 4,
      wins: 4,
      longest: 4,
      auto: 1,
      surrenderedTo: 1,
      perfect: 0,
      reversed: 0,
      stolen: 0,
      critical: 0,
    });
    expect(b.players["2"]?.devil).toMatchObject({ beaten: 1, quits: 1 });
    expect(recordProfile(b, "1", "devil")).not.toMatch(/借来不还|就剩一格|工具箱/);
  });
  it("曾受伤后满血不算无伤，使用与生效各自统计", () => {
    const b = emptyRecords();
    const m = devil({
      damageTaken: 2,
      healed: 2,
      health: 4,
      minHealth: 2,
      tools: 5,
      items: { adrenaline: 1, saw: 2, cigarette: 1, beer: 1 },
      effects: { adrenaline: 1, saw: 1, cigarette: 1, beer: 1 },
    });
    recordMatch(b, "x", m, 0);
    expect(b.players["1"]?.devil).toMatchObject({ minHealth: 2, healed: 2, perfect: 0 });
    const text = JSON.stringify(recordPage(b, "2", "1", "devil", "profile", 2).embeds);
    expect(text).toContain("手锯 2/1");
    expect(JSON.stringify(recordPage(b, "2", "1", "devil", "achievements", 2).embeds)).toContain(
      "工具箱　·　✅ 已获得",
    );
    expect(JSON.stringify(recordPage(b, "2", "1", "devil", "achievements", 3).embeds)).toContain(
      "毫发无伤　·　🔒 未获得",
    );
  });
  it("分段按毫秒累计，重放不多计时间或次数，区分主动和默认惩罚", () => {
    const b = emptyRecords();
    const apply = (id: string, segment: number, seconds: number, auto = true) =>
      recordPenalty(b, id, "duel", "2", "mute", seconds, "1", { segment, auto });
    expect(apply("one", 0, 0)).toBe(true);
    expect(apply("one", 0, 0)).toBe(false);
    expect(b.players["2"]?.duel).toMatchObject({ muteCount: 1, muted: 0 });
    expect(apply("one", 1, 30.001)).toBe(true);
    expect(apply("one", 2, 0.999)).toBe(true);
    expect(apply("one", 1, 30.001)).toBe(false);
    expect(apply("second", 1, 268.999, false)).toBe(true);
    expect(recordBoard(b, "all", 5)).not.toContain("<@2>");
    expect(apply("second", 2, 0.001, false)).toBe(true);
    expect(recordBoard(b, "all", 5)).toContain("5 分钟");
    expect(b.players["2"]?.duel).toMatchObject({ muteCount: 2, muted: 300 });
    expect(b.players["1"]?.duel).toMatchObject({ automatic: 1, selected: 1 });
  });
  it("同桌人数与赐名榜门槛各自判断，重复赐名不增加人数", () => {
    const b = emptyRecords();
    for (let i = 2; i <= 6; i++) {
      const id = String(i);
      recordMatch(b, id, { ...duel(), players: ["1", id], stats: { 1: {}, [id]: {} } }, 0);
    }
    expect(recordBoard(b, "all", 3)).not.toContain("<@1>");
    recordMatch(b, "x", devil(), 0);
    recordMatch(b, "y", pressure(), 0);
    expect(recordBoard(b, "all", 3)).toContain("<@1>");
    for (const id of ["2", "2", "3"])
      recordPenalty(b, `a${Object.keys(b.receipts).length}`, "devil", id, "rename", 300, "1");
    expect(recordBoard(b, "all", 4)).not.toContain("<@1>");
    recordPenalty(b, "4", "duel", "4", "rename", 300, "1");
    expect(recordBoard(b, "all", 4)).toContain("<@1>");
    expect(recordBoard(b, "all", 1)).not.toContain("<@1>");
  });
  it("个人战绩、全服局数、参与人数分离，三人平局与主动退出不计冠军", () => {
    const b = emptyRecords();
    recordMatch(b, "1", duel(), 0);
    recordMatch(b, "2", devil(), 0);
    recordMatch(b, "3", pressure(), 0);
    const data = JSON.stringify(recordPage(b, "1", "1", "all", "statistics", 1).embeds);
    expect(data).toContain("有效游戏 **3 局**");
    expect(data.match(/有效 1 局/g)).toHaveLength(3);
    expect(data).toContain("不同参与人数 3");
    expect(JSON.stringify(recordPage(b, "1", "1", "pressure", "statistics", 1).embeds)).toContain(
      "平局 1 · 主动退出 1",
    );
    expect(data).not.toMatch(/独占称号|初来乍打|<@/);
    expect(b.players["3"]?.pressure).toMatchObject({ wins: 0, quits: 1, games: 1, survived: 0 });
    expect(b.players["1"]?.pressure).toMatchObject({ survived: 1, wins: 0 });
  });
});
describe("私密回复组件", () => {
  it("个人收藏册四个分类列足 73 项趣味解锁说明，榜单和统计不展示称号", () => {
    const b = emptyRecords();
    const id = "18446744073709551615";
    const all: string[] = [];
    for (const scope of ["all", "duel", "devil", "pressure"] as const) {
      const page = recordPage(b, id, "2", scope, "profile", 1);
      expect(page.content.length).toBeLessThan(2000);
      for (const kind of ["exclusive", "achievements"] as const) {
        let index = 1;
        while (index <= 301) {
          const album = recordPage(b, id, "2", scope, kind, index);
          const fields = album.embeds[0]?.fields ?? [];
          expect(fields.length).toBeGreaterThan(0);
          for (const field of fields) {
            expect(field.name).toContain("🔒 未获得");
            expect(field.value).toMatch(/^> .+\n获取条件　.+/);
            all.push(field.name.split("　")[0] ?? "");
          }
          if (
            !album.components
              .flatMap((r) => r.components)
              .some((c) => c.type === 2 && c.label.startsWith("下一页"))
          )
            break;
          index += 100;
        }
      }
      for (let k = 1; k <= boardNames(scope).length; k++) {
        const board = recordPage(b, id, "2", scope, "board", k);
        expect(JSON.stringify(board.embeds)).not.toContain("🔒");
        const controls = board.components.flatMap((r) => r.components);
        expect(
          controls.every((c) => c.custom_id.startsWith(`mr:${id}:2:`) && c.custom_id.length <= 100),
        ).toBe(true);
        expect(new Set(controls.map((c) => c.custom_id)).size).toBe(controls.length);
        const menu = controls.find((c) => c.type === 3);
        expect(menu?.options.filter((o) => o.default).map((o) => o.value)).toEqual([String(k)]);
      }
    }
    expect(new Set(all).size).toBe(73);
    expect(b).toEqual(emptyRecords());
  });
  it("胜率按实际分数排序，展示一位小数", () => {
    const b = emptyRecords();
    for (const g of ["duel", "devil"] as RecordGame[]) {
      for (let i = 1; i <= 2; i++) {
        recordMatch(
          b,
          g + i,
          {
            ...duel(),
            game: g,
            players: [String(i), "3"],
            stats: { [i]: {}, "3": {} },
            winner: String(i),
          },
          0,
        );
        const t = b.players[i]?.[g];
        if (t) Object.assign(t, { rivals: 5, wins: i === 1 ? 4999 : 5000, games: 10000 });
      }
      const text = recordPage(b, "1", "2", g, "board", 2).embeds[0]?.description;
      expect(text).toContain("🥇 <@2>　·　50.0%");
      expect(text).toContain("🥈 <@1>　·　50.0%");
    }
  });
  it("默认前十以外的查询者显示自身名次并可以翻页", () => {
    const b = emptyRecords();
    for (let i = 11; i <= 21; i++) {
      const id = String(i);
      recordMatch(
        b,
        id,
        { ...duel(), players: [id, "99"], stats: { [id]: {}, "99": {} }, winner: id },
        0,
      );
    }
    const top = recordPage(b, "21", "11", "duel", "board", 1);
    expect(top.embeds[0]?.fields[0]?.name).toContain("你的排名　#11 / 11");
    expect(top.embeds[0]?.description).not.toContain("<@21>");
    expect(
      top.components
        .flatMap((r) => r.components)
        .some((c) => c.custom_id === "mr:21:11:duel:board:101"),
    ).toBe(true);
    const tail = recordPage(b, "21", "11", "duel", "board", 101);
    expect(tail.embeds[0]?.description).toContain("#11 <@21>");
  });
});

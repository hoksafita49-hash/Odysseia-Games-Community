import { describe, expect, it } from "vitest";
import {
  boardNames,
  emptyRecords,
  type PlayerStats,
  type RecordGame,
  recordBoard,
  recordMatch,
  recordPenalty,
  recordProfile,
} from "../src/mystery/records.js";

function result(
  game: RecordGame = "duel",
  a: PlayerStats = {},
  b: PlayerStats = {},
  winner: string | undefined = "1",
  opponent = "2",
) {
  const players = game === "pressure" ? ["1", opponent, "9"] : ["1", opponent];
  return { game, done: true, players, winner, stats: { "1": a, [opponent]: b, "9": {} } };
}
describe("多人历史战绩", () => {
  it("只记录完整结算、按局去重且不保存原始局信息", () => {
    const b = emptyRecords();
    const m = { ...result(), text: "不可记录", duel: { picks: { 1: "秘密" } } };
    for (const invalid of [
      { done: false },
      { cancelled: true },
      { players: ["1", "1"] },
      { winner: "4" },
      { players: ["1", "3"] },
      { game: "pressure" as const },
    ]) {
      expect(recordMatch(b, "same", { ...m, ...invalid }, 0)).toBe(false);
    }
    expect(b).toEqual(emptyRecords());
    expect(recordMatch(b, "same", m, 0)).toBe(true);
    const copy = JSON.parse(JSON.stringify(b));
    expect(recordMatch(copy, "same", m, 1)).toBe(false);
    expect(copy).toEqual(b);
    expect(JSON.stringify(copy)).not.toMatch(/不可记录|秘密/);
    expect(recordProfile(b, "5")).toContain("暂无战绩");
  });
  it("胜率要求至少 20 局且对手达到 5 人，榜首转移不撤销成就", () => {
    const b = emptyRecords();
    for (const game of ["duel", "devil"] as const) {
      for (let i = 0; i < 20; i++) {
        const rival = String(2 + (i % 4));
        recordMatch(b, game + i, result(game, {}, {}, "1", rival), 0);
      }
      const title = game === "duel" ? "读心术士" : "算无遗策";
      expect(recordBoard(b, game, 2)).not.toContain("<@1>");
      expect(recordProfile(b, "1", game)).not.toContain(title);
      recordMatch(b, `${game}20`, result(game, {}, {}, "1", "6"), 0);
      expect(recordBoard(b, game, 2)).toContain("100.0%");
      expect(recordBoard(b, game, 2)).not.toContain(title);
      expect(recordProfile(b, "1", game)).toContain(title);
    }
    for (let i = 0; i < 22; i++) recordMatch(b, `more${i}`, result("duel", {}, {}, "2"), 1);
    expect(recordProfile(b, "1")).not.toContain("猜拳之王");
    expect(recordProfile(b, "2")).toContain("猜拳之王");
    expect(recordProfile(b, "1")).toContain("一只手数不过来");
  });
  it("无效、重复及未执行惩罚不增加战绩，跨游戏互相改名只计不同对象", () => {
    const b = emptyRecords();
    expect(recordPenalty(b, "x", "duel", "1", "mute", 0)).toBe(false);
    expect(recordPenalty(b, "x", "duel", "1", "rename", 0, "1")).toBe(false);
    expect(b).toEqual(emptyRecords());
    expect(recordPenalty(b, "x", "duel", "1", "mute", 30)).toBe(true);
    expect(recordPenalty(b, "x", "duel", "1", "mute", 30)).toBe(false);
    recordPenalty(b, "1", "duel", "1", "rename", 0, "2");
    recordPenalty(b, "2", "duel", "2", "rename", 0, "1");
    expect(recordProfile(b, "2")).not.toContain("礼尚往来");
    recordPenalty(b, "3", "devil", "2", "rename", 0, "1");
    expect(recordProfile(b, "1")).toContain("礼尚往来");
    expect(recordProfile(b, "2")).toContain("礼尚往来");
    expect(b.players["1"]).toMatchObject({
      targets: 1,
      duel: { renamed: 1, renames: 1, muted: 30, games: 0 },
    });
    expect(recordBoard(b, "all", 5)).not.toContain("<@1>");
    expect(recordProfile(b, "1", "duel")).toContain("实际禁言 0.5 分钟");
    expect(recordPenalty(b, "clown", "pressure", "1", "rename", 300)).toBe(true);
    expect(recordProfile(b, "1", "pressure")).toContain("退出后锁名累计 5 分钟");
    expect(recordBoard(b, "all", 5)).not.toContain("<@1>");
    expect(recordProfile(b, "1", "duel")).toContain("实际禁言 0.5 分钟");
    expect(recordBoard(b, "pressure", 12)).not.toContain("<@1>");
  });
  it("以北京时间分日，三胜按天去重", () => {
    const b = emptyRecords();
    const midnight = Date.parse("2026-11-20T16:00:00Z");
    recordMatch(b, "a", result(), midnight - 1);
    recordMatch(b, "b", result("devil"), midnight - 1);
    recordMatch(b, "c", result("pressure"), midnight);
    expect(recordProfile(b, "1")).not.toContain("赶场王");
    for (let i = 0; i < 2; i++) {
      recordMatch(b, `d${i}`, result(), midnight + 1);
      recordMatch(b, `e${i}`, result("devil"), midnight + 2);
    }
    expect(b.players["1"]).toMatchObject({ tripleDays: 1, met: 2 });
    expect(recordProfile(b, "1")).toContain("赶场王");
  });
  it("双方未决不计场次，单方超时不计技巧", () => {
    const b = emptyRecords();
    recordMatch(
      b,
      "1",
      result("duel", { points: 0, scissors: 2, rounds: 2 }, { points: 2, rock: 2, rounds: 2 }, "2"),
      0,
    );
    recordMatch(b, "2", { ...result(), winner: undefined }, 1);
    recordMatch(b, "3", result("duel", { points: 2, rock: 2, rounds: 3 }, { points: 0 }), 2);
    expect(b.players["1"]?.duel).toMatchObject({ games: 2, wins: 1, losses: 1, single: 0 });
    expect(recordProfile(b, "1")).not.toMatch(/今天轮到我|石头到底/);
  });
  it("加压运气评分要求至少十枪且正负区分，零值不授称号，未夺冠的幸存者单独累计", () => {
    const b = emptyRecords();
    recordMatch(
      b,
      "a",
      {
        ...result(
          "pressure",
          { shots: 9, expectedHits: 2, survived: 1 },
          { shots: 10, hits: 1, expectedHits: 0.6 },
        ),
        winner: undefined,
      },
      0,
    );
    expect(recordBoard(b, "pressure", 2)).not.toContain("<@1>");
    expect(recordProfile(b, "2")).toContain("非酋");
    recordMatch(b, "b", result("pressure", { shots: 1 }), 1);
    expect(recordProfile(b, "1")).toContain("欧皇");
    expect(b.players["1"]?.pressure).toMatchObject({ wins: 1, survived: 2, losses: 0 });
    recordMatch(
      b,
      "c",
      result(
        "pressure",
        { shots: 2, hits: 2, expectedHits: 0.004 },
        { shots: 1, expectedHits: 0.4 },
        "2",
      ),
      2,
    );
    expect(recordBoard(b, "pressure", 2)).toContain("+0.00");
    for (const id of ["1", "2"]) expect(recordProfile(b, id)).not.toMatch(/欧皇|非酋/);
  });
  it("34 个榜可分页，平榜按场次后按成员 ID 决定，无额外称号墙", () => {
    const b = emptyRecords();
    for (let i = 1; i <= 11; i++) {
      const id = String(i);
      recordMatch(
        b,
        id,
        { ...result(), players: [id, "99"], stats: { [id]: {}, "99": {} }, winner: id },
        0,
      );
    }
    expect(
      ["duel", "devil", "pressure", "all"].map((s) => boardNames(s as RecordGame | "all").length),
    ).toEqual([8, 8, 13, 5]);
    expect(recordBoard(b, "duel", 1)).toContain("1. <@1>");
    expect(recordBoard(b, "duel", 1, 2)).toContain("11. <@9>");
    expect(recordBoard(b, "duel", 1, 3)).toContain("页码");
    expect(recordBoard(b, "duel", 9)).toContain("榜号");
    recordMatch(b, "tiebreak", result("duel", {}, {}, "1", "11"), 0);
    expect(recordBoard(b, "duel", 1)).toContain("2. <@11>");
    expect(recordBoard(b, "duel", 1)).not.toContain("猜拳之王");
  });
  it("三款游戏全量事件与综合交集可触发 31 个独占及 42 个成就，私密回复不超消息长度", () => {
    const b = emptyRecords();
    recordMatch(
      b,
      "lost",
      result("duel", { points: 0, scissors: 2, rounds: 2 }, { points: 2, rock: 2, rounds: 2 }, "2"),
      0,
    );
    recordMatch(
      b,
      "beaten",
      result("devil", { manual: 1, damageTaken: 4 }, { manual: 1, defeated: true }, "2"),
      0,
    );
    for (let i = 0; i < 40; i++) {
      const rival = String(2 + (i % 5));
      const gesture = [{ rock: 2 }, { scissors: 2 }, { paper: 2 }][i % 3];
      const d =
        i === 3
          ? { rock: 2, paper: 3, scissors: 2, rounds: 7, maxTies: 3, comeback: true }
          : { ...gesture, rounds: 2 };
      recordMatch(
        b,
        `d${i}`,
        result(
          "duel",
          { ...d, points: 2 },
          { points: i === 3 ? 1 : 0, rounds: d.rounds, scissors: d.rounds },
          "1",
          rival,
        ),
        0,
      );
      const v =
        i === 0
          ? { defeated: true }
          : {
              health: 1,
              damageTaken: 5,
              healed: 2,
              tools: 5,
              kinds: 4,
              ejected: 2,
              stolen: true,
              stolenSaw: true,
              medicine: true,
              critical: true,
              reversed: true,
            };
      recordMatch(b, `v${i}`, result("devil", { ...v, manual: 2 }, { manual: 1 }, "1", rival), 0);
      const t = {
        shots: 5,
        expectedHits: 2,
        hits: i < 10 ? 1 : 0,
        loads: i < 5 ? 0 : 1,
        bullets: 1,
        faced: 6,
        duds: 1,
        maxCharge: 5,
        riposteKills: 1,
        unloads: 1,
        quits: i === 10 ? 1 : 0,
      };
      recordMatch(
        b,
        `p${i}`,
        result(
          "pressure",
          t,
          { shots: 2, hits: 1, expectedHits: 0.25 },
          i <= 10 ? rival : "1",
          rival,
        ),
        0,
      );
    }
    recordPenalty(b, "mute", "pressure", "1", "mute", 3600);
    recordPenalty(b, "rn1", "duel", "1", "rename", 0, "2");
    recordPenalty(b, "rn2", "devil", "2", "rename", 0, "1");
    recordPenalty(b, "rn3", "duel", "3", "rename", 0, "1");
    recordPenalty(b, "rn4", "duel", "4", "rename", 0, "1");
    const profile = recordProfile(b, "1");
    const titles = profile
      .split("\n")
      .filter((line) => line.startsWith("独占称号"))
      .flatMap((line) => line.slice(5).split("、"));
    const earned = profile
      .split("\n")
      .filter((line) => line.startsWith("成就称号"))
      .flatMap((line) => line.slice(5).split("、"));
    expect(recordProfile(b, "2")).toContain("非酋");
    expect(new Set([...titles, "非酋"]).size).toBe(31);
    expect(new Set(earned).size).toBe(42);
    expect(profile.length).toBeLessThan(2000);
    expect(profile).not.toContain("<@2>");
  });
});

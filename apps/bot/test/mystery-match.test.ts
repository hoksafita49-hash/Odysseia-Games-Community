import { describe, expect, it } from "vitest";
import { type Match, startMatch, stepMatch } from "../src/mystery/match.js";
import { emptyRecords, recordMatch } from "../src/mystery/records.js";

const first = () => 0;
const last = (n: number) => n - 1;
const pair = ["a", "b"];
function act(m: Match, id: string, action: string, random = last) {
  const json = JSON.stringify(m);
  const result = stepMatch(m, id, action, m.deadline - 1, random);
  expect(result.ok, action).toBe(true);
  expect(JSON.stringify(m)).toBe(json);
  return result.state;
}
function expire(m: Match) {
  const result = stepMatch(m, "", "timeout", m.deadline, last);
  expect(result.ok).toBe(true);
  return result.state;
}
function need<T>(t: T | undefined): T {
  if (t === undefined) throw new Error("缺少待验证状态");
  return t;
}
function publicPart(m: Match) {
  return { deadline: m.deadline, buttons: m.buttons, text: m.text };
}

describe("多人游戏的输入边界", () => {
  it("人数、重复身份与时限", () => {
    expect(() => startMatch("pressure", pair, 0)).toThrow();
    expect(() => startMatch("pressure", Array.from("abcdefg"), 0)).toThrow();
    expect(() => startMatch("duel", ["a", "a"], 0)).toThrow();
    expect(() => startMatch("devil", ["a"], 0)).toThrow();
    const m = startMatch("duel", pair, 0);
    for (const [id, move, now] of [
      ["c", "paper", 1],
      ["a", "submit", 1],
      ["a", "timeout", 30000],
      ["", "timeout", 29999],
      ["a", "paper", 30000],
    ] as const) {
      const r = stepMatch(m, id, move, now);
      expect(r.ok).toBe(false);
      expect(r.state).toBe(m);
    }
  });
});

describe("死斗", () => {
  it("同时出拳，首人不可改拳且公开信息不透露手势，重启后裁决一致", () => {
    const m = startMatch("duel", pair, 0);
    const a = act(m, "a", "paper");
    const b = act(m, "a", "rock");
    expect(publicPart(a)).toEqual(publicPart(b));
    expect(a.stats.a).toEqual({});
    expect(stepMatch(a, "a", "rock", 2).ok).toBe(false);
    const result = act(JSON.parse(JSON.stringify(a)), "b", "rock");
    expect(result.stats.a).toMatchObject({ paper: 1, points: 1, rounds: 1 });
    expect(result.text).toContain("石头");
  });
  it("先输、四次连平、第七轮逆转，结束不重复结算", () => {
    let m = startMatch("duel", pair, 0);
    for (const hand of ["paper", "rock", "rock", "rock", "rock", "scissors", "scissors"]) {
      m = act(act(m, "a", "rock"), "b", hand);
    }
    expect(m).toMatchObject({
      done: true,
      winner: "a",
      loser: "b",
      stats: { a: { points: 2, maxTies: 4, ties: 4, rockPoints: 2, rounds: 7, comeback: true } },
    });
    expect(stepMatch(m, "a", "rock", 1).ok).toBe(false);
    expect(stepMatch(m, "", "timeout", m.deadline).ok).toBe(false);
  });
  it("七轮未决取消且不计战绩", () => {
    let m = startMatch("duel", ["1", "2"], 0);
    for (let i = 0; i < 7; i++) m = act(act(m, "1", "paper"), "2", "paper");
    expect(m.cancelled).toBe(true);
    expect(recordMatch(emptyRecords(), "none", m, m.deadline)).toBe(false);
    expect(m.done).toBe(true);
    expect(m.winner).toBeUndefined();
  });
  it("单方超时判负该轮，双方均超时取消", () => {
    const m = expire(act(startMatch("duel", pair, 0), "b", "paper"));
    expect(m.stats.b).toMatchObject({ points: 1, paperPoints: 1 });
    expect(m.stats.a?.timeouts).toBe(1);
    expect(publicPart(m)).toEqual(
      publicPart(expire(act(startMatch("duel", pair, 0), "b", "scissors"))),
    );
    expect(m.text).toContain("已出拳");
    expect(expire(m)).toMatchObject({ done: true, cancelled: true });
    expect(expire(act(m, "b", "rock"))).toMatchObject({ winner: "b", loser: "a" });
  });
});

type Bag = NonNullable<Match["devil"]>["seats"][string]["inventory"];
function devil(items: Bag, rounds: boolean[], theirs: Bag = []) {
  const m = startMatch("devil", pair, 0, {}, first);
  const d = need(m.devil);
  d.shells = [false, ...rounds];
  need(d.seats.a).inventory = items;
  need(d.seats.b).inventory = theirs;
  return act(m, "a", "self");
}

describe("恶魔轮盘", () => {
  it("开局配额与道具互斥", () => {
    for (const random of [first, last]) {
      const d = need(startMatch("devil", pair, 0, {}, random).devil);
      expect(d.shells).toHaveLength(random === first ? 5 : 8);
      expect(d.shells.filter(Boolean)).toHaveLength(random === first ? 2 : 5);
      for (const seat of Object.values(d.seats)) {
        expect(seat.hp).toBe(4);
        expect(seat.inventory).toHaveLength(random === first ? 2 : 3);
        expect(
          seat.inventory.filter((x) => ["handcuffs", "saw", "adrenaline"].includes(x)).length,
        ).toBeLessThanOrEqual(1);
        expect(
          seat.inventory.filter((x) => ["cigarette", "medicine"].includes(x)).length,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
  it("手机和放大镜仅本人知晓，翻转后情报随弹位更新且不泄露实弹数", () => {
    const base = devil(["phone", "magnifier", "inverter"], [true, false, true]);
    const alt = devil(["phone", "magnifier", "inverter"], [false, true, true]);
    const reveal = (m: Match) => stepMatch(m, "a", "magnifier", 59999);
    const read = reveal(base);
    expect(read.private).toContain("当前：实弹");
    expect(reveal(alt).private).toContain("当前：空弹");
    expect(publicPart(read.state)).toEqual(publicPart(reveal(alt).state));
    const phone = stepMatch(read.state, "a", "phone", 60000, first);
    expect(phone.private).toContain("第 2 发：空弹");
    const flipped = act(phone.state, "a", "inverter");
    expect(flipped.text).toContain("数量暂时隐藏");
    expect(stepMatch(flipped, "a", "intel", 65000).private).toContain("当前：空弹");
    const other = stepMatch(flipped, "b", "intel", 65000);
    expect(other.state).toBe(flipped);
    expect(other.private).toContain("暂无");
    expect(stepMatch(flipped, "b", "self", 70000).ok).toBe(false);
    const moved = act(flipped, "a", "self");
    expect(moved.devil?.turn).toBe("a");
    expect(stepMatch(moved, "a", "intel", moved.deadline - 1).private).toBe("当前：空弹");
  });
  it("手铐只跳一次，换弹轮换先手，超时朝对方开火", () => {
    let m = act(devil(["handcuffs"], [true, false, true]), "a", "handcuffs");
    m = expire(m);
    expect(m.stats.b?.health).toBe(3);
    expect(m.devil).toMatchObject({ turn: "a", cuffed: null });
    m = act(m, "a", "opponent");
    expect(m.devil?.turn).toBe("b");
    m = act(m, "b", "opponent");
    expect(m.devil).toMatchObject({ turn: "b", first: "b" });
    expect(m.devil?.shells).toHaveLength(8);
  });
  it("最终弹位不能用手机和手铐，啤酒退实弹后立即换弹", () => {
    const m = devil(["phone", "handcuffs", "beer"], [true]);
    for (const action of ["phone", "handcuffs"])
      expect(stepMatch(m, "a", action, 50000).ok).toBe(false);
    const n = act(m, "a", "beer");
    expect(n.devil?.turn).toBe("b");
    expect(n.stats.a?.ejected).toBe(1);
  });
  it("用肾上腺素借锯并逆转制胜", () => {
    let m = devil(["adrenaline", "inverter"], [false, true], ["saw"]);
    need(m.devil?.seats.b).hp = 2;
    expect(stepMatch(m, "a", "takebeer", 30000).ok).toBe(false);
    m = act(m, "a", "takesaw");
    expect(m.devil?.seats.b?.inventory).toEqual([]);
    m = act(m, "a", "inverter");
    m = act(m, "a", "opponent");
    expect(m).toMatchObject({
      winner: "a",
      loser: "b",
      stats: {
        a: {
          tools: 3,
          kinds: 3,
          manual: 4,
          steals: 1,
          items: { adrenaline: 1, saw: 1, inverter: 1 },
          effects: { adrenaline: 1, saw: 1, inverter: 1 },
          stolen: true,
          stolenSaw: true,
          reversed: true,
          defeated: true,
        },
        b: { health: 0, damageTaken: 2, stolenFrom: 1 },
      },
    });
  });
  it("一血过期药，药效、失效及有效治疗，绝境与非主动击败", () => {
    const m = devil(["medicine"], [true, true]);
    need(m.devil?.seats.a).hp = 1;
    const recovered = act(m, "a", "medicine", first);
    expect(recovered.stats.a).toMatchObject({ health: 3, healed: 2, medicine: true });
    const dead = act(m, "a", "medicine", last);
    expect(dead.winner).toBe("b");
    expect(dead.stats.b?.defeated).toBeUndefined();
    const cigar = devil(["cigarette"], [true, false]);
    need(cigar.devil?.seats.a).hp = 2;
    const critical = act(cigar, "a", "self");
    expect(critical.stats.a?.critical).toBe(true);
    expect(stepMatch(critical, "a", "surrender", critical.deadline - 1).ok).toBe(false);
    expect(act(critical, "b", "surrender")).toMatchObject({
      winner: "a",
      surrendered: true,
      stats: { b: { quits: 1 } },
    });
    expect(act(cigar, "a", "cigarette").stats.a?.healed).toBe(1);
  });
});

function pressure(users = "abc", redeemers: Record<string, number> = {}) {
  const m = startMatch("pressure", Array.from(users), 0, redeemers, last);
  const p = need(m.pressure);
  p.gun = ["blank", "blank", "blank", "blank", "blank", "live"];
  p.pool = ["dud", "live", "live", "live", "live", "dud", "dud", "live"];
  return m;
}

describe("加压轮盘", () => {
  it("只能当事人操作，连续超时依次降至 25 秒和 10 秒，重启恢复", () => {
    let m = pressure();
    expect(m.deadline).toBe(45000);
    expect(stepMatch(m, "b", "fire", 1).ok).toBe(false);
    m = expire(JSON.parse(JSON.stringify(m)));
    expect(m.deadline).toBe(70000);
    expect(m.pressure?.phase).toBe("choice");
    for (const _id of "abc") m = expire(m);
    expect(m.pressure?.turn).toBe("c");
    m = expire(expire(m));
    expect(m.pressure?.turn).toBe("a");
    expect(m.deadline).toBe(220000);
    expect(m.stats.a?.passes).toBe(1);
  });
  it("两层蓄力装三发，下家须连开，第二枪退弹后交棒", () => {
    let m = pressure();
    for (const id of ["fire", "again", "fire", "again", "fire", "load"]) m = act(m, "a", id);
    expect(m.stats.a).toMatchObject({ maxCharge: 2, bullets: 3, loads: 1, again: 2 });
    expect(m.pressure).toMatchObject({ turn: "b", debt: 2, stake: 270 });
    need(m.pressure).gun = ["blank", "live", "dud", "live", "live", "blank"];
    m = act(m, "b", "fire");
    expect(m.pressure).toMatchObject({ phase: "fire", debt: 1 });
    expect(stepMatch(m, "b", "pass", m.deadline - 1).ok).toBe(false);
    m = act(m, "b", "unload");
    expect(m.pressure).toMatchObject({ turn: "c", phase: "fire", debt: 0 });
    expect(m.stats.b).toMatchObject({ shots: 1, unloads: 1, passes: 1 });
  });
  it("首次退弹后仍须开枪，空枪自动交棒，每人仅一次", () => {
    let m = act(pressure(), "a", "unload");
    expect(m.stats.a).toMatchObject({ unloads: 1, shots: 1, blanks: 1, passes: 1 });
    expect(m.pressure?.turn).toBe("b");
    expect(m.pressure?.gun).toHaveLength(5);
    need(m.pressure).gun = ["blank", "blank", "dud"];
    for (const id of ["b", "c"]) m = act(act(m, id, "fire"), id, "pass");
    expect(stepMatch(m, "a", "unload", m.deadline - 1).ok).toBe(false);
  });
  it("反击只针对加压者，反击目标不能退出或退弹，结束后按发动者顺序继续", () => {
    let m = act(act(pressure(), "a", "fire"), "a", "load");
    need(m.pressure).gun = ["dud", "live", "blank", "blank", "blank", "blank"];
    m = act(m, "b", "fire");
    expect(m.stats.b).toMatchObject({ shots: 1, duds: 1, faced: 2, expectedHits: 1 / 6 });
    m = act(m, "b", "riposte");
    expect(m.pressure?.turn).toBe("a");
    for (const action of ["quit", "unload"])
      expect(stepMatch(m, "a", action, m.deadline - 1).ok).toBe(false);
    m = act(m, "a", "fire");
    expect(m.effects).toEqual([{ user: "a", kind: "mute", seconds: 210 }]);
    expect(m.stats.b).toMatchObject({ ripostes: 1, riposteKills: 1 });
    expect(m.stats.a).toMatchObject({ riposted: 1, hits: 1 });
    expect(m.pressure).toMatchObject({ turn: "c", alive: ["b", "c"] });
    const final = act(m, "c", "quit");
    expect(final.winner).toBe("b");
    expect(final.effects).toEqual([{ user: "c", kind: "clown", seconds: 300 }]);
    expect(final.stats.b?.survived).toBe(1);
  });
  it("带小丑入场的玩家不能再次退出，中弹附加剩余分钟，末局重计退出者惩罚", () => {
    let m = pressure("abc", { b: 154000 });
    need(m.pressure).gun = ["live"];
    m = act(m, "a", "quit");
    expect(m.effects).toEqual([{ user: "a", kind: "clown", seconds: 3600 }]);
    expect(stepMatch(m, "b", "quit", m.deadline - 1).ok).toBe(false);
    m = act(m, "b", "fire");
    expect(m.winner).toBe("c");
    expect(m.effects).toEqual([
      { user: "b", kind: "mute", seconds: 300 },
      { user: "a", kind: "clown", seconds: 300 },
    ]);
  });
  it("长局恢复时不重新延长已到期的小丑昵称", () => {
    const m = pressure();
    need(m.pressure).gun = ["live"];
    const left = act(m, "a", "quit");
    const delayed = stepMatch(left, "", "timeout", 3_700_000, last);
    expect(delayed.state.done).toBe(true);
    expect(delayed.state.effects).toEqual([{ user: "b", kind: "mute", seconds: 180 }]);
  });
  it("弹尽发起投票，过期默认平局，反对票续局，保留原选择", () => {
    let m = pressure();
    const p = need(m.pressure);
    p.pool = [];
    p.gun = ["dud"];
    m = act(m, "a", "fire");
    expect(m.pressure?.phase).toBe("vote");
    expect(m.deadline).toBe(79999);
    const vote = act(m, "b", "agree");
    expect(publicPart(vote)).toEqual(publicPart(m));
    expect(stepMatch(vote, "b", "object", m.deadline - 1).ok).toBe(false);
    const draw = expire(vote);
    expect(draw.done).toBe(true);
    expect(draw.winner).toBeUndefined();
    for (const s of Object.values(draw.stats)) expect(s.survived).toBe(1);
    const resume = act(vote, "c", "object");
    expect(resume.pressure).toMatchObject({ wave: 2, turn: "a", phase: "choice" });
    expect(resume.pressure?.pool).toHaveLength(8);
  });
});

describe("完整对局与结算交接", () => {
  it("逐步重启，死斗、恶魔轮盘和加压轮盘都能结束，战绩只提交一次", () => {
    const ledger = emptyRecords();
    const participants = ["1", "2", "3", "4", "5", "6"];
    const duel = startMatch("duel", participants.slice(0, 2), 0);
    expect(recordMatch(ledger, "nobody", expire(duel), 0)).toBe(false);
    const rounds = act(act(duel, "1", "rock"), "2", "scissors");
    const won = act(act(rounds, "1", "rock"), "2", "scissors");
    expect(recordMatch(ledger, "two", won, 0)).toBe(true);
    expect(recordMatch(ledger, "two", won, 0)).toBe(false);
    expect(ledger.players["1"]?.duel.wins).toBe(1);
    for (let n = 2; n <= 6; n++) {
      const game = n === 2 ? "devil" : "pressure";
      let m = startMatch(game, participants.slice(0, n), 0, {}, last);
      for (let i = 0; i < 80 && !m.done; i++) {
        const r = stepMatch(JSON.parse(JSON.stringify(m)), "", "timeout", m.deadline, last);
        expect(r.ok).toBe(true);
        m = r.state;
      }
      expect(m.done).toBe(true);
      const winner = need(m.winner);
      expect(m.buttons).toEqual([]);
      const id = game + n;
      const before = ledger.players[winner]?.[game].wins ?? 0;
      expect(recordMatch(ledger, id, m, 1000)).toBe(true);
      expect(recordMatch(ledger, id, m, 1000)).toBe(false);
      expect(ledger.players[winner]?.[game].wins).toBe(before + 1);
    }
  });
  it("加压轮盘初始哑弹分布不可从在场名单、按钮、文本、截止时间分辨", () => {
    const a = pressure();
    const b = pressure();
    need(b.pressure).gun = ["blank", "blank", "blank", "blank", "blank", "dud"];
    expect(publicPart(act(a, "a", "fire"))).toEqual(publicPart(act(b, "a", "fire")));
  });
  it("道具说明只读，不改变时限与回合", () => {
    const m = startMatch("devil", pair, 0);
    const r = stepMatch(m, "b", "itemguide", 4);
    expect(r.state).toBe(m);
    expect(r.private).toContain("过期药");
  });
});

describe("道具与结算交界", () => {
  it("借来的锯在退掉最后一发后跨轮保留，不能算作新先手借锯制胜", () => {
    const m = devil(["adrenaline", "beer"], [false], ["saw"]);
    need(m.devil?.seats.a).hp = 2;
    const switched = act(act(m, "a", "takesaw"), "a", "beer");
    const result = act(switched, "b", "opponent");
    expect(result.winner).toBe("b");
    expect(result.stats.b?.stolenSaw).toBe(false);
  });
  it("退掉最后一发时先表决，只有续局才记强制交棒", () => {
    const m = pressure();
    const p = need(m.pressure);
    p.pool = [];
    p.gun = ["live"];
    const ballot = act(m, "a", "unload");
    expect(ballot.pressure?.phase).toBe("vote");
    expect(expire(ballot).stats.a?.passes ?? 0).toBe(0);
    const continued = act(ballot, "c", "object");
    expect(continued.stats.a?.passes).toBe(1);
    expect(continued.pressure).toMatchObject({ turn: "b", phase: "fire" });
  });
});

describe("恶魔轮盘的战绩依据", () => {
  it("翻转空弹后超时自动击败不能算手动逆转；溢出伤害不计入", () => {
    const m = devil(["inverter", "saw"], [false, true]);
    need(m.devil?.seats.b).hp = 1;
    const n = expire(act(act(m, "a", "inverter"), "a", "saw"));
    expect(n.stats.a).toMatchObject({
      manual: 3,
      auto: 1,
      hitOpponent: 1,
      damageDealt: 1,
      reversed: false,
    });
    expect(n.stats.b).toMatchObject({ minHealth: 0, damageTaken: 1 });
  });
  it("翻转后啤酒退出该发，即使下一发手动击败也不算逆转制胜", () => {
    const m = devil(["inverter", "beer"], [false, true]);
    need(m.devil?.seats.b).hp = 1;
    const n = act(act(act(m, "a", "inverter"), "a", "beer"), "a", "opponent");
    expect(n.stats.a).toMatchObject({
      ejected: 1,
      reversed: false,
      effects: { inverter: 1, beer: 1 },
    });
  });
  it("空枪耗锯与满血回复只计使用次数，手铐要确实跳过回合才计效果", () => {
    let m = devil(["saw", "cigarette"], [false, true]);
    m = act(act(act(m, "a", "saw"), "a", "cigarette"), "a", "opponent");
    expect(m.stats.a).toMatchObject({
      items: { saw: 1, cigarette: 1 },
      missOpponent: 1,
      healed: 0,
    });
    expect(m.stats.a?.effects).toBeUndefined();
    let cuffed = act(devil(["handcuffs"], [true, false]), "a", "handcuffs");
    expect(cuffed.stats.a?.effects).toBeUndefined();
    cuffed = act(cuffed, "a", "opponent");
    expect(cuffed.stats.a?.effects).toEqual({ handcuffs: 1 });
  });
});

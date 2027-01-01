import { expect, test } from "vitest";
import { boardEnd, type Color, other, play, square } from "../src/board.js";
import {
  classify,
  type Decision,
  decide,
  naturalLimit,
  type Ply,
  positionKey,
  responsibility,
  type Threat,
} from "../src/rulings.js";
import { move, position } from "./fixtures.js";

function sequence(start: string, notation: string[], n: number) {
  let board = position(start);
  let side: Color = "red";
  const line: Ply[] = [];
  for (const text of Array(n).fill(notation).flat()) {
    const m = move(text);
    const next = play(board, side, m);
    if (!next) throw new Error(`判例走子非法 ${text}`);
    expect(boardEnd(next, other(side))).toBeNull();
    line.push({
      ...m,
      side,
      key: positionKey(next, other(side)),
      threat: classify(board, next, side, m, line.at(-1)),
      capture: !!board[m.to],
    });
    board = next.slice();
    side = other(side);
  }
  return line;
}

test("X1 单方长将须核实三个完整循环，外来首着计入，吃子首着扣除", () => {
  const line = sequence("ke9 Kd0 Rf8", ["f8e8", "e9f9", "e8f8", "f9e9"], 3);
  expect(decide(line.slice(0, 8), null)).toBeNull();
  expect(decide(line.slice(0, 11), null)).toBeNull();
  expect(decide(line, null)).toEqual({ type: "loss", side: "red", article: "23.5.1" });
  const first = line[0];
  if (!first) throw new Error("无首着");
  first.capture = true;
  expect(decide(line, null)).toBeNull();
});

test("X1 单方长捉无根马，红须变，先变解除，第二次不变负", () => {
  const line = sequence("Kd0 ke9 Ra5 hb7", ["a5a7", "b7c5", "a7a5", "c5b7"], 4);
  expect(line[0]?.threat).toMatchObject({ type: "chase", loose: true });
  const obligation = decide(line.slice(0, 12), null);
  expect(obligation).toMatchObject({ type: "change", side: "red", period: 4 });
  if (obligation?.type !== "change") throw new Error("缺少变着提示");
  const next = decide(line.slice(0, 13), obligation);
  if (next?.type !== "change") throw new Error("提前判负");
  expect(
    decide([...line.slice(0, 13), { ...(line[13] as Ply), key: "different" }], next),
  ).toBeNull();
  const third = decide(line.slice(0, 14), next);
  if (third?.type !== "change") throw new Error("提前判负");
  expect(decide(line.slice(0, 15), third)).toMatchObject({ type: "loss", side: "red" });
});

function quietLine(n: number): Ply[] {
  return Array.from({ length: n }, (_, i) => ({
    side: i % 2 ? "black" : "red",
    key: String(i),
    from: 0,
    to: 1,
    capture: false,
    threat: { type: "quiet" },
  }));
}

test("双方允许着，前25回合红变，之后均不变判和", () => {
  const loop = sequence("Kd0 ke9 Hb0 hb9", ["b0c2", "b9c7", "c2b0", "c7b9"], 4);
  expect(decide(loop.slice(0, 12), null)).toMatchObject({ type: "change", side: "red" });
  let rule = decide([...quietLine(50), ...loop.slice(0, 12)], null);
  expect(rule).toMatchObject({ type: "change", side: null });
  for (let i = 13; i <= 16; i++) {
    if (rule?.type !== "change") throw new Error("提前判和");
    rule = decide([...quietLine(50), ...loop.slice(0, i)], rule);
  }
  expect(rule).toEqual({ type: "draw", article: "23.5.2" });
});

test("自然限着分别扣除提请方超过十次的将军，吃子重置", () => {
  const line = quietLine(120);
  expect(naturalLimit(line.slice(1))).toBe(false);
  expect(decide(line, null)).toMatchObject({ type: "draw", article: "22" });
  for (const p of line.slice(0, 22)) p.threat = { type: "check" };
  expect(naturalLimit(line)).toBe(false);
  expect(naturalLimit(line.concat(quietLine(1)))).toBe(true);
  const last = line.at(-1);
  if (!last) throw new Error("无末着");
  last.capture = true;
  expect(naturalLimit(line.concat(quietLine(2)))).toBe(false);
});

test("26.9 相同目标的独捉重于联合捉，未知交换不得猜和", () => {
  const solo: Threat = { type: "chase", rook: true, target: 1, joint: false, loose: true };
  const joint = { ...solo, joint: true };
  expect(responsibility([solo], [joint], 80)).toBe("red");
  expect(responsibility([joint], [solo], 80)).toBe("black");
  expect(responsibility([solo], [solo], 80)).toBeNull();
  expect(responsibility([{ type: "unresolved" }], [solo], 80)).toBe("review");
});

test("假根被牵制，真根可反吃，未过河卒不能作捉", () => {
  for (const [start, type] of [
    ["Kd0 ke9 Re1 re7 hc7 Ra5", "chase"],
    ["Kd0 ke9 re7 hc7 Ra5", "quiet"],
    ["Kd0 ke9 pc7 Ra5", "quiet"],
  ]) {
    if (!start) throw new Error("局面缺失");
    expect(sequence(start, ["a5a7"], 1)[0]?.threat.type).toBe(type);
  }
});
test("23.4 九回合、三点交替、非周期及中途闲着分别审查", () => {
  const line = quietLine(18);
  for (const [i, p] of line.entries()) {
    if (p.side === "red") {
      p.threat = { type: "kill" };
      p.to = (i / 2) % 3;
    }
  }
  expect(decide(line.slice(0, 16), null)).toBeNull();
  expect(decide(line, null)).toMatchObject({ type: "change", article: "23.4", side: "red" });
  const two = line.map((p, i) => ({ ...p, to: i % 4 }));
  expect(decide(two, null)).toBeNull();
  const mixed = line.map((p, i) => ({ ...p, to: i }));
  expect(decide(mixed, null)).toMatchObject({ type: "review", article: "23.4" });
  const first = line[0];
  if (!first) throw new Error("无首着");
  first.threat = { type: "quiet" };
  expect(decide(line, null)).toBeNull();
});

test("特殊变着期吃子且仍将军不能静默清除责任", () => {
  const line = quietLine(19);
  const last = line.at(-1);
  if (!last) throw new Error("无末着");
  last.capture = true;
  last.threat = { type: "check" };
  expect(
    decide(line, { type: "change", article: "23.4", side: "red", period: 0, start: 0, elapsed: 0 }),
  ).toMatchObject({ type: "review" });
});
test("不确定的交换触发审核，禁止猜和或错判责任", () => {
  const line = quietLine(12);
  for (const [i, p] of line.entries()) {
    p.key = String(i % 4);
    if (i % 4 === 0) p.threat = { type: "unresolved" };
  }
  expect(decide(line, null)).toEqual({ type: "review", article: "24-26" });
});

// 独立残局。逐手核对攻击者、目标及变着窗口。
// 以下是当前离线候选的回归记录，争议分支必须停留在待核状态。
const horseCycle = "a8a7 b7c5 a7a5 c5e6 a5a6 e6d8 a6a8 d8b7";
const eightRounds = `${horseCycle} ${horseCycle}`;
const nineRounds = `${eightRounds} a8a7 b7c5`;
const uneven = `${horseCycle} a8a7 b7c5 a7a5 c5e6 a5a6 e6d8 a6a8 d8c6 a8a6 c6e5`;
const base = "Kd0 ke9 Ra8 hb7";
const change = { type: "change", article: "23.4", side: "red", start: 0, period: 8 } as const;
const review = { type: "review", article: "23.4" } as const;
const cases = [
  ["走闲脱离", base, `${nineRounds} a7a4`, ["quiet"], null],
  [
    "第二次仍捉",
    base,
    `${nineRounds} a7a5 c5e6 a5a6`,
    ["chase", "quiet", "chase"],
    { type: "loss", side: "red", article: "23.5.2" },
  ],
  ["对手先改线", base, `${nineRounds} a7a5 c5d7`, ["chase", "quiet"], review],
  ["吃士仍将军", "Kd0 kf9 Ra8 hb7 af7", `${nineRounds} a7f7`, ["check"], review],
  ["九次长捉但不等周期", base, uneven, [], review],
] as const;
test.each(cases)("23.4 残局逐着复核 · %s", (_name, initial, notation, extra, expected) => {
  const line = sequence(initial, notation.split(" "), 1);
  expect(line).toHaveLength(18 + extra.length);
  let ruling: Decision | null = null;
  for (const [i, p] of line.entries()) {
    if (i < 18 && i % 2 === 0) {
      expect(p.threat).toMatchObject({ type: "chase", target: square("b7") });
    } else {
      expect(p.threat.type).toBe(i < 18 ? "quiet" : extra[i - 18]);
    }
    expect(p.capture).toBe(i === 18 && extra[0] === "check");
    ruling = decide(line.slice(0, i + 1), ruling?.type === "change" ? ruling : null);
    if (i === line.length - 1) expect(ruling).toEqual(expected);
    else expect(ruling).toEqual(i < 17 ? null : { ...change, elapsed: i - 17 });
  }
});
test("24～26 条 · 单车捉象，守和要点证据不足时保留待核", () => {
  const line = sequence("Kd0 ke9 Ra5 ee7", ["a5a7", "e7c5", "a7a5", "c5e7"], 3);
  expect(line.filter((p) => p.side === "red").map((p) => p.threat.type)).toEqual(
    Array(6).fill("unresolved"),
  );
  for (let n = 1; n < line.length; n++) expect(decide(line.slice(0, n), null)).toBeNull();
  expect(decide(line, null)).toEqual({ type: "review", article: "24-26" });
});

import { expect, test } from "vitest";
import { type Color, type Kind, other, type Piece, play, square } from "../src/board.js";
import { classify, decide, type Ply, positionKey } from "../src/rulings.js";
import { move } from "./fixtures.js";

// 按《象棋竞赛规则（2020版）》图例独立核对的左右镜像局面。
// 只在测试中读盘面段，生产命令不能任意摆子。
function fromFen(text: string) {
  const board: (Piece | null)[] = [];
  for (const row of text.split("/").reverse()) {
    for (const c of row) {
      if (Number(c)) board.push(...Array(Number(c)).fill(null));
      else {
        const kind = c.toUpperCase().replace("N", "H").replace("B", "E") as Kind;
        board.push({ kind, color: c === c.toUpperCase() ? "red" : "black", id: board.length });
      }
    }
  }
  expect(board).toHaveLength(90);
  return board;
}

const cases = [
  ["图3", "3a5/3k5/4P4/p7p/9/P8/8P/4B4/1r2ARn2/4KAB2", "e2c0 b1c1 c0e2 c1b1", "捉捉捉捉", "和"],
  ["图18", "3a1k3/4a4/4b3b/9/9/4R4/4n4/4rA3/4AK3/9", "e4f4 f9e9 f4e4 e9f9", "将闲闲杀", "和"],
  [
    "图20",
    "2bak3C/4a4/4b4/p1p3rNR/9/2P1pp3/P7P/4B4/4Ac3/2B1KA3",
    "h6i8 g6g8 i8h6 g8g6",
    "杀闲捉闲",
    "红",
  ],
  [
    "图22",
    "3rk1b2/4a2r1/3ab4/5R1N1/9/4p4/9/4B4/4A4/2B1KA3",
    "f6e6 e4f4 e6f6 f4e4",
    "捉闲捉闲",
    "红",
  ],
  [
    "图23",
    "3rkab2/4a4/4b4/9/9/9/7r1/B2A3c1/1N2A1R2/3K3R1",
    "g1g2 h2h1 g2g1 h1h2",
    "捉闲捉闲",
    "红",
  ],
  [
    "图25",
    "2bakn1R1/3ca4/8b/p3p1P1p/cr1n5/5R3/2P1PC2P/2rCB1N2/4A4/2BAK4",
    "f4f5 d5c7 f5f4 c7d5",
    "捉捉捉捉",
    "黑",
  ],
  [
    "参考图23",
    "2bak1c2/4a4/4b4/1r3C3/7np/2P3R2/P3P3P/2N1B4/4Ap3/2B1KA3",
    "f6f8 g9g5 f8f6 g5g9",
    "捉闲捉捉",
    "红",
  ],
  ["参考图26", "2bak4/4a4/c8/R1N1r4/9/9/6p2/4B4/4A4/4KA3", "c6b8 e6e7 b8c6 e7e6", "捉闲捉闲", "红"],
] as const;

function reflect(text: string) {
  return text.replace(/[a-i]/g, (c) => String.fromCharCode(202 - c.charCodeAt(0)));
}

for (const mirror of [false, true]) {
  test.each(cases)(
    `%s ${mirror ? "原向" : "镜像"}逐着分类、重复与责任`,
    (name, fen, notation, types, side) => {
      const startBoard = fromFen(fen);
      let board = mirror
        ? startBoard.map((_, i) => startBoard[i + 8 - 2 * (i % 9)] ?? null)
        : startBoard;
      const orient = (value: string) => (mirror ? reflect(value) : value);
      let color: Color = "red";
      const line: Ply[] = [];
      const start = positionKey(board, color);
      // 常规断言始终执行。仅显式采样时追加预热后的重复分类，无墙钟通过阈值。
      const samples: number[] = [];
      const tags = { check: "将", kill: "杀", quiet: "闲", chase: "捉", unresolved: "待" };
      for (const text of notation.split(" ")) {
        const m = move(orient(text));
        const next = play(board, color, m);
        if (!next) throw new Error(`${name} 非法着 ${text}`);
        const threat = classify(board, next, color, m, line.at(-1));
        if (
          process.env.XIANGQI_TIMING === "1" &&
          !mirror &&
          ["图3", "图20", "图25"].includes(name)
        ) {
          for (let run = 0; run < 5; run++) {
            const begin = performance.now();
            const actual = classify(board, next, color, m, line.at(-1));
            samples.push(performance.now() - begin);
            expect(actual).toEqual(threat);
          }
        }
        const i = line.length;
        // 目标与联合关系来自对图例的独立拆线，额外验证同类别中的不同责任。
        if (name === "图25" || name === "图3" || (name === "参考图23" && i === 3)) {
          const target =
            name === "图25"
              ? ["f9", "f5", "f9", "f4"][i]
              : name === "图3"
                ? i % 2
                  ? "f1"
                  : "g1"
                : "f6";
          if (!target) throw new Error("缺少目标");
          expect(threat).toMatchObject({
            type: "chase",
            target: next[square(orient(target))]?.id,
            joint: name === "图25" && i % 2 === 0,
          });
        }
        line.push({
          ...m,
          side: color,
          threat,
          capture: false,
          key: positionKey(next, other(color)),
        });
        board = next.slice();
        color = other(color);
      }
      if (samples.length) {
        samples.sort((a, b) => a - b);
        const at = (p: number) => samples[Math.ceil(samples.length * p) - 1]?.toFixed(3);
        console.info(
          `${name} 镜像，分类 ${samples.length} 次，P50 ${at(0.5)} ms，P95 ${at(0.95)} ms，最大 ${at(1)} ms`,
        );
      }
      expect(positionKey(board, color)).toBe(start);
      expect(decide(line, null)).toBeNull();
      expect(line.map((p) => tags[p.threat.type]).join("")).toBe(types);
      const lead = Array.from({ length: 50 }, (_, i) => ({
        ...(line[i % 4] as Ply),
        key: String(i),
        capture: i === 49,
      }));
      expect(decide(lead.concat(line, line, line), null)).toMatchObject({
        type: "change",
        side: side === "和" ? null : side === "红" ? "red" : "black",
      });
    },
  );
}

test("图25 纵车作架，底车反取，缺少任何一个协作者都不能完成原交换", () => {
  const board = fromFen(cases[5][1]);
  const m = move("f4f5");
  for (const removed of ["h9", "f3"]) {
    const b = board.slice();
    b[square(removed)] = null;
    const next = play(b, "red", m);
    if (!next) throw new Error("移除协作者后首着非法");
    expect(classify(b, next, "red", m)).not.toMatchObject({
      type: "chase",
      target: board[square("f9")]?.id,
    });
  }
});

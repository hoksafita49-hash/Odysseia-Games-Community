import {
  lockChoice,
  openWindow,
  type Response,
  resolveWindow,
  splitFaces,
  type Window,
  winningShapes,
} from "@odysseia/mahjong";
import { expect, it } from "vitest";

it("两套牌均枚举全部拆法且支持四归二", () => {
  for (const size of [108, 136] as const) {
    const shapes = splitFaces([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6], 0, size);
    expect(shapes.map((s) => s.kind)).toEqual(["sevenPairs", "standard", "standard", "standard"]);
    expect(splitFaces([0, 0, 0, 0, 4, 4, 5, 5, 15, 15, 16, 16, 17, 17], 0, size)).toEqual([
      { kind: "sevenPairs", pairs: [0, 0, 4, 5, 15, 16, 17] },
    ]);
  }
});
it("禁止字顺、跨门、五同、虚副露和复用实体", () => {
  for (const f of [
    [27, 28, 29],
    [7, 8, 9],
    [8, 9, 10],
    [0, 0, 0],
  ])
    expect(splitFaces([...f, 0, 0], 3, 136)).toEqual([]);
  expect(splitFaces([27, 27], 4, 108)).toEqual([]);
  expect(
    winningShapes(
      {
        concealed: [0, 1, 4, 8, 12],
        melds: [
          { kind: "concealedKong", tiles: [16, 17, 18, 19] },
          { kind: "pong", tiles: [20, 21, 22] },
          { kind: "chi", tiles: [24, 28, 32] },
        ],
      },
      136,
    ),
  ).toHaveLength(1);
  expect(() => winningShapes({ concealed: [0, 0], melds: [] }, 136)).toThrow();
  expect(() =>
    winningShapes({ concealed: [], melds: [{ kind: "chi", tiles: [108, 112, 116] }] }, 136),
  ).toThrow();
});
const win = { kind: "win" } as const;
const pong = { kind: "pong", tiles: [4, 5] } as const;
const chi = { kind: "chi", tiles: [0, 8] } as const;
it("只能锁一次，全齐也不早结，迟到与抢杠副露无效", () => {
  const w = openWindow("rob", 0, 6, 100);
  const locked = lockChoice(w, 1, 101, win, [win]);
  expect(locked).not.toBeNull();
  if (!locked) throw Error();
  expect(lockChoice(w, 2, 200, pong, [pong])).toBeNull();
  expect(lockChoice(locked, 1, 102, win, [win])).toBeNull();
  expect(lockChoice(locked, 2, 6100, win, [win])).toBeNull();
  expect(resolveWindow(locked, 6099)).toBeNull();
  expect(resolveWindow(locked, 6100)).toEqual({ kind: "wins", winners: [1] });
  expect(w.choices).toEqual({});
});
it("乱序多响压碰，碰压吃，冲突不按席位吞错", () => {
  for (const order of [
    [1, 2, 3],
    [3, 2, 1],
  ] as const) {
    let w: Window = openWindow("discard", 0, 6, 0);
    for (const seat of order) {
      const choice: Response = seat === 2 ? pong : win;
      w = lockChoice(w, seat, 1, choice, [choice]) ?? w;
    }
    expect(resolveWindow(w, 5999)).toBeNull();
    expect(resolveWindow(w, 6000)).toEqual({ kind: "wins", winners: [1, 3] });
  }
  const w = openWindow("discard", 0, 6, 0);
  expect(resolveWindow({ ...w, choices: { 1: chi, 2: pong } }, 6000)).toEqual({
    kind: "claim",
    seat: 2,
    choice: pong,
  });
  expect(() => resolveWindow({ ...w, choices: { 1: pong, 2: pong } }, 6000)).toThrow();
  expect(lockChoice(w, 2, 0, chi, [chi])).toBeNull();
  expect(resolveWindow(w, 6000)).toEqual({ kind: "pass" });
});

import { expect, it } from "vitest";
import { countSichuan } from "../src/sichuan-visible.js";
import type { MahjongView } from "../src/table-views.js";
import { m2Frames } from "./state-m2.js";

const frames = m2Frames();

function frame(index: number): MahjongView {
  const view = frames[index];
  if (!view) throw Error(`缺少四川投影帧 ${index}`);
  return view;
}

it("M2-R1 真实起手到换牌收窗，方向及本人记录只在授权后出现", () => {
  const start = frame(0);
  const locked = frame(1);
  const declared = frame(2);

  expect(start).toMatchObject({
    variant: "四川麻将",
    stage: "exchange",
    dealer: 0,
    version: 1,
    seconds: 20,
    remaining: 55,
    counts: [14, 13, 13, 13],
    direction: null,
    missing: null,
  });
  expect(start.mine?.hand.concealed).toHaveLength(14);
  expect(start.mine?.locked).toBeNull();
  expect(locked.version).toBe(start.version);
  expect(locked.mine?.locked).toEqual([0, 1, 2]);
  expect(locked.direction).toBeNull();
  expect(locked.mine).not.toHaveProperty("sent");
  expect(locked.mine).not.toHaveProperty("received");

  expect(declared).toMatchObject({
    stage: "declare",
    version: 2,
    direction: 1,
    seconds: 10,
    missing: null,
  });
  expect(declared.mine).toMatchObject({
    locked: null,
    sent: [0, 1, 2],
    received: [12, 13, 14],
    suits: [0, 1, 2],
  });
  expect(declared.mine?.hand.concealed).toEqual(expect.arrayContaining([12, 13, 14]));
  for (const tile of [0, 1, 2]) {
    expect(declared.mine?.hand.concealed).not.toContain(tile);
  }
});

it("M2-R1 缺万值 0、固定截止及换牌记录跨真实快照恢复保持一致", () => {
  const locked = frame(3);
  const restored = frame(4);
  const observer = frame(5);
  const turn = frame(6);

  expect(locked.mine?.locked).toBe(0);
  expect(locked.version).toBe(2);
  expect(locked.seconds).toBe(9);
  expect(restored).toStrictEqual(locked);
  expect(observer.mine).toBeNull();
  expect(observer).not.toHaveProperty("viewerSeat");
  expect(observer.missing).toBeNull();
  expect(observer.direction).toBe(1);
  expect(observer.version).toBe(locked.version);
  expect(observer.seconds).toBe(locked.seconds);

  const { mine, viewerSeat, ...publicFields } = restored;
  expect(mine?.locked).toBe(0);
  expect(viewerSeat).toBe(0);
  expect(observer).toStrictEqual({ ...publicFields, mine: null });

  expect(turn).toMatchObject({
    stage: "turn",
    actor: 0,
    version: 3,
    missing: [0, 2, 2, 2],
  });
  expect(turn.mine).not.toHaveProperty("locked");
  expect(turn.mine).not.toHaveProperty("responses");
  expect(turn.mine?.actions).toContainEqual({ kind: "discard", tile: 3 });
});

it("M2-R1 真实弃牌与碰牌转移满足公开计数和实体守恒", () => {
  const offered = frame(7);
  const claimed = frame(8);
  const second = frame(9);
  const pass = frame(10);

  expect(offered.stage).toBe("response");
  expect(offered.seconds).toBe(6);
  expect(offered.offer).toEqual({ kind: "discard", source: 0, face: 0 });
  expect(offered.river).toEqual([{ seat: 0, face: 0, taken: false }]);
  expect(countSichuan(offered)?.[0]).toBe(1);

  expect(claimed).toMatchObject({ stage: "turn", actor: 1 });
  expect(claimed.river).toEqual([{ seat: 0, face: 0, taken: true }]);
  expect(claimed.melds?.[1]).toEqual([{ kind: "pong", faces: [0, 0, 0] }]);
  expect(countSichuan(claimed)?.[0]).toBe(3);

  expect(second.offer).toEqual({ kind: "discard", source: 1, face: 12 });
  expect(second.viewerSeat).toBe(3);
  expect(second.mine?.responses).toEqual([{ kind: "pass" }, { kind: "win" }]);
  expect(second.river[1]).toEqual({ seat: 1, face: 12, taken: false });
  expect(countSichuan(second)?.[12]).toBe(1);
  expect(pass.mine).toMatchObject({ locked: { kind: "pass" }, responses: [] });
  expect(pass.version).toBe(second.version);
  expect(countSichuan(pass)).toEqual(countSichuan(second));
});

it("M2-R1 首胡批次保留来源，已胡席与普通旁观只见公开数据", () => {
  const continued = frame(11);
  const winner = frame(12);
  const observer = frame(13);

  expect(continued).toMatchObject({
    stage: "turn",
    actor: 3,
    remaining: 54,
    batches: [{ kind: "discard", wins: [{ seat: 2 }] }],
  });
  expect(continued.batches).toStrictEqual([{ kind: "discard", wins: [{ seat: 2 }] }]);
  expect(continued.mine?.sent).toEqual([0, 1, 2]);
  expect(continued.mine).not.toHaveProperty("locked");
  expect(continued.mine).not.toHaveProperty("responses");

  expect(winner.mine).toBeNull();
  expect(observer.mine).toBeNull();
  const { viewerSeat, ...publicWinner } = winner;
  expect(viewerSeat).toBe(2);
  expect(publicWinner).toStrictEqual(observer);

  expect(countSichuan(continued)).toEqual(countSichuan(frame(9)));
  expect(countSichuan(continued)?.[0]).toBe(3);
  expect(countSichuan(continued)?.[12]).toBe(1);
  expect(countSichuan(observer)).toEqual(countSichuan(continued));

  for (const view of [frame(5), winner, observer]) {
    for (const field of [
      "hand",
      "sent",
      "received",
      "passed",
      "locked",
      "responses",
      "actions",
      "wall",
      "hands",
      "replay",
      "journal",
      "input",
      "facts",
      "exchange",
    ]) {
      expect(view).not.toHaveProperty(field);
    }
  }
});

it("M2-R1 固定输入可重现，所有授权帧均能从完整公开快照重建计数", () => {
  expect(frames).toHaveLength(14);
  expect(m2Frames()).toStrictEqual(frames);
  const empty = Array<number>(27).fill(0);

  for (const [index, view] of frames.entries()) {
    const counts = countSichuan(view);
    expect(counts).not.toBeNull();
    expect(counts).toHaveLength(27);
    if (index <= 6) expect(counts).toEqual(empty);
    expect(countSichuan(structuredClone(view))).toEqual(counts);
    expect(view.melds).toHaveLength(4);
    for (const entry of view.river) {
      expect(typeof entry.taken).toBe("boolean");
      expect(entry).not.toHaveProperty("takenBy");
    }
  }
});

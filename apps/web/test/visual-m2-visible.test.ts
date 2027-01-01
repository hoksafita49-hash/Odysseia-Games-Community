import { expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import SichuanFlow from "../src/SichuanFlow.vue";
import { countSichuan } from "../src/sichuan-visible.js";
import type { MahjongView } from "../src/table-views.js";

function table(patch: Partial<MahjongView> = {}): MahjongView {
  return {
    gameId: "M2",
    variant: "四川麻将",
    version: 1,
    stage: "exchange",
    actor: null,
    remaining: 55,
    counts: [14, 13, 13, 13],
    river: [],
    melds: [[], [], [], []],
    offer: null,
    batches: [],
    mine: null,
    busy: false,
    seconds: 20,
    ...patch,
  };
}
const empty: number[] = Array(27).fill(0);
const discard = table({
  stage: "response",
  counts: [13, 13, 13, 13],
  river: [{ seat: 0, face: 4, taken: false }],
  offer: { source: 0, kind: "discard", face: 4 },
});
const pong = table({
  stage: "turn",
  actor: 1,
  counts: [13, 11, 13, 13],
  river: [{ seat: 0, face: 4, taken: true }],
  melds: [[], [{ kind: "pong", faces: [4, 4, 4] }], [], []],
});
const rob: MahjongView = {
  ...pong,
  stage: "response",
  actor: null,
  counts: [13, 10, 13, 13],
  remaining: 51,
  river: [...pong.river, ...[1, 2, 3, 0].map((seat) => ({ seat, face: seat + 9, taken: false }))],
  offer: { source: 1, kind: "rob", face: 4 },
};

it("四川只统计公开实体，换牌私锁、换入换出、缺万与过胡锁不影响计数", () => {
  const hand = { concealed: [0, 1, 2, 3, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40] };
  const locked = table({ mine: { hand, locked: [0, 1, 2] } });
  const declared = table({
    stage: "declare",
    direction: 1,
    mine: { hand, locked: 0, sent: [72, 76, 80], received: [0, 1, 2] },
  });
  for (const v of [table(), locked, declared, { ...declared, mine: null }]) {
    expect(countSichuan(v)).toEqual(empty);
  }
  const turn = table({ stage: "turn", actor: 0, mine: { hand, drawn: 16, passed: false } });
  expect(countSichuan(turn)).toEqual(empty);
  const after = { concealed: hand.concealed.filter((id) => id !== 16) };
  expect(countSichuan({ ...discard, mine: { hand: after, passed: true } })).toEqual(
    countSichuan(discard),
  );
});

it("五万从河移入碰，直接明杠和补杠均为四张，暗杠只核总数", () => {
  const kong = (kind: "addedKong" | "openKong") =>
    [[], [{ kind, faces: [4, 4, 4, 4] }], [], []] as const;
  expect(countSichuan(discard)?.[4]).toBe(1);
  expect(countSichuan(pong)?.[4]).toBe(3);
  expect(countSichuan({ ...pong, remaining: 54, melds: kong("openKong") })?.[4]).toBe(4);
  expect(countSichuan(rob)?.[4]).toBe(3);
  const added: MahjongView = {
    ...rob,
    stage: "turn",
    actor: 1,
    offer: null,
    remaining: 50,
    counts: pong.counts,
    melds: kong("addedKong"),
  };
  expect(countSichuan(added)?.[4]).toBe(4);
  expect(
    countSichuan(
      table({
        stage: "turn",
        actor: 0,
        remaining: 54,
        counts: [11, 13, 13, 13],
        melds: [[{ kind: "concealedKong" }], [], [], []],
      }),
    ),
  ).toEqual(empty);
});

it("同一弃牌双响不增计，继续血战同面再弃独立计数，终局和新局互不污染", () => {
  const next: MahjongView = {
    ...discard,
    stage: "turn",
    actor: 1,
    counts: [13, 14, 13, 13],
    remaining: 54,
    offer: null,
    batches: [{ kind: "discard", wins: [{ seat: 2 }, { seat: 3 }] }],
  };
  expect(countSichuan(next)).toEqual(countSichuan(discard));
  const final: MahjongView = {
    ...next,
    stage: "end",
    actor: null,
    counts: discard.counts,
    river: [...next.river, { seat: 1, face: 4, taken: false }],
    batches: [...(next.batches ?? []), { kind: "discard", wins: [{ seat: 0 }] }],
  };
  expect(countSichuan(final)?.[4]).toBe(2);
  expect(countSichuan(structuredClone(final))).toEqual(countSichuan(final));
  expect(countSichuan(table({ gameId: "下一局" }))).toEqual(empty);
});

it("抢杠双响只有一枚离手牌，中途打开、重连与整局连续观察结果相同", () => {
  const next: MahjongView = {
    ...rob,
    stage: "turn",
    actor: 0,
    offer: null,
    remaining: 50,
    counts: [14, 10, 13, 13],
    batches: [{ kind: "rob", wins: [{ seat: 2 }, { seat: 3 }] }],
  };
  const resume = structuredClone(next);
  const direct = countSichuan(resume);
  expect(direct?.[4]).toBe(3);
  for (const v of [discard, pong, rob, next, next]) expect(countSichuan(v)).not.toBeNull();
  expect(countSichuan(next)).toEqual(direct);
  expect(countSichuan(next)).toEqual(countSichuan(rob));
  expect(countSichuan({ ...next, batches: [{ wins: [{ seat: 2 }, { seat: 3 }] }] })).toBeNull();
  expect(countSichuan({ ...next, remaining: 51 })).toBeNull();
});

it("自摸留在已胡席手中，第二批双响只计同一枚河牌", () => {
  const first = table({
    stage: "turn",
    actor: 1,
    remaining: 54,
    counts: [14, 14, 13, 13],
    batches: [{ kind: "self", wins: [{ seat: 0 }] }],
  });
  expect(countSichuan(first)).toEqual(empty);
  const end: MahjongView = {
    ...first,
    stage: "end",
    actor: null,
    counts: [14, 13, 13, 13],
    river: [{ seat: 1, face: 26, taken: false }],
    batches: [...(first.batches ?? []), { kind: "discard", wins: [{ seat: 2 }, { seat: 3 }] }],
  };
  expect(countSichuan(end)).toEqual([...empty.slice(0, 26), 1]);

  // 只去掉第二批的来源，实体总数仍为 108。不能据此猜测胡牌类型。
  const missing = { wins: [{ seat: 2 }, { seat: 3 }] };
  const incomplete = { ...end, batches: [...(first.batches ?? []), missing] };
  expect(countSichuan(incomplete)).toBeNull();
  Reflect.set(missing, "kind", "unknown");
  expect(countSichuan(incomplete)).toBeNull();
});

it("同一张五万缺少 taken 时不能默认为未领取", () => {
  expect(countSichuan(discard)?.[4]).toBe(1);
  expect(countSichuan({ ...discard, river: [{ seat: 0, face: 4 }] })).toBeNull();
});

it("缺历史、总量异常、越界面码、非法吃牌与重复胡席均不可用", () => {
  const { melds, ...partial } = pong;
  expect(melds).toHaveLength(4);
  expect(countSichuan(partial)).toBeNull();
  expect(countSichuan({ ...pong, river: [] })).toBeNull();
  expect(countSichuan({ ...discard, river: [{ seat: 0, face: 3, taken: false }] })).toBeNull();
  expect(countSichuan({ ...rob, offer: { kind: "rob", source: 0, face: 4 } })).toBeNull();
  expect(countSichuan({ ...pong, counts: [13, 11, 12, 13] })).toBeNull();
  expect(countSichuan({ ...discard, river: [{ seat: 0, face: 27, taken: false }] })).toBeNull();
  expect(
    countSichuan({ ...pong, melds: [[], [{ kind: "chi", faces: [3, 4, 5] }], [], []] }),
  ).toBeNull();
  expect(
    countSichuan({ ...pong, batches: [{ kind: "discard", wins: [{ seat: 2 }, { seat: 2 }] }] }),
  ).toBeNull();
});

it("换牌恢复只有授权方向，缺方向不猜，不重播扣牌或挂载操作", async () => {
  for (const [direction, label] of [
    [1, "换给下家"],
    [2, "对家互换"],
    [3, "换给上家"],
    [null, ""],
  ] as const) {
    const view = table({ stage: "declare", direction });
    const html = await renderToString(createSSRApp(() => h(SichuanFlow, { view, selected: [] })));
    if (label) expect(html).toContain(label);
    else expect(html).not.toMatch(/上家|下家|对家/);
    expect(html).not.toMatch(/sc-flight|sc-back|sc-slots|button|换牌记录/);
  }
});

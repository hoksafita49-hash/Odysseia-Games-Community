/// <reference types="node" />

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { standardEngine as engine, faceOf, standardVersion } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import MahjongTable from "../src/MahjongTable.vue";
import { countVisible } from "../src/mahjong-visible.js";
import type { MahjongView } from "../src/table-views.js";
import { projectionSample } from "./public-samples.js";
import { m1Frames, toM1View } from "./state-m1.js";

const frames = m1Frames();

function frame(index: number): MahjongView {
  const value = frames[index];
  assert.ok(value, `缺少大众麻将投影帧 ${index}`);
  return value;
}

function visible(view: MahjongView) {
  const counts = countVisible(view);
  assert.ok(counts, "完整正式投影不应被判为缺失记录");
  return counts;
}

function sum(values: readonly number[]) {
  return values.reduce((total, value) => total + value, 0);
}

async function render(view: MahjongView) {
  return renderToString(createSSRApp(() => h(MahjongTable, { view })));
}

it("正式发牌和弃牌映射本人实体、公开牌面、来源和合法响应", () => {
  expect(frames).toHaveLength(15);
  expect(m1Frames()).toEqual(frames);

  const initial = frame(0);
  expect(initial).toMatchObject({
    variant: "大众麻将",
    stage: "turn",
    dealer: 0,
    actor: 0,
    viewerSeat: 0,
    remaining: 83,
    counts: [14, 13, 13, 13],
    seconds: 15,
    river: [],
    offer: null,
  });
  expect(initial.mine?.hand.concealed).toHaveLength(14);
  expect(initial.mine?.drawn).toBe(53);
  expect(initial.mine?.actions).toContainEqual({ kind: "discard", tile: 4 });
  expect(visible(initial)).toEqual(Array(34).fill(0));

  const offered = frame(1);
  expect(offered).toMatchObject({
    stage: "response",
    actor: null,
    viewerSeat: 1,
    seconds: 6,
    remaining: 83,
    counts: [13, 13, 13, 13],
    river: [{ seat: 0, face: 1, takenBy: null }],
    offer: { kind: "discard", source: 0, face: 1 },
  });
  expect(offered.mine?.hand.concealed).toHaveLength(13);
  expect(offered.mine?.drawn).toBeNull();
  expect(offered.mine?.locked).toBeNull();
  expect(offered.mine).not.toHaveProperty("responses");

  const pongs = offered.mine?.actions?.filter(
    (a) => a.kind === "respond" && a.choice.kind === "pong",
  );
  expect(pongs).toEqual([
    { kind: "respond", choice: { kind: "pong", tiles: [5, 6] } },
    { kind: "respond", choice: { kind: "pong", tiles: [5, 7] } },
    { kind: "respond", choice: { kind: "pong", tiles: [6, 7] } },
  ]);
  expect(offered.mine?.actions).toContainEqual({
    kind: "respond",
    choice: { kind: "openKong", tiles: [5, 6, 7] },
  });
  expect(visible(offered)[1]).toBe(1);
});

it("锁碰和恢复不泄露私下选择，不改变公开版本或增加公开计数", () => {
  const offered = frame(1);
  const spectator = frame(2);
  const locked = frame(3);
  expect(locked.version).toBe(offered.version);
  expect(locked.mine).toEqual({
    hand: offered.mine?.hand,
    drawn: null,
    locked: { kind: "pong", tiles: [6, 7] },
    actions: [],
  });

  expect(frame(4)).toEqual(spectator);
  expect(frame(5)).toEqual(locked);
  expect(frame(6)).toEqual(spectator);
  expect(spectator.mine).toBeNull();
  expect(spectator).not.toHaveProperty("viewerSeat");
  expect(spectator.result).toBeNull();

  for (const index of [1, 2, 3, 4, 5, 6]) {
    expect(visible(frame(index))).toEqual(visible(offered));
  }
});

it("碰牌领取河牌只计三张，恢复后保留正确实体并推进轮次", () => {
  const claimed = frame(7);
  expect(claimed).toMatchObject({
    stage: "turn",
    actor: 1,
    viewerSeat: 1,
    remaining: 83,
    counts: [13, 11, 13, 13],
    river: [{ seat: 0, face: 1, takenBy: 1 }],
    melds: [[], [{ kind: "pong", faces: [1, 1, 1] }], [], []],
    offer: null,
  });
  expect(claimed.mine?.drawn).toBeNull();
  expect(claimed.mine?.hand.concealed).toContain(5);
  expect(claimed.mine?.hand.concealed).not.toContain(6);
  expect(claimed.mine?.hand.concealed).not.toContain(7);
  expect(claimed.mine?.actions).toHaveLength(11);
  expect(claimed.mine?.actions?.every((a) => a.kind === "discard")).toBe(true);
  expect(visible(claimed)[1]).toBe(3);
  expect(sum(visible(claimed))).toBe(3);
  expect(visible(frame(8))).toEqual(visible(claimed));

  const discarded = frame(9);
  expect(discarded.river).toEqual([
    { seat: 0, face: 1, takenBy: 1 },
    { seat: 1, face: 2, takenBy: null },
  ]);
  expect(discarded.offer).toEqual({ kind: "discard", source: 1, face: 2 });
  expect(sum(visible(discarded))).toBe(4);

  const next = frame(10);
  expect(next.actor).toBe(2);
  expect(next.viewerSeat).toBe(2);
  expect(next.remaining).toBe(82);
  expect(next.mine?.drawn).toBe(54);
  expect(next.mine?.actions).toContainEqual({ kind: "discard", tile: 54 });
  expect(visible(next)).toEqual(visible(discarded));
});

it("补杠提议不借用末河，抢杠窗全过后只增加第四张", () => {
  const turn = frame(11);
  expect(turn.actor).toBe(1);
  expect(turn.mine?.actions).toContainEqual({ kind: "addedKong", tile: 5 });

  const rob = frame(12);
  expect(rob.offer).toEqual({ kind: "rob", source: 1, face: 1 });
  expect(rob.river.at(-1)).toEqual({ seat: 0, face: 14, takenBy: null });
  expect(rob.mine).toBeNull();
  expect(rob.melds?.[1]).toEqual([{ kind: "pong", faces: [1, 1, 1] }]);
  expect(visible(rob)).toEqual(visible(turn));
  expect(visible(rob)[1]).toBe(3);

  const added = frame(13);
  expect(added.stage).toBe("turn");
  expect(added.actor).toBe(1);
  expect(added.remaining).toBe(rob.remaining - 1);
  expect(added.mine?.drawn).toBe(0);
  expect(added.river).toEqual(rob.river);
  expect(added.melds?.[1]).toEqual([{ kind: "addedKong", faces: [1, 1, 1, 1] }]);
  expect(visible(added)[1]).toBe(4);
  expect(sum(visible(added))).toBe(sum(visible(rob)) + 1);
  expect(visible(frame(14))).toEqual(visible(added));
});

it("逐帧校验公开数量守恒，旁观不含本人信息或服务端内部数据", () => {
  for (const view of frames) {
    const counts = visible(view);
    expect(counts).toHaveLength(34);
    expect(counts.every((n) => Number.isInteger(n) && n >= 0 && n <= 4)).toBe(true);

    const hiddenKongs =
      view.melds?.flat().filter((meld) => meld.kind === "concealedKong").length ?? 0;
    expect(view.remaining + sum(view.counts) + sum(counts) + hiddenKongs * 4).toBe(136);

    for (const key of [
      "state",
      "table",
      "log",
      "journal",
      "seed",
      "wall",
      "players",
      "deadline",
      "phase",
      "input",
      "eventSeq",
      "stateVersion",
    ]) {
      expect(view).not.toHaveProperty(key);
    }
    if (view.mine) {
      expect(Object.keys(view.mine).sort()).toEqual(["actions", "drawn", "hand", "locked"]);
      expect(Object.keys(view.mine.hand)).toEqual(["concealed"]);
    } else {
      expect(view).not.toHaveProperty("viewerSeat");
      expect(JSON.stringify(view)).not.toMatch(/"(concealed|actions|locked|drawn|tiles)":/);
    }
  }
});

it("暗杠只公开种类，权威投影和适配结果不共享可变实体数组", () => {
  const initial = engine.init(
    {
      gameId: "视觉隔离暗杠",
      ruleVersion: standardVersion,
      mode: "free",
      timing: "standard",
    },
    { now: 0, random: (max) => max - 1 },
  ).state;
  const owner = engine.project(initial, 3);
  const view = toM1View(owner, 3, 0);
  const action = view.mine?.actions?.find((a) => a.kind === "concealedKong");
  assert.ok(action);
  assert.ok(view.mine);
  view.mine.hand.concealed.length = 0;
  expect(owner.mine?.hand.concealed).toHaveLength(14);

  const step = engine.reduce(
    initial,
    {
      gameId: owner.gameId,
      seat: 3,
      expectedVersion: owner.version,
      actionId: "暗杠一次",
      action,
    },
    {
      now: 100,
      random: () => {
        throw new Error("暗杠补牌不应重新洗牌");
      },
    },
  );
  assert.ok(step);

  const raw = engine.project(step.state, null);
  assert.ok(raw.mine === null, "观战原始投影必须满足 mine === null");
  expect(raw.players[3].melds).toStrictEqual([{ kind: "concealedKong" }]);

  const ownerAfter = engine.project(step.state, 3);
  assert.ok(owner.mine && ownerAfter.mine && action.kind === "concealedKong");
  const face = faceOf(action.tile);
  const tiles = owner.mine.hand.concealed.filter((tile) => faceOf(tile) === face);
  expect(new Set(tiles).size).toBe(4);
  expect(ownerAfter.mine.hand.melds).toStrictEqual([{ kind: "concealedKong", tiles }]);
  expect(ownerAfter.players).toStrictEqual(raw.players);

  for (const seat of [0, 1, 2] as const) {
    const before = engine.project(initial, seat);
    const after = engine.project(step.state, seat);
    expect(after.players).toStrictEqual(raw.players);
    assert.ok(before.mine && after.mine);
    assert.ok(isDeepStrictEqual(after.mine, before.mine), "非行动席的私有投影不得改变");
  }

  const spectator = toM1View(raw, null, 100);
  expect(spectator.mine).toBeNull();
  expect(spectator.melds?.[3]).toEqual([{ kind: "concealedKong" }]);
  expect(visible(spectator)).toEqual(Array(34).fill(0));
  expect(toM1View(owner, 3, 15000).seconds).toBe(0);
});

it("仅多种不同吃法展开，单种吃法仍可选且不替玩家响应", async () => {
  const single = projectionSample("同面吃牌", false);
  const multiple = projectionSample("三种吃法", false);
  assert.ok(single && multiple);
  const one = await render(single);
  expect(one.match(/data-move="chi"/g)).toHaveLength(1);
  expect(one).toContain("吃 1万 2万");
  expect(one).not.toContain("mj-run-art");
  expect(one).not.toContain("种吃法");
  const many = await render(multiple);
  expect(many).toContain("3 种吃法可选");
  expect(many.match(/class="mj-run-art"/g)).toHaveLength(3);
  expect(many.match(/data-move="chi"/g)).toHaveLength(3);
  for (const html of [one, many]) {
    expect(html).toContain('data-move="pass"');
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toMatch(/<button[^>]* disabled[^>]*>确认<\/button>/);
  }
  for (const view of [
    { ...multiple, seconds: 0 },
    { ...multiple, mine: null },
  ]) {
    const inactive = await render(view);
    expect(inactive).not.toContain("mj-guide");
    expect(inactive).not.toContain("mj-run-art");
    expect(inactive).not.toContain("data-move=");
  }
});

it("真实组件接收本人、旁观、恢复与补杠投影，领取牌不重复渲染", async () => {
  const initial = await render(frame(0));
  expect(initial).toContain("m-hand");
  expect(initial).toContain("摸到5筒 · 选牌后确认");
  expect(initial.match(/class="mj-drawn"/g)).toHaveLength(1);
  expect(initial.match(/aria-pressed="false"/g)?.length).toBeGreaterThanOrEqual(14);

  const waiting = await render(frame(1));
  expect(waiting).toContain("1 号打出 2万");
  expect(waiting).toContain("确认后锁定");
  expect(waiting.match(/data-move="pong"/g)).toHaveLength(1);
  expect(waiting).toContain(">碰</button>");
  expect(waiting.match(/data-move="openKong"/g)).toHaveLength(1);

  const locked = await render(frame(5));
  expect(locked).toContain("已锁定，等待统一揭晓");
  expect(locked).not.toContain("mj-guide");
  expect(locked).not.toContain('data-move="pong"');
  expect(locked).not.toContain('data-move="openKong"');

  const claimed = await render(frame(7));
  expect(claimed).toContain("选一张手牌后确认");
  expect(claimed).not.toContain("摸到");
  const publicClaim = await render(frame(8));
  expect(publicClaim).not.toContain("mj-guide");
  expect(publicClaim).not.toContain("m-hand");
  expect(publicClaim.match(/aria-label="2万"/g)).toHaveLength(3);

  const publicRob = await render(frame(12));
  expect(publicRob).toContain("2 号补杠 2万");
  expect(publicRob).not.toContain("m-hand");

  const publicKong = await render(frame(14));
  expect(publicKong.match(/aria-label="2万"/g)).toHaveLength(4);
  expect(publicKong).not.toContain("m-hand");
});

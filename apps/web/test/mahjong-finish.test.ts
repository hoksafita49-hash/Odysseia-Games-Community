import { describe, expect, it, vi } from "vitest";
import { createRenderer, h, nextTick, shallowRef, ssrContextKey } from "vue";
import type { FreeRoom } from "../src/free-room.js";
import MahjongFinishPulse from "../src/MahjongFinishPulse.vue";
import {
  createMahjongFinishReader,
  mahjongFinishStep,
  mahjongScenes,
} from "../src/mahjong-action.js";

const draw = vi.hoisted(() => vi.fn<(props: object) => void>());
vi.mock("../src/MahjongArt.vue", () => ({
  default: (props: object) => {
    draw({ ...props });
    return null;
  },
}));

const base = {
  game: "m1",
  mode: "free",
  roomId: "r",
  gameId: "g",
  epoch: 4,
  self: 1,
  host: 0,
  readyEpoch: 2,
  timing: "标准",
  members: ([0, 1, 2, 3] as const).map((seat) => ({
    seat,
    displayName: "合成席",
    online: true,
    ready: false,
    reconnectUntil: null,
  })),
} as const;
const turn = {
  ...base,
  phase: "playing",
  version: 15,
  stateVersion: 7,
  frame: {
    epoch: 4,
    game: "m1",
    view: {
      gameId: "g",
      variant: "大众麻将",
      viewerSeat: 1,
      stage: "turn",
      actor: 0,
      seconds: 15,
      version: 7,
      remaining: 80,
      busy: false,
      offer: null,
      counts: [14, 13, 13, 13],
      river: [],
      mine: { hand: { concealed: Array.from({ length: 13 }, (_, i) => i) } },
    },
  },
} satisfies FreeRoom;
const finished = {
  ...base,
  phase: "finished",
  version: 16,
  summary: "未胡牌，本局落败",
  mahjongWin: { kind: "self", version: 8, seats: [0] },
} satisfies FreeRoom;
const before = mahjongFinishStep(turn);
const after = mahjongFinishStep(finished);

const rob = {
  ...turn,
  frame: {
    ...turn.frame,
    view: {
      ...turn.frame.view,
      stage: "response",
      actor: null,
      offer: { kind: "rob", source: 0, face: 1 },
      melds: [[{ kind: "pong", faces: [1, 1, 1] }], [], [], []],
      mine: { hand: turn.frame.view.mine.hand, locked: { kind: "win" } },
    },
  },
} satisfies FreeRoom;
const robbed = {
  ...finished,
  summary: "胡牌获胜",
  mahjongWin: { kind: "rob", version: 8, seats: [1, 2] },
} satisfies FreeRoom;

const discard = {
  ...turn,
  frame: {
    ...turn.frame,
    view: {
      ...turn.frame.view,
      stage: "response",
      actor: null,
      offer: { kind: "discard", source: 0, face: 1 },
      counts: [13, 13, 13, 13],
      river: [{ seat: 0, face: 1, takenBy: null }],
    },
  },
} satisfies FreeRoom;
const multi = {
  ...finished,
  summary: "胡牌获胜",
  mahjongWin: { kind: "discard", source: 0, version: 8, seats: [1, 2] },
} satisfies FreeRoom;

describe("大众麻将 M16、M19、M32 免费房终局", () => {
  it.each([
    { label: "自摸", theme: 8, start: turn, end: finished, names: [] },
    { label: "抢杠胡", theme: 10, start: rob, end: robbed, names: [] },
    { label: "一炮多响", theme: 15, start: discard, end: multi, names: ["2 号位", "3 号位"] },
    {
      label: "一炮多响",
      theme: 15,
      start: {
        ...discard,
        frame: {
          ...discard.frame,
          view: {
            ...discard.frame.view,
            offer: { ...discard.frame.view.offer, source: 2 },
            river: [{ seat: 2, face: 1, takenBy: null }],
          },
        },
      },
      end: { ...multi, mahjongWin: { ...multi.mahjongWin, source: 2, seats: [0, 1, 3] } },
      names: ["1 号位", "2 号位", "4 号位"],
    },
  ])(
    "$label 同一 Vue 实例只绘制一次，逐席标出 $names，恢复到终局不绘制",
    async ({ start, end, label, theme, names }) => {
      vi.useFakeTimers();
      draw.mockClear();
      const root = {};
      const text: string[] = [];
      const visible = new Set<object>();
      const { createApp } = createRenderer<object, object>({
        createElement: (tag) => ({ tag }),
        createText: () => ({}),
        createComment: () => ({}),
        parentNode: () => root,
        nextSibling: () => null,
        patchProp() {},
        insert(el, parent) {
          if (parent === root && "tag" in el) visible.add(el);
        },
        remove(el) {
          visible.delete(el);
        },
        setText() {},
        setElementText(_, value) {
          if (value) text.push(value);
        },
      });
      const frame = shallowRef(mahjongFinishStep(start));
      const app = createApp(() => {
        const step = frame.value;
        return step ? h(MahjongFinishPulse, { key: step.scope, step }) : null;
      });
      app.provide(ssrContextKey, {});
      const show = async (room: FreeRoom | null) => {
        frame.value = room && mahjongFinishStep(room);
        await nextTick();
      };
      app.mount(root);
      try {
        expect(draw).not.toHaveBeenCalled();
        expect(text).toEqual([]);
        await show(end);
        expect(draw).toHaveBeenCalledExactlyOnceWith({ label, theme, duration: 420 });
        const expected = names.length ? ["胡牌", ...names] : [];
        expect(text).toEqual(expected);
        await vi.advanceTimersByTimeAsync(419);
        await show(end);
        await show({ ...end, version: 17 });
        if (names.length) expect(visible.size).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        if (names.length) expect(visible.size).toBe(0);
        await show(null);
        await show(end);
        expect(draw).toHaveBeenCalledTimes(1);
        expect(text).toEqual(expected);
        expect(visible.size).toBe(0);
      } finally {
        app.unmount();
        vi.useRealTimers();
      }
    },
  );

  it("只使用公开判据，其他席也能看到同一事件，重复推送和迟帧不能复播", () => {
    const read = createMahjongFinishReader();
    expect(before).not.toBeNull();
    expect(Object.keys(before ?? {}).sort()).toEqual([
      "actor",
      "phase",
      "revision",
      "scope",
      "version",
    ]);
    expect(read(before)).toBeNull();
    expect(read(before)).toBeNull();
    expect(read(after)).toEqual({ index: 15, name: "自摸", theme: 8, seats: [0] });
    expect(read(after)).toBeNull();
    expect(read(before)).toBeNull();
    expect(read(after)).toBeNull();
    expect(read(mahjongFinishStep({ ...finished, version: 17 }))).toBeNull();
    expect(mahjongScenes[15]?.m1.trigger).toBe("self");
    expect(mahjongScenes[15]?.m2.trigger).toBe("self");
    expect(mahjongScenes[16]?.m1.trigger).toBeNull();
  });

  it("初入终局、断线恢复、缺事件、跨订阅与跳版均静默", () => {
    const fresh = createMahjongFinishReader();
    expect(fresh(after)).toBeNull();
    expect(fresh(before)).toBeNull();
    expect(fresh(after)).toBeNull();
    const resumed = createMahjongFinishReader();
    expect(resumed(before)).toBeNull();
    expect(resumed(null)).toBeNull();
    expect(resumed(after)).toBeNull();
    const { mahjongWin, ...legacy } = finished;
    const cases: FreeRoom[] = [
      { ...legacy, summary: "自摸" },
      { ...finished, game: "m2" },
      { ...finished, epoch: 5 },
      { ...finished, self: 2 },
      { ...finished, roomId: "新房" },
      { ...finished, gameId: "新局" },
      { ...finished, version: 18 },
      { ...finished, mahjongWin: { ...mahjongWin, version: 9 } },
      { ...finished, mahjongWin: { ...mahjongWin, seats: [1] } },
    ];
    for (const room of cases) {
      const read = createMahjongFinishReader();
      expect(read(before)).toBeNull();
      expect(read(mahjongFinishStep(room))).toBeNull();
    }
  });

  it("私锁与抢杠窗不能冒充自摸，恢复到摸打后仍可播放新事件", () => {
    for (const kind of ["discard", "rob"] as const) {
      const frame = {
        ...turn.frame,
        view: {
          ...turn.frame.view,
          stage: "response" as const,
          actor: null,
          offer: { kind, source: 0, face: 1 },
          mine: { hand: turn.frame.view.mine.hand, locked: { kind: "win" as const } },
        },
      };
      const read = createMahjongFinishReader();
      expect(read(mahjongFinishStep({ ...turn, frame }))).toBeNull();
      expect(read(after)).toBeNull();
      expect(read(null)).toBeNull();
      expect(read(before)).toBeNull();
      expect(read(after)?.name).toBe("自摸");
    }
  });

  it("M19 不缓存牌面或私锁，抢杠多响按同一事件保留所有胜席", () => {
    const open = mahjongFinishStep({
      ...rob,
      frame: { ...rob.frame, view: { ...rob.frame.view, mine: turn.frame.view.mine } },
    });
    const locked = mahjongFinishStep(rob);
    expect(locked).toEqual(open);
    expect(locked).toEqual({ ...before, actor: null, robSource: 0 });
    for (const seats of [[1], [1, 2], [1, 2, 3]]) {
      const read = createMahjongFinishReader();
      const end = mahjongFinishStep({ ...robbed, mahjongWin: { ...robbed.mahjongWin, seats } });
      expect(read(open)).toBeNull();
      expect(read(locked)).toBeNull();
      expect(read(end)).toEqual({ index: 18, name: "抢杠胡", theme: 10, seats });
      expect(read(locked)).toBeNull();
      expect(read(end)).toBeNull();
    }
    expect(mahjongScenes[18]?.m2.trigger).toBe("rob");
    expect(mahjongScenes.filter((s) => s.m1.trigger === "rob").map((s) => s.id)).toEqual(["M19"]);
  });

  it("M19 只认同订阅相邻的抢杠窗和终版，点炮、换局、恢复及错误胜席全部静默", () => {
    const open = mahjongFinishStep(rob);
    const end = mahjongFinishStep(robbed);
    expect(mahjongFinishStep({ ...rob, frame: { ...rob.frame, epoch: 3 } })).toBeNull();
    expect(mahjongFinishStep({ ...rob, gameId: "旧局" })).toBeNull();
    expect(mahjongFinishStep({ ...rob, self: 3 })).toBeNull();
    const lockedDiscard = mahjongFinishStep({
      ...rob,
      frame: {
        ...rob.frame,
        view: {
          ...rob.frame.view,
          offer: { ...rob.frame.view.offer, kind: "discard" },
        },
      },
    });
    for (const previous of [null, before, lockedDiscard]) {
      const read = createMahjongFinishReader();
      expect(read(previous)).toBeNull();
      expect(read(end)).toBeNull();
    }
    const { mahjongWin } = robbed;
    const invalid: FreeRoom[] = [
      { ...robbed, roomId: "另房" },
      { ...robbed, gameId: "另局" },
      { ...robbed, epoch: 5 },
      { ...robbed, self: 2 },
      { ...robbed, version: 17 },
      { ...robbed, mahjongWin: { ...mahjongWin, version: 9 } },
      ...[[], [0], [2, 2], [1, 4], [1, 2, 3, 0]].map((seats) => ({
        ...robbed,
        mahjongWin: { ...mahjongWin, seats },
      })),
    ];
    for (const room of invalid) {
      const read = createMahjongFinishReader();
      expect(read(open)).toBeNull();
      expect(read(mahjongFinishStep(room))).toBeNull();
    }
  });

  it("M32 只用公开弃牌窗，双响和三响各一次，抢杠多响只进入 M19", () => {
    const open = mahjongFinishStep(discard);
    const locked = mahjongFinishStep({
      ...discard,
      frame: { ...discard.frame, view: { ...discard.frame.view, mine: rob.frame.view.mine } },
    });
    expect(open).toEqual({ ...before, actor: null, discardSource: 0 });
    expect(locked).toEqual(open);
    for (const seats of [
      [1, 2],
      [1, 2, 3],
    ]) {
      const read = createMahjongFinishReader();
      const end = mahjongFinishStep({ ...multi, mahjongWin: { ...multi.mahjongWin, seats } });
      expect(read(open)).toBeNull();
      expect(read(locked)).toBeNull();
      expect(read(end)).toEqual({ index: 31, name: "一炮多响", theme: 15, seats });
      expect(read(open)).toBeNull();
      expect(read(end)).toBeNull();
      const claim = createMahjongFinishReader();
      expect(claim(mahjongFinishStep(rob))).toBeNull();
      expect(
        claim(mahjongFinishStep({ ...robbed, mahjongWin: { ...robbed.mahjongWin, seats } })),
      ).toEqual({ index: 18, name: "抢杠胡", theme: 10, seats });
      expect(claim(end)).toBeNull();
    }
  });

  it("M32 缺同源、同局或双版本相邻的证据时静默，单席或重复胜席不可替代多响", () => {
    const open = mahjongFinishStep(discard);
    const end = mahjongFinishStep(multi);
    for (const prior of [null, before, mahjongFinishStep(rob)]) {
      const read = createMahjongFinishReader();
      expect(read(prior)).toBeNull();
      expect(read(end)).toBeNull();
    }
    const { mahjongWin } = multi;
    const invalid: FreeRoom[] = [
      { ...multi, epoch: 5 },
      { ...multi, roomId: "另房" },
      { ...multi, gameId: "另局" },
      { ...multi, self: 3 },
      { ...multi, version: 17 },
      { ...multi, mahjongWin: { ...mahjongWin, version: 9 } },
      { ...multi, mahjongWin: { ...mahjongWin, source: 3 } },
      ...[[], [1], [1, 1], [0, 1], [2, 4]].map((seats) => ({
        ...multi,
        mahjongWin: { ...mahjongWin, seats },
      })),
    ];
    for (const room of invalid) {
      const read = createMahjongFinishReader();
      expect(read(open)).toBeNull();
      expect(read(mahjongFinishStep(room))).toBeNull();
    }
  });
});

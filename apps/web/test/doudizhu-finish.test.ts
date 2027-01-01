import { expect, it, onTestFinished, vi } from "vitest";
import { createRenderer, h, nextTick, shallowRef, ssrContextKey } from "vue";
import DoudizhuFinishPulse, { doudizhuFinishStep } from "../src/DoudizhuFinishPulse.vue";
import type { FreeRoom } from "../src/free-room.js";
import { motionKey } from "../src/table-visual.js";

const draw = vi.hoisted(() => vi.fn<(kind: string) => void>());
const removed = vi.hoisted(() => vi.fn());
vi.mock("../src/PokerEffect.vue", () => ({
  default: (props: { kind: string }) => {
    draw(props.kind);
    return h("i", { onVnodeUnmounted: () => removed() });
  },
}));
vi.mock("../src/PokerCard.vue", () => ({ default: () => null }));

const base = {
  roomId: "r",
  gameId: "g",
  game: "d1",
  mode: "free",
  epoch: 2,
  readyEpoch: 1,
  timing: "标准",
  host: 0,
  self: 0,
  members: ([0, 1, 2] as const).map((seat) => ({
    seat,
    displayName: "合成席",
    ready: false,
    online: true,
    reconnectUntil: null,
  })),
} as const;
const turn = {
  ...base,
  phase: "playing",
  version: 62,
  stateVersion: 59,
  frame: {
    game: "d1",
    epoch: 2,
    view: {
      gameId: "g",
      version: 59,
      phase: "play",
      actor: 0,
      landlord: 0,
      viewerSeat: 0,
      busy: false,
      seconds: 18,
      bottom: [0, 1, 2],
      counts: [2, 17, 17],
      multipliers: [],
      table: null,
      played: Array.from({ length: 18 }, (_, i) => i),
      self: { seat: 0, hand: [53, 52], choice: null },
    },
  },
} satisfies FreeRoom;
const end = {
  ...base,
  phase: "finished",
  version: 63,
  summary: "本局获胜",
  doudizhuRocket: { version: 60, seat: 0 },
} satisfies FreeRoom;

function mount(
  initial: FreeRoom,
  { hidden = false, local = false, system = false } = {},
  motion = { matches: system },
) {
  const page = Object.assign(new EventTarget(), { hidden });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", { matchMedia: () => motion });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === motionKey && local ? "1" : null),
  });
  draw.mockClear();
  removed.mockClear();
  const root = {};
  const renderer = createRenderer<object, object>({
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    parentNode: () => root,
    nextSibling: () => null,
    patchProp() {},
    insert() {},
    remove() {},
    setText() {},
    setElementText() {},
  });
  const frame = shallowRef(doudizhuFinishStep(initial));
  const app = renderer.createApp(() => {
    const step = frame.value;
    return step ? h(DoudizhuFinishPulse, { key: step.scope, step }) : null;
  });
  app.provide(ssrContextKey, {});
  onTestFinished(() => {
    app.unmount();
    vi.unstubAllGlobals();
  });
  app.mount(root);
  return async (room: FreeRoom | null) => {
    frame.value = room && doudizhuFinishStep(room);
    await nextTick();
  };
}

it("D1 末手只留公开标记，同局换页播一次，重复、回退和准备更新不重播", async () => {
  expect(Object.keys(doudizhuFinishStep(turn) ?? {}).sort()).toEqual([
    "phase",
    "remaining",
    "revision",
    "scope",
    "seat",
    "version",
  ]);
  const show = mount(turn);
  await show(turn);
  expect(draw).not.toHaveBeenCalled();
  await show(end);
  expect(draw).toHaveBeenCalledExactlyOnceWith("rocket");
  document.dispatchEvent(new Event("visibilitychange"));
  await nextTick();
  for (const room of [end, turn, end, { ...end, version: 64 }, null, end]) await show(room);
  expect(draw).toHaveBeenCalledTimes(1);
});

it("D1 初入终局、切席、断线、跳版和矛盾提示都不能补播", async () => {
  const show = mount(end);
  await show(turn);
  await show(end);
  const { doudizhuRocket, ...legacy } = end;
  const cases: FreeRoom[] = [
    { ...legacy, summary: "王炸" },
    { ...end, self: 2 },
    { ...end, roomId: "r2" },
    { ...end, gameId: "g2" },
    { ...end, epoch: 3 },
    { ...end, game: "m1" },
    { ...end, version: 64 },
    { ...end, doudizhuRocket: { ...doudizhuRocket, seat: 1 } },
    { ...end, doudizhuRocket: { ...doudizhuRocket, version: 61 } },
    { ...end, members: end.members.map((m) => ({ ...m, online: false })) },
  ];
  for (const room of cases) {
    await show(null);
    await show(turn);
    await show(room);
  }
  for (const patch of [{ counts: [1, 17, 17] }, { played: [52] }, { actor: 1 }]) {
    await show(null);
    await show({ ...turn, frame: { ...turn.frame, view: { ...turn.frame.view, ...patch } } });
    await show(end);
  }
  await show(null);
  await show(turn);
  await show(null);
  await show(end);
  expect(draw).not.toHaveBeenCalled();
});

it.each([{ hidden: true }, { local: true }, { system: true }])(
  "D1 末手王炸隐藏或减动时静默，恢复不补播 %o",
  async (mode) => {
    const show = mount(turn, mode);
    await show(end);
    expect(draw).not.toHaveBeenCalled();
    Object.assign(document, { hidden: false });
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    await show(turn);
    await show(end);
    expect(draw).not.toHaveBeenCalled();
  },
);

it.each(["减动", "换桌"])("D1 王炸播放中%s立即卸载、释放监听，关闭减动不重播", async (reason) => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  const add = vi.spyOn(motion, "addEventListener");
  const remove = vi.spyOn(motion, "removeEventListener");
  const show = mount(turn, {}, motion);
  await show(end);
  expect(draw).toHaveBeenCalledExactlyOnceWith("rocket");
  expect(removed).not.toHaveBeenCalled();
  if (reason === "减动") {
    motion.matches = true;
    motion.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
    await nextTick();
  } else await show(null);
  expect(removed).toHaveBeenCalledTimes(1);
  expect(add).toHaveBeenCalledExactlyOnceWith("change", expect.any(Function));
  expect(remove).toHaveBeenCalledExactlyOnceWith("change", add.mock.calls[0]?.[1]);
  motion.matches = false;
  motion.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  await show(end);
  expect(draw).toHaveBeenCalledTimes(1);
});

const four = {
  ...turn,
  frame: {
    ...turn.frame,
    view: {
      ...turn.frame.view,
      counts: [4, 17, 17],
      self: { ...turn.frame.view.self, hand: [50, 48, 51, 49] },
      played: turn.frame.view.played.slice(0, 16),
    },
  },
} satisfies FreeRoom;
const bombEnd = {
  ...base,
  phase: "finished",
  version: 63,
  summary: "本局获胜",
  doudizhuBomb: { seat: 0, version: 60 },
} satisfies FreeRoom;

it("D1 四张余牌要有对应末手炸弹确认，不能借王炸、摘要或旧终局播放", async () => {
  const show = mount(bombEnd);
  const { doudizhuBomb, ...plain } = bombEnd;
  for (const next of [
    end,
    { ...plain, summary: "炸弹" },
    { ...bombEnd, version: 64 },
    { ...end, doudizhuBomb },
    { ...bombEnd, doudizhuBomb: { seat: 0, version: 61 } },
    { ...bombEnd, doudizhuBomb: { seat: 1, version: 60 } },
  ]) {
    await show(null);
    await show(four);
    await show(next);
  }
  await show(null);
  await show(turn);
  await show(bombEnd);
  expect(draw).not.toHaveBeenCalled();
  await show(null);
  await show(four);
  await show(bombEnd);
  expect(draw).toHaveBeenCalledExactlyOnceWith("bomb");
  document.dispatchEvent(new Event("visibilitychange"));
  await nextTick();
  for (const v of [four, bombEnd, null, bombEnd]) await show(v);
  expect(draw).toHaveBeenCalledTimes(1);
});

it("D1 末手普通炸弹播放中开启减动立即停止，恢复不重播", async () => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  const show = mount(four, {}, motion);
  await show(bombEnd);
  expect(draw).toHaveBeenCalledExactlyOnceWith("bomb");
  motion.matches = true;
  motion.dispatchEvent(Object.assign(new Event("change"), { matches: true }));
  await nextTick();
  expect(removed).toHaveBeenCalledTimes(1);
  motion.matches = false;
  motion.dispatchEvent(Object.assign(new Event("change"), { matches: false }));
  await show(bombEnd);
  expect(draw).toHaveBeenCalledTimes(1);
});

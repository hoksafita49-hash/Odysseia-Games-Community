import { afterEach, expect, it, vi } from "vitest";
import { createRenderer, h, shallowReactive } from "vue";
import type { FreeRoom } from "../src/free-room.js";
import type { SocialProps } from "../src/social/contract.js";
import { turnWindow } from "../src/social/turn.js";
import { useSocial } from "../src/social/useSocial.js";

const { render } = createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  parentNode: () => null,
  nextSibling: () => null,
  patchProp() {},
  insert() {},
  remove() {},
  setText() {},
  setElementText() {},
});
const root = {};
afterEach(() => {
  render(null, root);
  vi.unstubAllGlobals();
});

function drawer(width: number, height: number) {
  const send = vi.fn(async () => ({ ok: true }));
  const props = shallowReactive<SocialProps>({
    turnWindow: null,
    urgent: false,
    send,
    feed: {
      scope: "同一桌",
      self: 1,
      context: {
        game: "x1",
        phase: "playing",
        mode: "friends",
        free: true,
        role: "player",
        quick: true,
      },
      messages: [],
      records: [],
      canText: true,
      canInteract: true,
      allowedPhrases: [],
      allowedEmojis: [],
    },
  });
  vi.stubGlobal("window", {
    matchMedia: (q: string) => ({
      matches:
        (q.includes("(max-width: 1023px)") && width <= 1023) ||
        (q.includes("(max-height: 540px)") && height <= 540),
    }),
  });
  vi.stubGlobal("document", new EventTarget());
  let social!: ReturnType<typeof useSocial>;
  render(
    h({
      setup() {
        social = useSocial(props);
        return () => null;
      },
    }),
    root,
  );
  social.open.value = true;
  social.draft.value = "这局结束再来";
  return { props, open: social.open, draft: social.draft };
}

// 仅构造宿主判断当前操作所需的投影字段。本人固定在一号席。
function opportunity(game: FreeRoom["game"], view: object) {
  return turnWindow({ phase: "playing", self: 1, frame: { game, view } } as FreeRoom);
}

it.each(["fh5", "fh8"] as const)("%s 仅放弃的反制不打断聊天，有无懈可击时才收起", (game) => {
  const { props, open, draft } = drawer(844, 390);
  const pass = { type: "pass" };
  const self = { seat: 1, actions: [pass] };
  props.turnWindow = opportunity(game, { stage: "counter", self });
  expect(props.turnWindow).toBeNull();
  expect(open.value).toBe(true);
  props.turnWindow = opportunity(game, {
    stage: "counter",
    self: { ...self, actions: [{ type: "respond" }, pass] },
  });
  expect(props.turnWindow).toBe("counter");
  expect(open.value).toBe(false);
  expect(draft.value).toBe("这局结束再来");
  expect(opportunity(game, { stage: "respond", self })).toBe("respond");
});

it.each([
  [390, 844],
  [844, 390],
  [1100, 500],
])("覆盖式聊天在 %i×%i 本人行棋时只收一次，保留草稿且不发送", (width, height) => {
  const { props, open, draft } = drawer(width, height);
  const move = { seat: 1, red: 0, turn: "black", legal: [{ from: "h9", to: "g7" }] };
  props.turnWindow = opportunity("x1", move);
  expect(open.value).toBe(false);
  open.value = true;
  props.feed = { ...props.feed };
  props.turnWindow = opportunity("x1", { ...move, seconds: 19, busy: true });
  expect(open.value).toBe(true);
  props.turnWindow = opportunity("x1", { ...move, turn: "red" });
  expect(open.value).toBe(true);
  props.turnWindow = opportunity("x1", move);
  expect(open.value).toBe(false);
  expect(draft.value).toBe("这局结束再来");
  expect(props.send).not.toHaveBeenCalled();
});

it("桌面侧栏不挡普通行棋，原有短应答仍优先且不丢草稿", () => {
  const { props, open, draft } = drawer(1440, 900);
  props.turnWindow = opportunity("x1", { seat: 1, red: 1, turn: "red", legal: [{}] });
  expect(props.turnWindow).toBe("move");
  expect(open.value).toBe(true);
  props.urgent = true;
  expect(open.value).toBe(false);
  expect(draft.value).toBe("这局结束再来");
});

it("等别人出牌不收，轮到本人出牌才收，换版或刷新不再打断", () => {
  const { props, open } = drawer(390, 844);
  const play = { actor: 1, self: { seat: 1 }, phase: "play" };
  props.turnWindow = opportunity("d1", { ...play, actor: 2 });
  expect(open.value).toBe(true);
  props.turnWindow = opportunity("d1", play);
  expect(open.value).toBe(false);
  open.value = true;
  props.turnWindow = opportunity("d1", { ...play, seconds: 11, version: 6 });
  expect(open.value).toBe(true);
  expect(opportunity("d1", { ...play, phase: "double" })).toBeNull();
  expect(opportunity("d1", { ...play, self: null })).toBeNull();
  expect(opportunity("d1", { ...play, phase: "call" })).toBe("call");
  expect(opportunity("d1", { ...play, phase: "rob" })).toBe("rob");
});

it("四川换牌、定缺和打牌分别让出位置，锁定万筒条的零值也算已提交", () => {
  const { props, open } = drawer(844, 390);
  props.turnWindow = opportunity("m2", { stage: "exchange", mine: {} });
  expect(open.value).toBe(false);
  open.value = true;
  const choose = { stage: "declare", mine: { suits: [0, 1, 2] } };
  props.turnWindow = opportunity("m2", choose);
  expect(open.value).toBe(false);
  expect(opportunity("m2", { ...choose, mine: { ...choose.mine, locked: 0 } })).toBeNull();
  for (const game of ["m1", "m2"] as const) {
    const move = { actor: 1, stage: "turn", mine: { actions: [{ kind: "discard", tile: 2 }] } };
    expect(opportunity(game, move)).toBe("turn");
    expect(opportunity(game, { ...move, actor: 0 })).toBeNull();
    expect(opportunity(game, { ...move, mine: null })).toBeNull();
  }
});

it("派对桌只看本人普通操作，剪线、拆除仍走短应答", () => {
  const fog = { actor: 1, phase: "play", legal: ["play"] };
  expect(opportunity("fog", { game: fog })).toBe("play");
  expect(opportunity("fog", { game: { ...fog, phase: "cut" } })).toBeNull();
  const fuse = { actor: 1, stage: "turn", self: { seat: 1, actions: [{ type: "draw" }] } };
  expect(opportunity("fuse", fuse)).toBe("turn");
  expect(opportunity("fuse", { ...fuse, stage: "defuse" })).toBeNull();
  expect(opportunity("fuse", { ...fuse, self: null })).toBeNull();
});

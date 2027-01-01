import {
  sichuanEngine as engine,
  sichuanFreeRoom as room,
  type Seat,
  type SichuanAction,
  seats,
} from "@odysseia/mahjong";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRenderer, h, markRaw, nextTick } from "vue";
import GameTable, { type TableIntent } from "../src/GameTable.js";
import { createMahjongCueReader, mahjongScenes } from "../src/mahjong-action.js";

// 测试随机源对基础牌序做少量交换。默认顺换、缺条，庄暗杠后尾补可自摸，
// 两个下家都听同一张牌。直接自摸和杠后出牌共用这一个真实开局。
function openRound(
  setup: "dealer" | "claim" | "flower" | "kongDiscard" | "later" = "dealer",
  exchangeIndex: 0 | 1 | 2 = 0,
) {
  const swaps = new Map([
    [107, 56],
    [69, 39],
    [68, 7],
    [65, 35],
    [64, 3],
    [61, 43],
    [60, 11],
    [58, 27],
    [57, 23],
  ]);
  // 碰杠分支让席 3 有直杠或碰后补杠的选择，另外两席仍可在实摸后抢杠。
  const supplement = setup === "flower" || setup === "kongDiscard";
  if (setup === "claim" || supplement) swaps.set(53, 28).set(54, 29).set(55, 30);
  if (setup === "claim") swaps.set(62, 56);
  // 席 3 直杠后尾补可胡。若先碰再弃八筒，下一轮实摸另一张八筒，补杠后也可胡。
  if (supplement) swaps.set(107, 43).set(67, 15).set(66, 31).set(65, 56);
  // 席 1 改听三筒，席 3 杠后可以打出这张原手牌，不必打补牌本身。
  if (setup === "kongDiscard") swaps.set(40, 23);
  // 庄放弃补摸自摸并打掉补牌。下一圈从墙头摸到同面另一张。
  if (setup === "later") swaps.set(59, 56);
  let dealer = true;
  let now = 0;
  let seq = 0;
  let state = room.init("m2-battle", "standard", {
    now,
    random(limit) {
      if (dealer) {
        dealer = false;
        return 0;
      }
      return swaps.get(limit - 1) ?? limit - 1;
    },
  }).state;
  const view = (seat: Seat | null = null) => room.project(state, seat, now);
  function play(seat: Seat, action: SichuanAction) {
    const { gameId, version } = view(seat);
    const step = room.act(
      state,
      "battle",
      seat,
      {
        type: "act",
        roomId: "battle",
        gameId,
        expectedVersion: version,
        actionId: `act-${++seq}`,
        action,
      },
      { now, random: () => 0 },
    );
    if (!step) throw Error(`四川测试动作被拒绝 ${action.kind}`);
    state = step.state;
  }
  function lastPass(seat: Seat) {
    const timer = engine.timer(state);
    if (!timer || timer.deadline - now !== 6000) throw Error("响应窗截止漂移");
    now = timer.deadline - 1;
    play(seat, { kind: "respond", choice: { kind: "pass" } });
    restore();
    expect(engine.timer(state)).toEqual(timer);
    expect(engine.timeout(state, timer, { now, random: () => 0 })).toBeNull();
  }
  function close() {
    const timer = engine.timer(state);
    if (!timer) throw Error("缺少四川测试窗口");
    now = timer.deadline;
    const step = engine.timeout(state, timer, { now, random: () => exchangeIndex });
    if (!step) throw Error("四川测试收窗失败");
    state = step.state;
  }
  function restore() {
    state = room.restore(JSON.parse(JSON.stringify(engine.snapshot(state))));
  }
  // 仅在测试端核对实际裁决。渲染器只接收免费房的逐席投影。
  function confirmBonus(name: "自摸" | "杠上花" | "杠上炮" | "抢杠胡", present = true) {
    const batch = engine.project(state, null).batches.at(-1);
    if (!batch?.wins.length) throw Error("缺少胡牌批次");
    for (const win of batch.wins) expect(win.score.bonuses[name]).toBe(present ? 1 : undefined);
  }
  return { view, play, close, restore, confirmBonus, lastPass };
}

function round(...args: Parameters<typeof openRound>) {
  const table = openRound(...args);
  const { view, play, close } = table;
  for (const seat of seats) {
    const mine = view(seat).mine;
    if (!mine) throw Error("缺少换牌手牌");
    play(seat, { kind: "swap", tiles: mine.hand.concealed.slice(0, 3) });
  }
  close();
  for (const seat of seats) play(seat, { kind: "missing", suit: 2 });
  close();
  return table;
}

// 挂载真实的订阅宿主、麻将桌、公共动效与四川流程。只读渲染结果，不画画布或读取存储。
vi.mock("../src/DoudizhuTable.vue", () => ({ default: () => null }));
vi.mock("../src/XiangqiTable.vue", () => ({ default: () => null }));
vi.mock("../src/TableSeat.vue", () => ({ default: () => null }));
vi.mock("../src/TableTools.vue", () => ({ default: () => null }));
vi.mock("../src/MahjongArt.vue", () => ({
  default: (p: { label: string }) => h("span", { class: "test-art" }, p.label),
}));

type Node = { parent: Node | null; children: Node[]; props: Record<string, unknown>; text: string };
function make(text = ""): Node {
  return markRaw({ parent: null, children: [], props: {}, text });
}
function remove(child: Node) {
  if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
  child.parent = null;
}
function insert(child: Node, parent: Node, anchor?: Node | null) {
  remove(child);
  child.parent = parent;
  parent.children.splice(
    anchor ? parent.children.indexOf(anchor) : parent.children.length,
    0,
    child,
  );
}
const { render } = createRenderer<Node, Node>({
  createElement: () => make(),
  createText: make,
  createComment: make,
  parentNode: (n) => n.parent,
  nextSibling: (n) => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  patchProp(n, key, _, v) {
    n.props[key] = v;
  },
  insert,
  remove,
  insertStaticContent(html, p, a) {
    const n = make(html);
    insert(n, p, a);
    return [n, n];
  },
  setText(n, text) {
    n.text = text;
  },
  setElementText(n, text) {
    n.text = text;
    n.children = [];
  },
});
const root = make();
const submit = vi.fn<(intent: TableIntent) => void>();
beforeEach(() => {
  submit.mockClear();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal("document", new EventTarget());
});
afterEach(() => {
  render(null, root);
  vi.unstubAllGlobals();
});

function find(node: Node, name: string): Node | undefined {
  if (String(node.props.class).split(" ").includes(name)) return node;
  for (const child of node.children) {
    const result = find(child, name);
    if (result) return result;
  }
  return undefined;
}

async function show(view: ReturnType<typeof room.project>, epoch = 1, stale = false) {
  const frame = { epoch, game: "m2", view } as const;
  const audience = { epoch, game: frame.game, gameId: view.gameId, seat: view.viewerSeat ?? null };
  const table = h(GameTable, { frame, audience, onSubmit: submit });
  render(table, root);
  await nextTick();
  const flow = find(root, "sc-flow");
  if (stale) {
    expect(flow).toBeUndefined();
    expect(find(root, "m-table")?.props["aria-busy"]).toBe("true");
  } else if (!flow) throw Error("川麻流程未挂载");
  return {
    title: find(root, "test-art")?.text,
    seats: flow?.props?.["data-win"],
    notice: find(root, "sc-win"),
    hand: !!find(root, "m-hand"),
  };
}

async function finish(node: Node | undefined, event: "onAnimationend" | "onAnimationcancel") {
  const handler = node?.props[event];
  if (typeof handler !== "function") throw Error("缺少批次清理回调");
  handler({ target: node, currentTarget: node });
  await nextTick();
}

const silent = { title: undefined, seats: undefined, notice: undefined };

async function switchBack() {
  for (const hidden of [true, false]) {
    Object.assign(document, { hidden });
    document.dispatchEvent(new Event("visibilitychange"));
    await nextTick();
  }
}

const buttons = (name: string) =>
  find(root, name)?.children.filter((n) => typeof n.props.onClick === "function") ?? [];
async function click(node?: Node) {
  const handler = node?.props.onClick;
  if (typeof handler !== "function" || node?.props.disabled) throw Error("缺少可用按钮");
  handler();
  await nextTick();
}

it("换入同面三张，按显示位置点中第二张只出原实体，摸牌归位且空响应不代发", async () => {
  const { view, play } = round();
  const start = view(0);
  expect(start.mine?.hand.concealed.slice(-3)).toEqual([12, 13, 14]);
  await show(start);
  const hand = () => buttons("m-hand");
  expect(hand()[1]?.props["aria-label"]).toBe("2 · 4万");
  expect(hand().at(-1)?.props.title).toBe("新摸牌");
  await click(hand()[1]);
  await switchBack();
  await show(view(0));
  expect(hand()[1]?.props["aria-pressed"]).toBe(true);
  await click(buttons("moves").at(-1));
  expect(submit.mock.calls[0]?.[0]).toEqual({
    game: "m2",
    gameId: start.gameId,
    expectedVersion: start.version,
    action: { kind: "discard", tile: 13 },
  });
  play(0, { kind: "discard", tile: 13 });
  await show(view(0));
  expect(find(root, "mj-drawn")).toBeUndefined();
  expect(hand()[10]?.props["aria-label"]).toBe("11 · 5筒");
  expect(find(root, "moves")).toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("切屏保留同窗换牌与定缺万的选择，恢复私锁不重投、不提前公开", async () => {
  const { view, play, close, restore } = openRound();
  await show(view(0));
  for (const tile of buttons("m-hand").slice(0, 3)) await click(tile);
  await switchBack();
  await show(view(0));
  expect(buttons("m-hand").filter((n) => n.props["aria-pressed"])).toHaveLength(3);
  expect(submit).not.toHaveBeenCalled();
  await click(buttons("moves").at(-1));
  expect(submit).toHaveBeenCalledTimes(1);
  const swap = submit.mock.calls[0]?.[0];
  if (swap?.game !== "m2" || swap.action.kind !== "swap") throw Error("未提交换牌");
  expect(swap.expectedVersion).toBe(view(0).version);
  play(0, swap.action);
  restore();
  await show(view(0), 2);
  expect(view(0).mine).toMatchObject({ locked: swap.action.tiles });
  expect(
    find(root, "sc-slots")?.children.filter((n) =>
      String(n.props.class).split(" ").includes("filled"),
    ),
  ).toHaveLength(3);
  expect(find(root, "sc-note")).toBeUndefined();
  expect(find(root, "moves")).toBeUndefined();
  close();
  await show(view(0), 2);
  const wan = () => buttons("moves").find((n) => n.props["data-suit"] === 0);
  await click(wan());
  await switchBack();
  await show(view(0), 2);
  expect(find(root, "sc-flight")).toBeUndefined();
  expect(wan()?.props["aria-pressed"]).toBe(true);
  expect(submit).toHaveBeenCalledTimes(1);
  await click(buttons("moves").at(-1));
  const choice = submit.mock.calls[1]?.[0];
  if (choice?.game !== "m2" || choice.action.kind !== "missing") throw Error("未提交定缺");
  expect(choice.expectedVersion).toBe(view(0).version);
  expect(choice.action.suit).toBe(0);
  play(0, choice.action);
  restore();
  await show(view(0), 3);
  expect(find(root, "sc-choice")?.text).toBe("缺万");
  expect(find(root, "moves")).toBeUndefined();
  await switchBack();
  await show(view(1), 4);
  expect(find(root, "sc-choice")).toBeUndefined();
  expect(find(root, "sc-counts")).toBeDefined();
  await show(view(), 4);
  expect(view().missing).toBeNull();
  expect(find(root, "sc-counts")).toBeUndefined();
  expect(find(root, "sc-choice")).toBeUndefined();
  expect(find(root, "sc-guide")).toBeUndefined();
  expect(submit).toHaveBeenCalledTimes(2);
});

it.each([
  { suit: 0, name: "万" },
  { suit: 1, name: "筒" },
] as const)(
  "缺$name 只提示当前本人，切回仍可见，失去操作权或转入响应时清除",
  async ({ suit, name }) => {
    const { view, play, close, restore } = openRound();
    close();
    play(0, { kind: "missing", suit });
    close();
    const dealer = view(0);
    if (!dealer.mine || !("actions" in dealer.mine)) throw Error("缺少本人操作");
    const discard = dealer.mine.actions[0];
    if (discard?.kind !== "discard") throw Error("缺少首弃");
    const count = dealer.mine.actions.length;
    await show(dealer);
    await switchBack();
    const hint = `先打缺门 · ${name}子还剩 ${count} 张`;
    expect(find(root, "sc-guide")?.text).toBe(hint);
    await show({ ...dealer, busy: true });
    expect(find(root, "sc-guide")).toBeUndefined();
    const offline = { ...dealer, seats: seats.map((i) => ({ name: `席 ${i}`, offline: i === 0 })) };
    await show(offline);
    expect(find(root, "sc-guide")).toBeUndefined();
    await show({ ...dealer, seconds: 0 });
    expect(find(root, "sc-guide")).toBeUndefined();
    // 同窗迟到的旧秒数不能重新开放本席操作。
    await show(dealer);
    expect(find(root, "sc-guide")).toBeUndefined();
    expect(find(root, "moves")).toBeUndefined();
    restore();
    await show(view(0), 2);
    expect(find(root, "sc-guide")?.text).toBe(hint);
    for (const seat of [1, null] as const) {
      await show(view(seat), 3);
      expect(find(root, "sc-guide")).toBeUndefined();
    }
    await show(view(0), 4);
    play(0, discard);
    expect(view().stage).toBe("response");
    await show(view(0), 4);
    expect(find(root, "sc-guide")).toBeUndefined();
    expect(submit).not.toHaveBeenCalled();
  },
);

it("M36 → M17 → M16 暗杠后连胡，已胡原席只读，下一批独立播放并在重订阅时停止", async () => {
  const { view, play, restore, confirmBonus } = round();
  expect(await show(view(0))).toMatchObject({ ...silent, hand: true });
  expect(find(root, "sc-guide")).toBeUndefined();
  play(0, { kind: "concealedKong", tile: 16 });
  expect(view().melds[0]).toEqual([{ kind: "concealedKong" }]);
  expect(await show(view(0))).toMatchObject({ title: "暗杠", seats: undefined });
  play(0, { kind: "self" });
  confirmBonus("杠上花");
  confirmBonus("自摸");
  const first = view(0);
  expect(first.mine).toBeNull();
  expect(first.batches).toEqual([{ kind: "self", wins: [{ seat: 0 }] }]);
  const one = await show(first);
  expect(one).toMatchObject({ title: "杠上花", seats: "0", hand: false });
  expect(one.notice?.text).toContain("第 1 批");
  expect(find(root, "sc-guide")?.text).toBe("你已胡 · 3 家继续血战");
  restore();
  expect((await show(view(0))).notice === one.notice).toBe(true);
  play(1, { kind: "self" });
  const second = view(0);
  expect(second.actor).toBe(2);
  const two = await show(second);
  expect(two).toMatchObject({ title: "自摸", seats: "1", hand: false });
  expect(two.notice?.text).toContain("第 2 批");
  for (const event of ["onAnimationend", "onAnimationcancel"] as const) {
    await finish(one.notice, event);
    expect(find(root, "sc-flow")?.props["data-win"]).toBe("1");
  }
  expect(two.notice === one.notice).toBe(false);
  await finish(two.notice, "onAnimationend");
  expect(find(root, "sc-win")).toBeUndefined();
  await switchBack();
  expect(find(root, "sc-guide")?.text).toBe("你已胡 · 2 家继续血战");
  expect(find(root, "moves")).toBeUndefined();
  expect(find(root, "m-exchange")).toBeUndefined();
  const same = await show(second);
  expect(same.notice).toBeUndefined();
  expect(same.seats).toBeUndefined();
  restore();
  expect(await show(view(0), 2)).toMatchObject({ ...silent, hand: false });
  expect(find(root, "sc-guide")?.text).toBe("你已胡 · 2 家继续血战");
  expect(await show(view(), 3)).toMatchObject(silent);
  expect(find(root, "sc-guide")?.text).toBe("2 家继续血战");
  const active = view(2);
  expect(await show(active, 4)).toMatchObject({ ...silent, hand: true });
  expect(find(root, "moves")).toBeDefined();
  expect(find(root, "sc-guide")?.text).toBe("2 家继续血战");
  if (!active.mine || !("actions" in active.mine)) throw Error("缺少续局操作");
  const discard = active.mine.actions.find((a) => a.kind === "discard");
  if (!discard) throw Error("缺少续局弃牌");
  play(2, discard);
  expect(view(0).offer).toMatchObject({ kind: "discard", source: 2 });
  expect(await show(view(0), 5)).toMatchObject({ ...silent, hand: false });
  const status = find(root, "m-bar")
    ?.children.flatMap((n) => n.children)
    .find((n) => n.props.role === "status");
  expect(status?.children.map((n) => n.text).join("")).toContain("3 号打出");
  expect(find(root, "sc-guide")?.text).toBe("你已胡 · 2 家继续血战");
  expect(find(root, "moves")).toBeUndefined();
  expect(submit).not.toHaveBeenCalled();
});

it("重连首帧、跨版补帧和迟到旧帧不补播，原席重连后仍可看新一批", async () => {
  const { view, play, restore } = round();
  const start = view();
  await show(start);
  play(0, { kind: "concealedKong", tile: 16 });
  play(0, { kind: "self" });
  const first = view();
  expect(await show(first)).toMatchObject(silent);
  restore();
  expect(await show(view(0), 2)).toMatchObject(silent);
  play(1, { kind: "self" });
  const second = view(0);
  expect(await show(second, 2)).toMatchObject({ title: "自摸", seats: "1", hand: false });
  restore();
  expect(await show(view(), 3)).toMatchObject(silent);
  expect(await show(first, 3, true)).toMatchObject(silent);
  expect(await show(view(), 3)).toMatchObject(silent);
});

it.each([
  { winners: [1], title: "胡", id: "M38", epoch: 2 },
  { winners: [2, 1], title: "一炮多响", id: "M32", epoch: 2 },
  { winners: [1], title: "杠上炮", id: "M18", epoch: 1 },
  { winners: [2, 1], title: "一炮多响", id: "M32", epoch: 1 },
] as const)("$id 杠后弃牌，订阅 $epoch 收窗提示", async ({ winners, title, epoch }) => {
  const { view, play, restore, close, confirmBonus } = round();
  // 单响跟随本人从锁胡到只读，双响由同一观战者观察两个私锁。
  const viewer = winners.length === 1 ? 1 : null;
  expect(await show(view(viewer))).toMatchObject(silent);
  play(0, { kind: "concealedKong", tile: 16 });
  expect((await show(view(viewer))).title).toBe("暗杠");
  play(0, { kind: "discard", tile: 52 });
  const open = view();
  expect(open.offer?.kind).toBe("discard");
  expect(await show(view(viewer))).toMatchObject(silent);
  for (const seat of winners) {
    play(seat, { kind: "respond", choice: { kind: "win" } });
    expect(view()).toEqual(open);
    expect(await show(view(viewer))).toMatchObject(silent);
  }
  restore();
  const locked = view(viewer);
  if (viewer === null) expect(locked.mine).toBeNull();
  else expect(locked.mine).toMatchObject({ locked: { kind: "win" } });
  expect(await show(locked, epoch)).toMatchObject({ ...silent, hand: viewer !== null });
  expect(find(root, "sc-guide")).toBeUndefined();
  close();
  confirmBonus("杠上炮");
  const confirmed = view(viewer);
  expect(confirmed.mine).toBeNull();
  const ordered = winners.length === 2 ? [1, 2] : [1];
  expect(confirmed.batches).toEqual([{ kind: "discard", wins: ordered.map((seat) => ({ seat })) }]);
  const result = await show(confirmed, epoch);
  expect(result).toMatchObject({ title, seats: ordered.join(" "), hand: false });
  expect(result.notice?.text).toContain(winners.length === 2 ? "双响" : "胡");
  const prefix = viewer === null ? "" : "你已胡 · ";
  expect(find(root, "sc-guide")?.text).toBe(`${prefix}${4 - winners.length} 家继续血战`);
  await finish(result.notice, "onAnimationcancel");
  expect((await show(confirmed, epoch)).notice).toBeUndefined();
  restore();
  expect(await show(view(viewer), 3)).toMatchObject(silent);
});

// 浏览器夹具只能固定首局的发牌，换牌方向由服务器另抽。仅有真实选择的席位响应。
it.each([
  { index: 0, direction: 1 },
  { index: 1, direction: 3 },
  { index: 2, direction: 2 },
] as const)(
  "方向 $direction，有选择的两席交齐后庄家只在收窗时看到一次 M18",
  ({ index, direction }) => {
    const { view, play, close, confirmBonus, lastPass } = round("dealer", index);
    const reader = createMahjongCueReader();
    const read = () => reader.read(view(0), 1);
    expect(view(0).direction).toBe(direction);
    expect(read()).toBeNull();
    play(0, { kind: "concealedKong", tile: 16 });
    expect(read()?.name).toBe("暗杠");
    play(0, { kind: "discard", tile: 52 });
    const open = view(0);
    expect(read()).toBeNull();
    expect(view(3).mine).toMatchObject({ responses: [] });
    play(2, { kind: "respond", choice: { kind: "win" } });
    expect(view(0)).toEqual(open);
    lastPass(1);
    expect(view(0)).toEqual({ ...open, seconds: 1 });
    expect(read()).toBeNull();
    close();
    confirmBonus("杠上炮");
    expect(view(0).actor).toBe(3);
    expect(read()).toEqual({ index: 17, name: "杠上炮", theme: 14, seats: [2] });
    expect(read()).toBeNull();
  },
);

function beforeSupplement(kind: "明杠" | "补杠", setup: "flower" | "kongDiscard") {
  const table = round(setup);
  const { play, close } = table;
  play(0, { kind: "discard", tile: 52 });
  if (kind === "补杠") {
    play(3, { kind: "respond", choice: { kind: "pong", tiles: [53, 54] } });
    close();
    play(3, { kind: "discard", tile: 67 });
    for (let i = 0; i < 7; i++) close();
    play(3, { kind: "addedKong", tile: 55 });
  } else {
    play(3, { kind: "respond", choice: { kind: "openKong", tiles: [53, 54, 55] } });
  }
  return table;
}

it.each(["明杠", "补杠"] as const)("%s收窗补摸后紧接同席自摸，旁观仅见一次 M17", async (kind) => {
  const { view, play, close, restore, confirmBonus } = beforeSupplement(kind, "flower");
  const open = view();
  expect(await show(open)).toMatchObject(silent);
  close();
  expect(view().remaining).toBe(open.remaining - 1);
  expect((await show(view())).title).toBe(kind);
  restore();
  play(3, { kind: "self" });
  confirmBonus("杠上花");
  const won = view();
  expect(won.batches).toEqual([{ kind: "self", wins: [{ seat: 3 }] }]);
  const result = await show(won);
  expect(result).toMatchObject({ title: "杠上花", seats: "3", hand: false });
  expect((await show(won)).notice === result.notice).toBe(true);
  expect(await show(won, 2)).toMatchObject(silent);
});

it.each(["明杠", "补杠"] as const)("%s后打出原手牌，旁观者只按连续公开版确认 M18", (kind) => {
  const { view, play, close, confirmBonus } = beforeSupplement(kind, "kongDiscard");
  const reader = createMahjongCueReader();
  const before = view();
  expect(reader.read(before, 1)).toBeNull();
  close();
  const drawn = view();
  expect(reader.read(drawn, 1)?.name).toBe(kind);
  play(3, { kind: "discard", tile: 44 });
  const open = view();
  expect(reader.read(open, 1)).toBeNull();
  play(1, { kind: "respond", choice: { kind: "win" } });
  expect(view()).toEqual(open);
  expect(reader.read(view(), 1)).toBeNull();
  close();
  confirmBonus("杠上炮");
  const won = view();
  expect(reader.read(won, 1)).toEqual({ index: 17, name: "杠上炮", theme: 14, seats: [1] });
  expect(reader.read(won, 1)).toBeNull();
  // 缺少补摸版时，即使收窗确认为单响，也只能使用普通胡牌提示。
  reader.reset();
  reader.read(before, 1);
  reader.read(open, 1);
  expect(reader.read(won, 1)?.name).toBe("胡");
});

it("杠后第一张弃牌无人胡，同席下一圈的点炮不沿用 M18", () => {
  const { view, play, close, confirmBonus } = round("claim");
  const reader = createMahjongCueReader();
  const read = () => reader.read(view(), 1);
  expect(read()).toBeNull();
  play(0, { kind: "concealedKong", tile: 16 });
  expect(read()?.name).toBe("暗杠");
  for (let i = 0; i < 8; i++) {
    close();
    expect(read()).toBeNull();
  }
  play(0, { kind: "discard", tile: 52 });
  expect(read()).toBeNull();
  play(1, { kind: "respond", choice: { kind: "win" } });
  close();
  confirmBonus("杠上炮", false);
  expect(read()?.name).toBe("胡");
});

it("M17 只看同一订阅的相邻公开裁决。杠后才入桌或未见补摸时仅按 M16 提示", () => {
  const { view, play, confirmBonus } = round();
  const start = view();
  play(0, { kind: "concealedKong", tile: 16 });
  const drawn = view();
  play(0, { kind: "self" });
  confirmBonus("杠上花");
  const win = view();
  const reader = createMahjongCueReader();
  expect(reader.read(start, 1)).toBeNull();
  expect(reader.read(drawn, 1)?.name).toBe("暗杠");
  expect(reader.read(drawn, 1)).toBeNull();
  expect(reader.read(win, 1)).toEqual({ index: 16, name: "杠上花", theme: 13, seats: [0] });
  expect(reader.read(win, 1)).toBeNull();
  expect(mahjongScenes[16]?.m1.trigger).toBeNull();
  expect(mahjongScenes[16]?.m2.status).toBe("当前可用");
  reader.reset();
  reader.read(start, 1);
  reader.read(drawn, 2);
  expect(reader.read(win, 2)?.name).toBe("自摸");
  reader.reset();
  reader.read({ ...start, remaining: drawn.remaining }, 1);
  reader.read(drawn, 1);
  expect(reader.read(win, 1)?.name).toBe("自摸");
});

it("同席留有暗杠，下一圈实摸同面牌自摸仍只播 M16", async () => {
  const { view, play, close, confirmBonus } = round("later");
  await show(view(1));
  play(0, { kind: "concealedKong", tile: 16 });
  expect((await show(view(1))).title).toBe("暗杠");
  for (let i = 0; i < 8; i++) {
    close();
    expect(await show(view(1))).toMatchObject(silent);
  }
  expect(view().actor).toBe(0);
  play(0, { kind: "self" });
  confirmBonus("自摸");
  confirmBonus("杠上花", false);
  expect(await show(view(1))).toMatchObject({ title: "自摸", seats: "0", hand: true });
});

it("M35 直杠私锁不展示，截止后播明杠，重订不补播", async () => {
  const { view, play, close, restore } = round("claim");
  play(0, { kind: "discard", tile: 52 });
  await show(view());
  play(3, { kind: "respond", choice: { kind: "openKong", tiles: [53, 54, 55] } });
  expect(await show(view())).toMatchObject(silent);
  close();
  expect(await show(view())).toMatchObject({ title: "明杠", seats: undefined });
  restore();
  expect(await show(view(), 2)).toMatchObject(silent);
});

it.each([
  { rob: false, scene: "M37 补杠" },
  { rob: true, scene: "M19 抢杠胡" },
])("M34 碰后开抢杠窗，收窗只播 $scene", async ({ rob }) => {
  const { view, play, close, restore, confirmBonus } = round("claim");
  play(0, { kind: "discard", tile: 52 });
  await show(view());
  play(3, { kind: "respond", choice: { kind: "pong", tiles: [53, 54] } });
  expect(await show(view())).toMatchObject(silent);
  close();
  expect((await show(view())).title).toBe("碰");
  // 碰后无摸牌权。四家按原截止各弃一次，再轮到碰牌席实摸。
  for (let i = 0; i < 8; i++) {
    close();
    expect(await show(view())).toMatchObject(silent);
  }
  play(3, { kind: "addedKong", tile: 55 });
  const open = view();
  expect(open.offer?.kind).toBe("rob");
  expect(await show(open)).toMatchObject(silent);
  if (rob) {
    for (const seat of [2, 1] as const) {
      play(seat, { kind: "respond", choice: { kind: "win" } });
      expect(view()).toEqual(open);
    }
  }
  restore();
  expect(await show(view(), 2)).toMatchObject(silent);
  close();
  if (rob) confirmBonus("抢杠胡");
  const confirmed = view();
  expect(confirmed.melds[3]?.[0]?.kind).toBe(rob ? "pong" : "addedKong");
  expect(await show(confirmed, 2)).toMatchObject(
    rob ? { title: "抢杠胡", seats: "1 2" } : { title: "补杠", seats: undefined },
  );
  restore();
  expect(await show(view(), 3)).toMatchObject(silent);
});

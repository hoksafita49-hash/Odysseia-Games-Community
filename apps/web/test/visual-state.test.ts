import { describe, expect, it, vi } from "vitest";
import { createSSRApp, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { d1Frames, d1SpectatorFrames } from "./state-d1.js";
import { m1Frames } from "./state-m1.js";
import { m2Frames } from "./state-m2.js";
import { x1Frames } from "./state-x1.js";

type DView = ReturnType<typeof d1Frames>[number];
type ChessView = ReturnType<typeof x1Frames>[number];
type MahjongView = ReturnType<typeof m1Frames>[number];
type Frame = DView | ChessView | MahjongView;

import DoudizhuTable from "../src/DoudizhuTable.vue";
import MahjongTable from "../src/MahjongTable.vue";
import { faceOf, rank, squares, tileName } from "../src/table-views.js";
import { tableSoundKey } from "../src/table-visual.js";
import XiangqiTable from "../src/XiangqiTable.vue";

function hasClass(tag: string, name: string) {
  return /\sclass="([^"]*)"/.exec(tag)?.[1]?.split(/\s+/).includes(name) ?? false;
}

function label(tag: string) {
  return /\saria-label="([^"]*)"/.exec(tag)?.[1] ?? "";
}

function disabled(tag: string) {
  return /\sdisabled(?:\s|=|>)/.test(tag);
}

function inspectMarkup(html: string) {
  const tags = html.match(/<[a-z][^>]*>/gi) ?? [];
  const buttons = tags.filter((tag) => /^<button\b/.test(tag));
  const seats = buttons.filter((tag) => hasClass(tag, "v-seat-button"));
  const settings = buttons.filter((tag) => label(tag) === "对局设置");
  const controls = buttons.filter(
    (tag) => !hasClass(tag, "v-seat-button") && label(tag) !== "对局设置",
  );

  return {
    html,
    seats,
    settings,
    controls,
    count: (name: string) => tags.filter((tag) => hasClass(tag, name)).length,
  };
}

type Markup = ReturnType<typeof inspectMarkup>;

async function renderFrame(view: Frame) {
  const submit = vi.fn();
  const select = vi.fn();
  const tone = vi.fn();
  const toggle = vi.fn();

  // 本次宿主没有获得额外的棋局申请授权。
  // 不根据棋谱、当前席位或合法着自行推导认输、求和和悔棋资格。
  const app = createSSRApp(() => {
    const listeners = { onSubmit: submit, onSelect: select };
    if ("board" in view) {
      return h(XiangqiTable, { view, allowed: [], ...listeners });
    }
    if ("variant" in view) {
      return h(MahjongTable, { view, ...listeners });
    }
    return h(DoudizhuTable, { view, ...listeners });
  });

  // SSR 不启动浏览器音频或访问用户偏好。
  app.provide(tableSoundKey, {
    muted: ref(true),
    saved: ref(true),
    tone,
    toggle,
  });

  const html = await renderToString(app);
  expect(submit).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  expect(tone).not.toHaveBeenCalled();
  expect(toggle).not.toHaveBeenCalled();

  // 只允许组件呈现获准的内容，禁止附带调试状态或序列化载荷。
  expect(/<(?:script|pre|textarea)\b/i.test(html)).toBe(false);
  expect(html.includes("[object Object]")).toBe(false);
  expect(
    /(?:&quot;|")(?:journal|input|hands|deck|wall|draws|snapshot|eventSeq|stateVersion|concealed|actions|responses|legal|pending)(?:&quot;|")\s*:/.test(
      html,
    ),
  ).toBe(false);

  const dom = inspectMarkup(html);
  expect(dom.settings).toHaveLength(1);
  expect(dom.count("v-counter")).toBe(0);
  expect(dom.count("v-settings")).toBe(0);
  return dom;
}

function observer(dom: Markup) {
  // 座位资料和对局设置是公共只读入口，可以保留。
  for (const name of [
    "v-shortcut",
    "v-counter",
    "d-controls",
    "d-hand",
    "dv-peek",
    "m-hand",
    "m-exchange",
    "sc-slots",
    "moves",
  ]) {
    expect(dom.count(name), `观战不得挂载 ${name}`).toBe(0);
  }
  expect(dom.controls.filter((tag) => !disabled(tag))).toHaveLength(0);
  expect(/仅你可见|换牌记录|过胡限制中|展开记牌器|收起记牌器/.test(dom.html)).toBe(false);
  expect(/\sdata-(?:move|suit)=/.test(dom.html)).toBe(false);
  expect(/<(?:input|select|form)\b/i.test(dom.html)).toBe(false);
}

function handButtons(dom: Markup, expected: readonly string[]) {
  const hand = dom.controls.filter((tag) => /^\d+ · /.test(label(tag)));
  expect(hand).toHaveLength(expected.length);
  for (const [index, name] of expected.entries()) {
    expect(label(hand[index] ?? ""), `第 ${index + 1} 张牌面`).toBe(`${index + 1} · ${name}`);
  }
  return hand;
}

async function verifyD1(view: DView) {
  const dom = await renderFrame(view);
  expect(dom.count("d-table")).toBe(1);
  expect(dom.seats).toHaveLength(3);

  const revealed =
    view.phase !== "call" &&
    view.phase !== "rob" &&
    view.landlord !== null &&
    view.bottom?.length === 3;

  // 底牌始终有三个位置，未公布时仅允许牌背。
  expect(dom.count("dv-back")).toBe(revealed ? 0 : 3);
  const publicCards = (revealed ? 3 : 0) + (view.table?.cards.length ?? 0);
  expect(dom.count("dv-emblem")).toBe(publicCards + (view.self?.hand.length ?? 0));

  if (!view.self) {
    observer(dom);
    expect(dom.controls).toHaveLength(0);
    if (view.phase !== "finished" && view.phase !== "review") {
      expect(dom.html.includes("公开观战")).toBe(true);
    }
    return view.viewerSeat === undefined ? "观战" : "只读";
  }

  expect(dom.count("d-hand")).toBe(1);
  expect(view.self.hand.length).toBeGreaterThan(0);
  expect(view.self.hand).toHaveLength(view.counts[view.self.seat] ?? -1);
  const cards = [...view.self.hand].sort((a, b) => b - a);
  const hand = handButtons(
    dom,
    cards.map((card) => {
      const name = rank(card);
      if (name === undefined) throw new Error("本人投影含无效扑克实体");
      return name;
    }),
  );

  if (view.phase === "double" && view.self.choice !== null) {
    expect(dom.count("moves")).toBe(0);
    expect(hand.every(disabled)).toBe(true);
  }
  return "本人";
}

async function verifyX1(view: ChessView) {
  const dom = await renderFrame(view);
  expect(dom.count("x-grid")).toBe(1);
  expect(dom.seats).toHaveLength(2);
  expect(view.board).toHaveLength(90);
  expect(dom.count("xv-man")).toBe(view.board.filter((piece) => piece !== null).length);

  const cells = dom.controls.filter((tag) => /^[a-i][0-9] /.test(label(tag)));
  expect(cells).toHaveLength(90);
  const bySquare = new Map(cells.map((tag) => [label(tag).split(" ")[0], tag]));
  expect(bySquare.size).toBe(90);

  const black = view.seat !== undefined && view.seat !== view.red;
  const orientation = squares(black);
  const locked =
    view.seat === undefined ||
    !!view.result ||
    view.ruling?.type === "review" ||
    view.busy ||
    view.seconds === null ||
    !Number.isFinite(view.seconds) ||
    view.seconds <= 0 ||
    view.seats?.[view.seat]?.offline === true;
  const mine = black ? "black" : "red";
  const origins = new Set(
    !locked && mine === view.turn ? (view.legal ?? []).map((move) => move.from) : [],
  );

  for (const [position, square] of orientation.entries()) {
    const tag = bySquare.get(square.label);
    if (!tag) throw new Error(`棋盘缺少交点 ${square.label}`);
    expect(cells[position] === tag, `交点方向 ${square.label}`).toBe(true);
    const piece = view.board[square.index];
    expect(label(tag) === `${square.label} 空位`, `交点占用 ${square.label}`).toBe(!piece);
    if (piece) expect(hasClass(tag, piece.color), `棋子颜色 ${square.label}`).toBe(true);
    expect(!disabled(tag), `合法起点 ${square.label}`).toBe(origins.has(square.label));
  }

  if (view.seat === undefined) {
    expect(view.legal).toBeUndefined();
    expect(view.pending).toBeUndefined();
    observer(dom);
    expect(dom.controls).toHaveLength(90);
    expect(/对方申请悔棋|对方求和|同意|拒绝|认输/.test(dom.html)).toBe(false);
    return "观战";
  }

  expect(view.seat === 0 || view.seat === 1).toBe(true);
  if (locked) expect(dom.controls.every(disabled)).toBe(true);
  return "本人";
}

function publicTileCount(view: MahjongView) {
  const river = view.river.filter((entry) => !entry.taken && entry.takenBy == null);
  const exposed = (view.melds ?? []).flat().reduce((count, meld) => {
    return count + (meld.kind === "concealedKong" ? 0 : meld.faces.length);
  }, 0);
  return river.length + exposed;
}

async function verifyMahjong(view: MahjongView, variant: MahjongView["variant"]) {
  expect(view.variant).toBe(variant);
  const dom = await renderFrame(view);
  expect(dom.count("m-table")).toBe(1);
  expect(dom.seats).toHaveLength(4);
  expect(dom.html.includes(`data-stage="${view.stage}"`)).toBe(true);
  expect(dom.count("tile")).toBe(publicTileCount(view) + (view.mine?.hand.concealed.length ?? 0));

  if (!view.mine) {
    observer(dom);
    expect(dom.controls).toHaveLength(0);
    expect(dom.count("mj-rack")).toBe(4);
    if (view.stage === "response" && view.offer) {
      const { source, kind, face } = view.offer;
      const event = kind === "rob" ? "补杠" : "打出";
      expect(dom.html.includes(`${source + 1} 号${event} ${tileName(face)}`)).toBe(true);
    }
    return view.viewerSeat === undefined ? "观战" : "只读";
  }

  expect(dom.count("m-hand")).toBe(1);
  expect(dom.count("mj-rack")).toBe(3);
  expect(view.mine.hand.concealed.length).toBeGreaterThan(0);
  const {
    drawn,
    hand: { concealed },
  } = view.mine;
  const suit = view.viewerSeat === undefined ? undefined : view.missing?.[view.viewerSeat];
  const main = concealed.filter((tile) => tile !== drawn).sort((a, b) => a - b);
  const missing = (tile: number) => Math.floor(tile / 36) === suit;
  const expected = [...main.filter((tile) => !missing(tile)), ...main.filter(missing)];
  if (drawn != null) expected.push(drawn);
  const hand = handButtons(
    dom,
    expected.map((tile) => tileName(faceOf(tile))),
  );
  expect(dom.count("mj-drawn")).toBe(Number(drawn != null));
  expect(hasClass(hand.at(-1) ?? "", "mj-drawn")).toBe(drawn != null);
  for (const [index, tile] of expected.entries()) {
    if (view.stage === "turn") {
      const allowed = view.mine.actions?.some((a) => a.kind === "discard" && a.tile === tile);
      expect(!disabled(hand[index] ?? "")).toBe(!!allowed);
    }
  }

  const locked = view.mine.locked !== null && view.mine.locked !== undefined;
  const offline = view.viewerSeat !== undefined && view.seats?.[view.viewerSeat]?.offline;
  if (
    locked ||
    offline ||
    view.busy ||
    view.seconds === null ||
    view.seconds <= 0 ||
    view.stage === "end"
  ) {
    expect(dom.count("moves")).toBe(0);
    expect(hand.every(disabled)).toBe(true);
  }
  if (locked && !offline && view.stage !== "end") {
    expect(dom.html.includes("已锁定，等待统一揭晓")).toBe(true);
  }

  const exchange = !!view.mine.sent?.length && !!view.mine.received?.length;
  expect(dom.count("m-exchange")).toBe(exchange ? 1 : 0);
  return "本人";
}

async function verifyAudience<T>(frames: readonly T[], verify: (frame: T) => Promise<string>) {
  const audiences = new Set<string>();
  for (const frame of frames) {
    audiences.add(await verify(frame));
  }
  expect(audiences.has("本人"), "缺少真实本人投影").toBe(true);
  expect(audiences.has("观战"), "缺少真实公开投影").toBe(true);
}

describe("V2-R1 真实引擎投影进入展示组件", () => {
  it("D1 本人实体与公开桌牌分离，观战无手牌和提交入口", async () => {
    await verifyAudience([...d1Frames(), ...d1SpectatorFrames()], verifyD1);
  });

  it("X1 本人棋盘遵守合法起点，观战保留九十交点且全部禁动", async () => {
    await verifyAudience(x1Frames(), verifyX1);
  });

  it("M1 本人手牌与公开河牌、副露分离，观战不能响应", async () => {
    await verifyAudience(m1Frames(), (view) => verifyMahjong(view, "大众麻将"));
  });

  it("M2 换牌记录及定缺锁仅本人可见，观战不能选择", async () => {
    await verifyAudience(m2Frames(), (view) => verifyMahjong(view, "四川麻将"));
  });
});

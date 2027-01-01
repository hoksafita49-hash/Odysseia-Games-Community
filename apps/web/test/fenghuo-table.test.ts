import { fenghuoEngine, fenghuoVersion } from "@odysseia/fenghuo-sanguo";
import { cardFaces, otherArt, roster } from "@odysseia/fenghuo-sanguo/catalog";
import type { FenghuoAction, FenghuoOption, FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { describe, expect, it } from "vitest";
import { createSSRApp, h, shallowReactive } from "vue";
import { renderToString } from "vue/server-renderer";
import { art, focus } from "../src/fenghuo/art.js";
import { complete, othersAt, type TableProps, useChoices } from "../src/fenghuo/choices.js";
import { cue } from "../src/fenghuo/effects.js";
import FenghuoCatalog from "../src/fenghuo/FenghuoCatalog.vue";
import FenghuoDetails from "../src/fenghuo/FenghuoDetails.vue";
import FenghuoTable from "../src/fenghuo/FenghuoTable.vue";
import { goals, introductions } from "../src/fenghuo/guide.js";
import { mockOption, mockView } from "./fenghuo-fixture.js";

function need<T>(value: T | null | undefined) {
  if (value == null) throw new Error("缺少测试样本");
  return value;
}
const render = (
  view: FenghuoView,
  viewerSeat: number | null = view.self?.seat ?? null,
  seconds = 18,
) =>
  renderToString(createSSRApp(() => h(FenghuoTable, { view, viewerSeat, busy: false, seconds })));
function interact(view: FenghuoView = mockView(5)) {
  const props = shallowReactive<TableProps>({
    view,
    viewerSeat: view.self?.seat ?? null,
    busy: false,
    seconds: 18,
  });
  const writes: FenghuoAction[] = [];
  const denials: (() => void)[] = [];
  const controls = useChoices(props, (action, reject) => {
    writes.push(action);
    denials.push(reject);
  });
  return { props, writes, denials, ...controls };
}
function withActions(...options: FenghuoOption[]) {
  const v = mockView(8);
  need(v.self).actions = options;
  return v;
}
describe("烽火三国 · 授权动作", () => {
  it.each([5, 8] as const)("%i 人反制仅剩放弃时安静等待，后续真选择仍由本人确认", async (size) => {
    const view = mockView(size);
    view.stage = "counter";
    view.actor = null;
    view.prompt = "可用无懈可击抵消。";
    const me = need(view.self);
    const pass = mockOption("pass", "放弃");
    me.actions = [pass];
    const ui = interact(view);
    ui.props.seconds = 5;
    const quiet = await render(view, me.seat, 5);
    expect(quiet).toContain("无需操作");
    expect(quiet).toContain("剩余5秒");
    expect(quiet).not.toMatch(/轮到你了|fh-stop|fh-urgent|可用无懈可击/);
    ui.send(true);
    ui.props.view = structuredClone(view);
    ui.props.seconds = 1;
    ui.send(true);
    expect(ui.writes).toEqual([]);
    expect(me.actions).toEqual([pass]);
    const respond = mockOption("respond", "无懈可击", { ids: ["e"], minCards: 1, maxCards: 1 });
    const live = { ...view, baseVersion: 12, self: { ...me, actions: [respond, pass] } };
    ui.props.view = live;
    expect(await render(live, me.seat, 1)).toContain("fh-urgent");
    expect(ui.stop.value).toEqual(pass);
    ui.pick("e");
    ui.send();
    ui.send(true);
    expect(ui.writes).toEqual([{ type: "respond", key: respond.key, cards: ["e"], targets: [] }]);
    ui.props.view = { ...live, self: { ...me, actions: [] } };
    expect(ui.instruction.value).toContain("等待");
    ui.props.view = { ...live, baseVersion: 13 };
    ui.send(true);
    expect(ui.writes[1]?.type).toBe("pass");
    ui.props.view = { ...view, stage: "respond", baseVersion: 14 };
    ui.send(true);
    expect(ui.writes[2]?.type).toBe("pass");
  });
  it.each([5, 8] as const)("%i人五谷丰登的反制、再反制和取牌都展示全部剩余明牌", async (size) => {
    const view = mockView(size);
    const pool = Array.from({ length: size }, (_, index) => ({
      id: `谷${index}`,
      artId: "C01",
      suit: "heart" as const,
      rank: index + 1,
    }));
    for (const face of ["C17", "C18"]) {
      view.stage = "counter";
      view.face = face;
      view.table = [...pool, { id: "锦囊", artId: face, suit: "club", rank: 7 }];
      need(view.self).actions = [mockOption("pass", "放弃")];
      const html = await render(view);
      expect(html.match(/查看公开牌/g)).toHaveLength(size + 1);
      expect(html).toContain("fh-active-trick");
    }
    view.stage = "skill";
    view.face = "C17";
    view.table = pool.slice(1);
    need(view.self).actions = view.table.map((c) =>
      mockOption("skill", "杀", { key: c.id, face: c.artId }),
    );
    const html = await render(view);
    expect(html.match(/查看公开牌/g)).toHaveLength(size - 1);
    expect(html).not.toContain("fh-active-trick");
    view.self = null;
    for (const p of view.players) {
      p.distance = null;
      if (p.seat !== view.lord) p.role = null;
    }
    expect((await render(view)).match(/查看公开牌/g)).toHaveLength(size - 1);
  });
  it("同名公开牌区分花色点数，只提交原选项，不把公开实体当成本人费用", () => {
    const harvest = (key: string) => mockOption("skill", "杀", { key, face: "C01" });
    const first = harvest("left");
    const second = harvest("right");
    const view = withActions(first, second);
    view.stage = "skill";
    view.table = [
      { id: "left", artId: "C01", suit: "club", rank: 9 },
      { id: "right", artId: "C01", suit: "heart", rank: 4 },
    ];
    const ui = interact(view);
    expect(ui.specific(first)).toContain("♣9");
    expect(ui.specific(second)).toContain("♥4");
    expect(ui.specific(harvest("hidden"))).toBe("");
    ui.choose(second);
    expect(ui.instruction.value).toContain("♥4");
    ui.send();
    expect(ui.writes).toEqual([{ type: "skill", key: "right", cards: [], targets: [] }]);
  });
  it("乱击区分同名花色组，选定两张的技能不会因误触改成普通出牌", () => {
    const arrows = (key: string, ids: string[]) =>
      mockOption("skill", "乱击 · 万箭齐发", {
        key,
        skill: "乱击",
        face: "C15",
        ids,
        minCards: 2,
        maxCards: 2,
      });
    const red = arrows("red", ["c", "d"]);
    const black = arrows("black", ["e", "f"]);
    const view = withActions(
      red,
      black,
      mockOption("play", "诸葛连弩", {
        ids: ["f"],
        minCards: 1,
        maxCards: 1,
      }),
    );
    const ui = interact(view);
    ui.choose(red);
    ui.pick("c");
    ui.pick("f");
    ui.send();
    expect(ui.writes).toEqual([]);
    expect(ui.option.value?.key).toBe(red.key);
    expect(ui.cards.value).toEqual(["c"]);
    expect(ui.available(need(view.self?.hand.find((c) => c.id === "f")))).toBe(false);
    expect(ui.specific(red)).toContain("♥");
    expect(ui.specific(black)).toContain("♣");
    ui.pick("d");
    ui.send();
    expect(ui.writes[0]).toMatchObject({ key: red.key, cards: ["c", "d"] });
  });
  it("拼点点数由本人选择，离线接回保留选择，到时校钟不解锁已提交动作", () => {
    const duel = mockOption("skill", "拼点", { ids: ["a", "b"], minCards: 1, maxCards: 1 });
    const view = { ...withActions(duel), stage: "skill" as const };
    const ui = interact(view);
    ui.pick("a");
    ui.props.view = { ...view, players: view.players.map((p) => ({ ...p, offline: !p.seat })) };
    ui.send();
    expect(ui.writes).toEqual([]);
    ui.props.view = structuredClone(view);
    expect(ui.cards.value).toEqual(["a"]);
    ui.send();
    ui.props.seconds = 0;
    expect(ui.cards.value).toEqual([]);
    ui.props.view = { ...structuredClone(view), deadline: need(view.deadline) + 1000 };
    ui.props.seconds = 1;
    ui.pick("b");
    ui.send();
    expect(ui.writes).toEqual([{ type: "skill", key: "拼点", cards: ["a"], targets: [] }]);
    ui.props.view = { ...view, baseVersion: 12 };
    ui.pick("b");
    ui.send();
    expect(ui.writes).toHaveLength(2);
  });
  it("借刀顺序和可多选人数清楚，授权组合改变后旧目标不能滞留", () => {
    const borrow = mockOption("play", "借刀杀人", {
      ids: ["a"],
      minCards: 1,
      maxCards: 1,
      face: "C11",
      targets: [1, 2, 3],
      minTargets: 2,
      maxTargets: 2,
      pairs: [
        [1, 2],
        [3, 1],
      ],
    });
    const ui = interact(withActions(borrow));
    ui.pick("a");
    expect(ui.instruction.value).toContain("持武器");
    ui.target(1);
    expect(ui.instruction.value).toContain("杀的目标");
    ui.target(2);
    ui.props.view = withActions({
      ...borrow,
      pairs: [
        [3, 1],
        [2, 1],
      ],
    });
    expect(ui.targets.value).toEqual([]);
    ui.send();
    expect(ui.writes).toEqual([]);
    const chain = interact(
      withActions(
        mockOption("play", "铁索连环", {
          ids: ["a"],
          minCards: 1,
          maxCards: 1,
          targets: [0, 1, 2],
          minTargets: 1,
          maxTargets: 2,
        }),
      ),
    );
    chain.pick("a");
    chain.target(1);
    expect(chain.instruction.value).toContain("可再选");
    expect(chain.ready.value).toBe(true);
  });
  it("同窗换菜单移除全部可能的声明后，不保留已失效的歧义牌", () => {
    const as = (label: string) =>
      mockOption("skill", label, {
        skill: "蛊惑",
        ids: ["a", "b"],
        minCards: 1,
        maxCards: 1,
      });
    const ui = interact(withActions(as("桃"), as("酒")));
    ui.pick("a");
    ui.props.view = withActions(
      mockOption("play", "诸葛连弩", { ids: ["f"], minCards: 1, maxCards: 1 }),
    );
    expect(ui.dirty.value).toBe(false);
    ui.send();
    expect(ui.writes).toEqual([]);
  });
  it("观星可拖移、再改顺序和顶底分界，未确认不提交，取消恢复原序", () => {
    const ids = ["p", "q", "r", "s", "t"];
    const v = withActions(
      mockOption("order", "观星", {
        skill: "观星",
        ids,
        minCards: 5,
        maxCards: 5,
      }),
    );
    v.stage = "skill";
    need(v.self).privateCards = ids.map((id, i) => ({
      id,
      artId: "C01",
      suit: "club",
      rank: i + 1,
    }));
    const ui = interact(v);
    ui.move(0, 3);
    expect(ui.extra.value.map((c) => c.id)).toEqual(["q", "r", "s", "p", "t"]);
    ui.cancel();
    expect(ui.extra.value.map((c) => c.id)).toEqual(ids);
    expect(ui.ready.value).toBe(false);
    ui.pick("q");
    ui.move(4, 1);
    ui.split.value = 2;
    ui.props.busy = true;
    ui.move(0, 3);
    ui.props.view = structuredClone(v);
    ui.props.busy = false;
    expect(ui.instruction.value).toContain("顶 2");
    expect(ui.instruction.value).toContain("底 3");
    expect(ui.writes).toEqual([]);
    ui.send();
    ui.send();
    expect(ui.writes).toEqual([
      { type: "order", key: "观星", cards: ["q", "t", "p", "r", "s"], targets: [], split: 2 },
    ]);
  });
  it("多种蛊惑声明共用一张牌时，必须明确用途再确认", () => {
    const bluff = (name: string) =>
      mockOption("skill", name, { skill: "蛊惑", ids: ["a", "b"], minCards: 1, maxCards: 1 });
    const choice = bluff("酒");
    const ui = interact(withActions(bluff("桃"), choice));
    ui.pick("a");
    ui.send();
    expect(ui.writes).toEqual([]);
    expect(ui.option.value).toBeUndefined();
    expect(ui.instruction.value).toContain("用途");
    expect(ui.quick.value.map((o) => o.label)).toEqual(["桃", "酒"]);
    ui.choose(choice);
    ui.send();
    expect(ui.writes).toEqual([{ type: "skill", key: "酒", cards: ["a"], targets: [] }]);
  });
  it("仅有一个可选技能时，未主动选技能仍可点人查阅", () => {
    const skill = mockOption("skill", "英魂", {
      skill: "英魂",
      targets: [1, 2],
      minTargets: 1,
      maxTargets: 1,
    });
    const ui = interact({ ...withActions(skill, mockOption("pass", "放弃")), stage: "skill" });
    expect(ui.selecting.value).toBe(false);
    ui.target(1);
    ui.send();
    expect(ui.writes).toHaveLength(0);
    ui.choose(skill);
    ui.target(1);
    ui.send();
    expect(ui.writes[0]?.targets).toEqual([1]);
  });
  it("响应由本人明确选择，提交后空菜单不再显示个人操作", () => {
    const v = mockView(5);
    v.stage = "counter";
    v.actor = null;
    const me = need(v.self);
    me.actions = [
      mockOption("respond", "无懈可击", { ids: ["e"], minCards: 1, maxCards: 1 }),
      mockOption("pass", "放弃"),
    ];
    const ui = interact(v);
    ui.pick("e");
    ui.send();
    ui.props.view = { ...v, self: { ...me, actions: [] } };
    expect(ui.pending.value).toBeUndefined();
    expect(ui.dirty.value).toBe(false);
    ui.send();
    ui.send(true);
    expect(ui.writes).toHaveLength(1);
  });
  it("杀先选牌再选合法目标，撤选与改选都不写入，双击只送一笔", () => {
    const ui = interact();
    ui.target(1);
    ui.send();
    expect(ui.writes).toEqual([]);
    ui.pick("a");
    ui.target(2);
    expect(ui.ready.value).toBe(false);
    ui.target(1);
    ui.target(4);
    expect(ui.targets.value).toEqual([4]);
    ui.target(4);
    ui.send();
    expect(ui.writes).toEqual([]);
    ui.target(1);
    ui.send();
    ui.send(true);
    expect(ui.writes).toEqual([{ type: "play", key: "杀", cards: ["a"], targets: [1] }]);
    need(ui.denials[0])();
    ui.send();
    need(ui.denials[0])();
    ui.send();
    expect(ui.writes).toHaveLength(2);
  });
  it("同窗切屏、忙碌和短断保留选牌，到点、换窗、换席立即清空", () => {
    const ui = interact();
    ui.pick("d");
    ui.target(0);
    ui.props.busy = true;
    ui.props.seconds = 13;
    ui.send();
    ui.props.view = structuredClone(ui.props.view);
    ui.props.busy = false;
    expect(ui.ready.value).toBe(true);
    expect(ui.cards.value).toEqual(["d"]);
    expect(ui.targets.value).toEqual([0]);
    ui.props.seconds = 0;
    ui.send();
    expect(ui.writes).toEqual([]);
    expect(ui.cards.value).toEqual([]);
    ui.props.seconds = 15;
    ui.pick("c");
    ui.props.view = { ...ui.props.view, baseVersion: 12 };
    ui.send();
    expect(ui.cards.value).toEqual([]);
    ui.pick("c");
    ui.props.viewerSeat = 2;
    ui.send();
    expect(ui.writes).toEqual([]);
    expect(ui.dirty.value).toBe(false);
  });
  it("操作窗仅剩放弃时不保留旧动作，观战与离线不可提交", () => {
    const ui = interact();
    ui.pick("c");
    ui.props.view = withActions(mockOption("pass", "放弃"));
    expect(ui.dirty.value).toBe(false);
    ui.props.busy = true;
    ui.send(true);
    ui.props.busy = false;
    ui.props.view = { ...ui.props.view, self: null };
    ui.send(true);
    expect(ui.writes).toEqual([]);
  });
  it("借刀按有序对校验，撤去首人不把次人当成首人", () => {
    const ui = interact(
      withActions(
        mockOption("play", "借刀杀人", {
          ids: ["a"],
          minCards: 1,
          maxCards: 1,
          targets: [2, 3, 5, 6],
          minTargets: 2,
          maxTargets: 2,
          pairs: [
            [2, 3],
            [5, 6],
          ],
        }),
      ),
    );
    ui.pick("a");
    ui.target(3);
    ui.target(2);
    ui.target(6);
    expect(ui.targets.value).toEqual([2]);
    ui.target(3);
    ui.target(2);
    expect(ui.targets.value).toEqual([]);
    ui.target(5);
    ui.target(6);
    ui.send();
    expect(ui.writes[0]?.targets).toEqual([5, 6]);
  });
  it("同一实体可切换使用与重铸，撤去不需要的目标", () => {
    const normal = mockOption("play", "连环", {
      ids: ["a"],
      minCards: 1,
      maxCards: 1,
      targets: [0, 1, 2],
      minTargets: 1,
      maxTargets: 2,
    });
    const recast = mockOption("recast", "重铸", { ids: ["a"], minCards: 1, maxCards: 1 });
    const ui = interact(withActions(normal, recast));
    ui.pick("a");
    ui.target(0);
    ui.target(2);
    ui.choose(recast);
    expect(ui.targets.value).toEqual([]);
    ui.send();
    expect(ui.writes).toEqual([{ type: "recast", key: "重铸", cards: ["a"], targets: [] }]);
  });
  it("观星逐张排序，只向本人展示，允许全底、全顶与中间分界", async () => {
    const v = withActions(
      mockOption("order", "整理", { skill: "观星", ids: ["p", "q"], minCards: 2, maxCards: 2 }),
    );
    v.stage = "skill";
    need(v.self).privateCards = [
      { id: "p", artId: "C35", suit: "club", rank: 2 },
      { id: "q", artId: "C26", suit: "spade", rank: 6 },
    ];
    for (const split of [0, 1, 2]) {
      const ui = interact(v);
      expect(ui.extra.value.map((c) => c.card?.artId)).toEqual(["C35", "C26"]);
      ui.pick("q");
      ui.send();
      expect(ui.writes).toEqual([]);
      ui.pick("p");
      ui.split.value = split;
      ui.send();
      expect(ui.writes).toEqual([
        { type: "order", key: "整理", cards: ["q", "p"], targets: [], split },
      ]);
      expect(complete(need(ui.option.value), ["p", "p"], [], split)).toBe(false);
    }
    expect(await render(v)).toContain("藤甲");
    const publicView = {
      ...v,
      self: null,
      players: v.players.map((p) => ({ ...p, role: p.seat === v.lord ? p.role : null })),
    };
    const publicHtml = await render(publicView);
    expect(publicHtml).toContain("仅显示公开信息");
    expect(publicHtml).not.toContain("藤甲");
  });
  it("龙胆、技能弃牌和放弃均沿用当前 key，不能替玩家填牌", () => {
    const ui = interact();
    ui.skill("龙胆");
    ui.send();
    expect(ui.writes).toEqual([]);
    ui.pick("b");
    ui.target(1);
    ui.send();
    expect(ui.writes).toEqual([{ type: "skill", key: "龙胆 · 杀", cards: ["b"], targets: [1] }]);
    const other = interact(
      withActions(
        mockOption("discard", "弃牌", { ids: ["a", "b", "c"], minCards: 2, maxCards: 2 }),
        mockOption("pass", "放弃"),
      ),
    );
    other.pick("a");
    other.pick("b");
    other.pick("c");
    expect(other.cards.value).toEqual(["a", "b"]);
    other.send(true);
    expect(other.writes).toEqual([{ type: "pass", key: "放弃", cards: [], targets: [] }]);
  });
});

describe("烽火三国 · 本人和公开视角", () => {
  it("天义胜仅说明本回合出杀不限距离，原攻击范围照常保留", async () => {
    const player = { ...need(mockView(5).players[1]), hero: "H35", range: 1, marks: ["天义胜"] };
    const html = await renderToString(
      createSSRApp(() => h(FenghuoDetails, { artId: "H35", player })),
    );
    expect(html).toContain("攻击范围　1");
    expect(html).toContain("本回合出杀不限距离");
  });
  it("绑定席位与投影不一致时不渲染错席身份和手牌", async () => {
    for (const viewer of [null, 1]) {
      const html = await render(mockView(5), viewer);
      expect(html).toContain("等待牌桌同步");
      expect(html).not.toMatch(/我的手牌|忠臣|fh-hand-card|结束回合/);
    }
  });
  it("所有公开素材按图号匹配，武将、技能、牌面与身份可读", async () => {
    const urls = [...roster, ...cardFaces, ...otherArt].map((item) => art(item.artId));
    expect(urls).toHaveLength(101);
    expect(new Set(urls).size).toBe(101);
    expect(urls.every(Boolean)).toBe(true);
    expect(focus("H44")).toBe("50% 8%");
    const gallery = await renderToString(createSSRApp(() => h(FenghuoCatalog)));
    expect(gallery).toContain("黄盖");
    for (const hero of roster) {
      const html = await renderToString(
        createSSRApp(() => h(FenghuoDetails, { artId: hero.artId, large: true })),
      );
      expect(html).toContain(introductions[hero.artId]);
      for (const skill of hero.skills) expect(html).toContain(skill.summary);
    }
    for (const face of cardFaces) {
      const html = await renderToString(
        createSSRApp(() => h(FenghuoDetails, { artId: face.artId })),
      );
      expect(html).toContain(face.summary);
      expect(html).toContain("应对方式");
    }
    expect(Object.keys(goals)).toHaveLength(4);
  });
  it("战场切换不显示测试工具，董卓九点上限、四技能及双人将均可呈现", async () => {
    for (const n of [5, 8] as const)
      for (const scene of ["S01", "S02", "S03", "S04", "S05"] as const) {
        const view = { ...mockView(n, true), scene };
        const html = await render(view);
        expect(html).toContain(art(scene));
        expect(html).toContain("颜良文丑");
        expect(html).toContain("董卓");
        expect(html).toContain("暴虐");
        expect(html).toContain("8/9");
        expect(html).not.toMatch(/切换人数|原画册|下一战场/);
        expect(othersAt(view, n - 2).map((p) => p.seat)).toEqual([
          n - 1,
          ...Array.from({ length: n - 2 }, (_, i) => i),
        ]);
      }
  });
  it("恢复、非连续进度和切席不补播，正常相邻帧只触发一次", () => {
    const a = mockView(5);
    const b = { ...a, baseVersion: 12, face: "C02" };
    expect(cue(b, a)).toBe("fire");
    expect(cue(b, b)).toBeUndefined();
    expect(cue({ ...b, baseVersion: 13 }, a)).toBeUndefined();
    expect(cue({ ...b, self: null }, a)).toBeUndefined();
  });
  it.each([5, 8] as const)("%i 人真实投影选将、同窗私锁、快照恢复与观战隔离", async (seats) => {
    const ctx = { now: 0, random: (bound: number) => bound - 1 };
    const engine = fenghuoEngine;
    let state = engine.init(
      { gameId: "projection", seats, ruleVersion: fenghuoVersion },
      ctx,
    ).state;
    const turn = () => engine.project(state, null);
    for (let seat = 0; seat < seats; seat++) {
      const v = engine.project(state, seat);
      const before = turn();
      const me = need(v.self);
      expect(me.candidates).toHaveLength(seat === 0 ? 8 : 5);
      expect(await render(v)).toContain("锁定武将");
      const ui = interact(v);
      ui.choose(need(me.actions[0]));
      ui.send();
      ui.send();
      expect(ui.writes).toHaveLength(1);
      const next = engine.reduce(
        state,
        {
          seat,
          expectedVersion: need(v.baseVersion),
          gameId: v.gameId,
          actionId: `choice-${seat}`,
          action: need(ui.writes[0]),
        },
        ctx,
      );
      state = engine.restore(JSON.parse(JSON.stringify(engine.snapshot(need(next).state))));
      if (seat > 0 && seat < seats - 1) {
        expect(turn()).toEqual(before);
        expect(await render(engine.project(state, seat))).toContain("已锁定");
      }
    }
    const player = engine.project(state, 0);
    expect(player.self?.hand.length).toBeGreaterThan(0);
    expect(await render(player)).toContain("我的手牌");
    const watching = await render(turn());
    expect(watching).not.toMatch(/我的手牌|锁定武将|fh-hand-card|我 · /);
    expect(watching).toContain("仅显示公开信息");
  });
});

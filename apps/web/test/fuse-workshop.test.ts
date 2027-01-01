import { describe, expect, it } from "vitest";
import { createSSRApp, effectScope, h, shallowReactive } from "vue";
import { renderToString } from "vue/server-renderer";
import FuseWorkshop from "../src/FuseWorkshop.vue";
import {
  type FuseAction,
  type FuseKind,
  type FusePacket,
  type FuseProps,
  type FuseView,
  fuseCards,
  publicPile,
  useFuseSelection,
} from "../src/fuse-view.js";
import type { PartyFrame } from "../src/party/frame.js";
import PartyTable from "../src/party/PartyTable.vue";

const first = { kind: "peek", id: 10 } as const;
const actions: FuseAction[] = [
  { type: "draw" },
  { type: "peek", id: 10 },
  { type: "predict", id: 12 },
  { type: "bottom", id: 13 },
];
function initial() {
  return {
    gameId: "合成试桌",
    ruleVersion: "界面样本",
    baseVersion: 8,
    phase: "act",
    actor: 0,
    remaining: 5,
    players: [3, 1, 1].map((count, seat) => ({ seat, count, out: null })),
    self: {
      seat: 0,
      hand: [first, { kind: "predict", id: 12 }, { kind: "bottom", id: 13 }],
      actions,
      peek: null,
      prediction: null,
    },
  } satisfies FuseView;
}
const render = (view: FuseView, viewerSeat: number | null, seats?: FuseProps["seats"]) =>
  renderToString(createSSRApp(() => h(FuseWorkshop, { view, viewerSeat, seats })));

function mountSelection() {
  const props = shallowReactive<FuseProps>({ view: initial(), viewerSeat: 0, seconds: 20 });
  const writes: FusePacket[] = [];
  const denials: (() => void)[] = [];
  const state = useFuseSelection(props, (p, reject) => {
    writes.push(p);
    denials.push(reject);
  });
  return { ...state, props, writes, denials };
}

it("离线超时出局后接回原席，仍是观战席，在线状态随房间更新", async () => {
  const before = initial();
  const view: FuseView = {
    ...before,
    players: before.players.map((p) =>
      p.seat === 1 ? { seat: 1, count: 0, out: "timeout", offline: true } : p,
    ),
  };
  const roster = (offline: boolean) =>
    view.players.map(({ seat }) => ({ name: `合成席${seat}`, offline: seat === 1 && offline }));
  const own = await render({ ...view, self: null }, 1, roster(false));
  expect(own).toContain("已出局 · 仅观战");
  expect(own).not.toMatch(/我的手牌|fw-actions|离线/);
  const label = "查看座位资料，2 号位，合成席1，出局";
  expect(await render(view, 0, roster(false))).toContain(`aria-label="${label}"`);
  expect(await render(view, 0, roster(true))).toContain(`aria-label="${label}，离线"`);
  expect(await render(view, 0)).toContain("2 号位，出局，离线");
});

describe("炸弹猫 · 六款大厅五人桌", () => {
  function table(stage: "request-target" | "defuse" | "reinsert", seat: number | null, now = 0) {
    const actor = 4;
    const seats = Array.from({ length: 5 }, (_, i) => ({ name: `合成玩家${i}`, offline: i === 1 }));
    const actions: FuseAction[] =
      stage === "request-target"
        ? [0, 1, 2, 3].map((target) => ({ type: stage, id: 1, target }))
        : stage === "defuse"
          ? [{ type: stage, id: 1 }]
          : Array.from({ length: 17 }, (_, i) => ({ type: stage, position: i + 1 }));
    const frame: PartyFrame = {
      game: "fuse",
      epoch: 1,
      seats,
      clock: { now, deadline: 15000, version: 8 },
      view: {
        ...initial(),
        ruleVersion: "fuse-round-1",
        direction: 1,
        actor,
        stage,
        deadline: 15000,
        turn: { seat: actor, kind: "normal", extraBySeat: [0, 0, 0, 0, 0] },
        remaining: 16,
        bombs: 3,
        players: seats.map(({ offline }, i) => ({
          seat: i,
          count: i === 1 ? 8 : 1,
          offline,
          out: null,
        })),
        self:
          seat === null
            ? null
            : {
                seat,
                hand: [{ id: 1, kind: stage === "defuse" ? "defuse" : "request" }],
                peek: null,
                prediction: null,
                actions: seat === actor ? actions : [],
              },
      },
    };
    return renderToString(
      createSSRApp(() =>
        h(PartyTable, {
          frame,
          self: seat,
          gameId: frame.view.gameId,
          roomId: "合成房",
          blocked: false,
        }),
      ),
    );
  }

  it("五号位能选全部四席，离线席只标记一次并保留手牌张数", async () => {
    const html = await table("request-target", 4);
    for (const i of [0, 1, 2, 3]) expect(html).toContain(`选择 ${i + 1} 号位，合成玩家${i}`);
    expect(html).toContain("查看座位资料，2 号位，合成玩家1，8，离线");
    expect(html).not.toContain("离线，离线");
    expect(html).not.toContain('aria-pressed="true"');
  });

  it("本人可选十七个位置，其他玩家和观战只见公开的拆除、放回进度", async () => {
    const own = await table("reinsert", 4);
    expect(own).toContain("牌底 · 第 17 张");
    expect(own.match(/<option value="\d+"/g)).toHaveLength(17);
    for (const seat of [0, null]) {
      for (const stage of ["defuse", "reinsert"] as const) {
        const other = await table(stage, seat);
        expect(other).toContain(stage === "defuse" ? "正在拆除炸弹" : "正在放回炸弹");
        expect(other).not.toMatch(/秘密放回位置|第 17 张|确认放回|确认拆除/);
      }
    }
  });

  it("到零时明确提示截止，不再出现可选位置", async () => {
    const html = await table("reinsert", 4, 15000);
    expect(html).toContain("已截止，等待同步");
    expect(html).not.toContain("秘密放回位置");
  });
});

describe("炸弹猫 · 拆除与秘密回插", () => {
  function returning(remaining: number, slots: number[]): FuseView {
    const v = initial();
    return {
      ...v,
      stage: "reinsert",
      remaining,
      bombs: remaining ? 1 : 0,
      discard: "defuse",
      self: { ...v.self, actions: slots.map((position) => ({ type: "reinsert", position })) },
    };
  }
  it("本人只选可拆除实体，下一版须另选获准间隙，选中不会自动发送", () => {
    const v = initial();
    const card = { id: 16, kind: "defuse" } as const;
    const s = mountSelection();
    s.props.view = {
      ...v,
      stage: "defuse",
      baseVersion: 9,
      self: { ...v.self, hand: [card, first], actions: [{ type: "defuse", id: 16 }] },
    };
    expect(s.canChoose(first)).toBe(false);
    s.choose(card);
    s.send(s.playable.value);
    expect(s.writes).toEqual([
      { gameId: v.gameId, expectedVersion: 9, action: { type: "defuse", id: 16 } },
    ]);
    s.props.view = { ...returning(5, [1, 2, 3, 4, 5, 6]), baseVersion: 10 };
    const option = s.positions.value.at(3);
    if (!option) throw Error("缺少第 4 个间隙");
    s.send(option);
    s.choosePosition(option);
    expect(s.writes).toHaveLength(1);
    s.props.view = { ...returning(5, [6, 5, 4, 3, 2, 1]), baseVersion: 10 };
    const current = s.insertion.value;
    expect(current?.position).toBe(4);
    s.send(option);
    expect(s.writes).toHaveLength(1);
    s.send(current);
    s.denials[0]?.();
    s.send(current);
    expect(s.writes).toHaveLength(2);
    expect(s.writes[1]?.action).toBe(current);
    expect(s.writes[1]?.expectedVersion).toBe(10);
  });
  it("取消离开后保留本人未确认的秘密位置，仍须使用最新授权手动提交", () => {
    const s = mountSelection();
    s.props.view = returning(4, [1, 2, 3, 4, 5]);
    const old = s.positions.value.at(1);
    if (!old) throw Error("缺少第二个间隙");
    s.choosePosition(old);
    s.props.busy = true;
    s.send(old);
    s.props.view = returning(4, [1, 2, 3, 4, 5]);
    s.props.seconds = 8;
    s.props.busy = false;
    expect(s.insertion.value?.position).toBe(2);
    s.send(old);
    expect(s.writes).toHaveLength(0);
    s.send(s.insertion.value);
    s.send(s.insertion.value);
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]?.action).toBe(s.positions.value[1]);
  });

  it("空堆仍明选，恢复不复选，失权和截止不写", () => {
    const s = mountSelection();
    const frame = returning(0, [1]);
    s.props.view = frame;
    const [only] = s.positions.value;
    if (!only) throw Error("缺唯一位置");
    expect(s.insertion.value).toBeUndefined();
    s.choosePosition(only);
    s.props.view = { ...frame, self: null };
    expect(s.positions.value).toHaveLength(0);
    s.props.view = frame;
    expect(s.insertion.value).toBeUndefined();
    s.choosePosition(only);
    s.props.seconds = 0;
    s.send(only);
    expect(s.writes).toHaveLength(0);
    expect(s.insertion.value).toBeUndefined();
  });
  it("同版掉线清除位置，恢复后仅可本人重新选择，旁席掉线不清选", () => {
    const s = mountSelection();
    const frame = returning(4, [1, 2, 3, 4, 5]);
    const offline = (seat: number) => ({
      ...frame,
      players: frame.players.map((p) => ({ ...p, offline: p.seat === seat })),
    });
    s.props.view = frame;
    const option = s.positions.value.at(1);
    if (!option) throw Error("缺少第二个间隙");
    s.choosePosition(option);
    s.props.view = offline(1);
    expect(s.insertion.value).toBe(option);
    s.props.view = offline(0);
    expect(s.blocked.value).toBe(true);
    s.send(option);
    s.props.view = frame;
    expect(s.blocked.value).toBe(false);
    expect(s.insertion.value).toBeUndefined();
    s.send(option);
    expect(s.writes).toHaveLength(0);
    s.choosePosition(option);
    s.send(s.insertion.value);
    expect(s.writes).toHaveLength(1);
  });
  it("同一份公开比例驱动仪针和数字，旁观和错席不显示私有入口", async () => {
    const frame = returning(4, [1, 2, 3, 4, 5]);
    const own = await render(frame, 0);
    expect(own.includes("秘密放回位置") && own.includes("第 4 张")).toBe(true);
    expect(own.includes("25%") && own.includes("rotate(63 50 50)")).toBe(true);
    for (const html of [await render(frame, 1), await render({ ...frame, self: null }, null)]) {
      expect(/秘密放回位置|确认放回|我的手牌|第 4 张/u.test(html)).toBe(false);
    }
    const empty = await render(returning(0, [1]), 0);
    expect(empty.includes("唯一位置") && empty.includes("风险未知")).toBe(true);
  });
});

describe("炸弹猫 · 转派与追加回合", () => {
  const card = { kind: "delegate", id: 4 } as const;
  const open = { type: "delegate", id: 4 } as const;
  const firstSeat = { type: "delegate-target", id: 4, target: 1 } as const;
  const other = { ...firstSeat, target: 2 };
  function frame(version: number, actions: FuseAction[]): FuseView {
    const v = initial();
    return {
      ...v,
      baseVersion: version,
      turn: { seat: 0, kind: "normal", extraBySeat: [0, 0, 0] },
      self: { ...v.self, hand: [card, ...v.self.hand.slice(1)], actions },
    };
  }

  it("仅本人可见获准目标，恢复不代选，非本人不能看到选席、手牌或确认", async () => {
    const v = frame(9, [other]);
    const html = await render(v, 0);
    expect(html.includes("转派对象") && html.includes("选择 3 号位")).toBe(true);
    expect(/选择 2 号位|aria-pressed="true"|确认交换|确认索要/.test(html)).toBe(false);
    expect(/<button[^>]*disabled[^>]*>确认转派<\/button>/.test(html)).toBe(true);
    for (const seat of [1, null])
      expect(/转派对象|选择 3 号位|确认转派|我的手牌/.test(await render(v, seat))).toBe(false);
  });

  it("分两次按本人版提交，换序重取原目标，撤权、旧回执和原引用均不补发", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.props.view = frame(8, [open]);
      s.choose(card);
      s.send(s.playable.value);
      s.send(open);
      expect(s.writes.length === 1 && s.writes[0]?.action === open).toBe(true);
      s.props.view = frame(9, [firstSeat, other]);
      s.send(firstSeat);
      s.chooseTarget(other);
      s.props.view = frame(9, [firstSeat]);
      s.props.view = frame(9, [firstSeat, other]);
      expect(s.target.value).toBeUndefined();
      s.chooseTarget(other);
      const fresh = { ...other };
      s.props.view = frame(9, [fresh, firstSeat]);
      s.send(other);
      s.send(firstSeat);
      expect(s.writes.length).toBe(1);
      s.send(s.target.value);
      s.denials[0]?.();
      s.chooseTarget(fresh);
      s.send(fresh);
      expect(s.writes.length).toBe(2);
      expect(s.writes[1]?.action === fresh && s.writes[1].expectedVersion === 9).toBe(true);
    });
    scope.stop();
  });

  it("追加中给牌仅临时转移操作权，回合归属、待追加次数和私有提示分别呈现", async () => {
    const v = initial();
    const turn = { seat: 2, kind: "extra", extraBySeat: [0, 0, 1] } as const;
    const reply = {
      ...v,
      turn,
      self: { ...v.self, request: { from: 2, target: 0 }, actions: [{ type: "give", id: 10 }] },
    } satisfies FuseView;
    const own = await render(reply, 0);
    expect(own.includes("3 号位 · 追加回合") && own.includes("请选一张牌给 3 号位")).toBe(true);
    const watch = await render({ ...v, actor: 2, turn, self: null }, null);
    expect(watch.includes("3 号位 · 追加回合") && watch.includes("剩 1 次（含本次）")).toBe(true);
    expect(/给牌|我的手牌|fw-actions/.test(watch)).toBe(false);
    const next = await render(
      { ...v, turn: { seat: 0, kind: "normal", extraBySeat: [0, 0, 2] } },
      0,
    );
    expect(next.includes("1 号位 · 正常回合") && next.includes("3 号位待追加 2 次")).toBe(true);
    expect((await render(v, 0)).includes("fw-round")).toBe(false);
  });
});

describe("炸弹猫 · 索要双方的本人操作", () => {
  const ask = { type: "request", id: 0 } as const;
  const card = { kind: "request", id: 0 } as const;
  const left = { type: "request-target", id: 0, target: 1 } as const;
  const right = { ...left, target: 2 };
  const a = { kind: "reverse", id: 4 } as const;
  const b = { kind: "reverse", id: 5 } as const;
  const give = { type: "give", id: b.id } as const;

  function frame(
    version: number,
    actions: FuseAction[],
    request?: { from: number; target: number },
  ): FuseView {
    const v = initial();
    return {
      ...v,
      baseVersion: version,
      actor: request?.target ?? 0,
      self: { ...v.self, hand: [card, a, b], actions, ...(request ? { request } : {}) },
    };
  }
  const answer = (actions: FuseAction[]) => frame(10, actions, { from: 1, target: 0 });

  it("同窗短暂阻止操作不撤销目标或给牌，期间撤权仍立即清选", () => {
    const s = mountSelection();
    s.props.view = { ...frame(9, [left, right]), stage: "request-target" };
    s.chooseTarget(right);
    s.props.busy = true;
    s.send(right);
    s.props.busy = false;
    expect(s.target.value).toBe(right);
    s.props.busy = true;
    s.props.view = { ...frame(9, [left]), stage: "request-target" };
    s.props.view = { ...frame(9, [left, right]), stage: "request-target" };
    s.props.busy = false;
    expect(s.target.value).toBeUndefined();
    s.props.view = { ...answer([give]), stage: "give" };
    s.choose(b);
    s.props.busy = true;
    s.send(give);
    s.props.busy = false;
    expect(s.playable.value).toBe(give);
    expect(s.writes).toHaveLength(0);
    s.send(give);
    expect(s.writes).toHaveLength(1);
  });

  it("仅从选席帧恢复目标，明确确认才发送本人版本，不沿用交换授权", async () => {
    const html = await render(frame(9, [right]), 0);
    expect(html.includes("选择 3 号位") && !html.includes("选择 2 号位")).toBe(true);
    expect(/<button[^>]*disabled[^>]*>确认索要<\/button>/.test(html)).toBe(true);
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.props.view = frame(8, [ask]);
      s.choose(card);
      s.send(s.playable.value);
      expect(s.writes[0]?.action === ask).toBe(true);
      s.props.view = frame(9, [left, right]);
      s.send(left);
      s.chooseTarget(right);
      const fresh = { ...right };
      s.props.view = frame(9, [fresh, left]);
      expect(s.target.value === fresh).toBe(true);
      s.send(right);
      s.send(left);
      expect(s.writes.length).toBe(1);
      s.send(s.target.value);
      s.denials[0]?.();
      s.send(fresh);
      expect(s.blocked.value).toBe(true);
      expect(s.writes.length).toBe(2);
      expect(s.writes[1]?.action === fresh && s.writes[1].expectedVersion === 9).toBe(true);
      s.denials[1]?.();
      s.chooseTarget(left);
      s.props.view = frame(9, [{ ...left, type: "swap-target" }]);
      expect(s.target.value).toBeUndefined();
    });
    scope.stop();
  });

  it("答复只允许给出获准的实体，同名换序不换牌，失权后不复选、不补发", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.props.view = answer([give]);
      expect(s.canChoose(a)).toBe(false);
      s.choose(a);
      s.send(give);
      expect(s.writes.length).toBe(0);
      s.choose(b);
      s.props.view = answer([]);
      s.props.view = answer([give]);
      expect(s.selected.value).toBeUndefined();
      s.choose(b);
      const fresh = { ...give };
      s.props.view = answer([fresh, { ...give, id: a.id }]);
      s.send(give);
      s.send(s.playable.value);
      s.send(fresh);
      expect(s.writes.length).toBe(1);
      expect(s.writes[0]?.action === fresh && s.writes[0].expectedVersion === 10).toBe(true);
      s.props.viewerSeat = null;
      expect(s.request.value).toBeUndefined();
      s.props.viewerSeat = 0;
      s.denials[0]?.();
      expect(s.blocked.value).toBe(true);
    });
    scope.stop();
  });

  it("发起席只等待，旁观、出局和错席不显示双方关系、答复者光圈或手牌", async () => {
    expect(await render(answer([give]), 0)).toContain("确认给牌");
    for (const v of [answer([]), frame(10, [give])]) {
      expect(await render(v, 0)).not.toContain("确认给牌");
    }
    const waiting = frame(10, [], { from: 0, target: 2 });
    const own = await render(waiting, 0);
    expect(own.includes("等待 3 号位给牌") && !own.includes("fw-actions")).toBe(true);
    for (const html of [
      await render(waiting, null),
      await render(answer([give]), 2),
      await render(answer([give]), null),
      await render({ ...waiting, players: [{ seat: 0, count: 0, out: "blast" }] }, 0),
    ]) {
      expect(/号位给牌|给牌|索要对象|我的手牌|fw-actions|v-active/.test(html)).toBe(false);
    }
  });

  it("无人可选时索要不可用，目标离席后不能发出原请求", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.props.view = frame(8, [{ type: "draw" }]);
      s.choose(card);
      expect(s.playable.value).toBeUndefined();
      s.props.view = frame(8, [ask]);
      s.choose(card);
      s.props.view = frame(9, [{ type: "draw" }]);
      s.send(ask);
      s.send(s.playable.value);
      expect(s.writes.length).toBe(0);
      expect(s.selected.value).toBeUndefined();
    });
    scope.stop();
  });
});

describe("炸弹猫 · 交换整手", () => {
  const card = { kind: "swap", id: 0 } as const;
  const open = { type: "swap", id: 0 } as const;
  const left = { type: "swap-target", id: 0, target: 1 } as const;
  const right = { ...left, target: 2 };
  function stage(version: number, actions: FuseAction[]): FuseView {
    const v = initial();
    return {
      ...v,
      baseVersion: version,
      self: { ...v.self, hand: [card, ...v.self.hand.slice(1)], actions },
    };
  }

  it("恢复按本人动作展示，无默认目标，不给其他席和观战暴露选席提示", async () => {
    const frame = stage(9, [right]);
    const html = await render(frame, 0);
    expect(html.includes("请选择交换全部手牌的玩家")).toBe(true);
    expect(html.includes("选择 3 号位") && !html.includes("选择 2 号位")).toBe(true);
    expect(html.includes('aria-pressed="true"')).toBe(false);
    expect(/<button[^>]*disabled[^>]*>确认交换<\/button>/.test(html)).toBe(true);
    for (const other of [
      await render(frame, 1),
      await render(frame, null),
      await render({ ...frame, self: null }, null),
      await render({ ...frame, actor: 1 }, 0),
      await render({ ...frame, players: [{ seat: 0, out: "blast", count: 0 }] }, 0),
    ])
      expect(/交换全部手牌|交换对象|选择 3 号位|确认交换/.test(other)).toBe(false);
  });

  it("两次确认各写一次，旧窗、旧回调和过期引用不能代选或解锁", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.props.view = stage(8, [open]);
      s.choose(card);
      s.send(s.playable.value);
      s.send(open);
      expect(s.writes.length).toBe(1);
      expect(s.writes[0]?.action === open).toBe(true);
      s.props.view = stage(9, [left, right]);
      s.send(left);
      s.choose(card);
      expect(s.selected.value).toBeUndefined();
      expect(s.writes.length).toBe(1);
      s.chooseTarget(right);
      const fresh = { ...right };
      s.props.view = stage(9, [fresh, { ...left }]);
      expect(s.target.value === fresh).toBe(true);
      s.chooseTarget(left);
      s.send(right);
      s.send(s.props.view.self?.actions[1]);
      expect(s.writes.length).toBe(1);
      s.send(s.target.value);
      s.send(fresh);
      expect(s.writes.length).toBe(2);
      expect(s.writes[1]?.expectedVersion).toBe(9);
      expect(s.writes[1]?.action === fresh).toBe(true);
      s.props.view = stage(8, [open]);
      s.props.view = stage(9, [left, right]);
      s.denials[0]?.();
      expect(s.blocked.value).toBe(true);
      s.denials[1]?.();
      expect(s.blocked.value).toBe(false);
      expect(s.target.value).toBeUndefined();
      s.chooseTarget(left);
      s.send(s.target.value);
      s.denials[1]?.();
      expect(s.blocked.value).toBe(true);
      expect(s.writes.length).toBe(3);
    });
    scope.stop();
  });

  it("撤销目标、换牌、失权与换局后不复选或补发", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      const frame = stage(9, [left, right]);
      for (const other of [
        stage(9, [left]),
        stage(9, [{ ...right, id: 1 }]),
        { ...frame, self: null },
        { ...frame, gameId: "另一局" },
      ]) {
        s.props.view = frame;
        s.chooseTarget(right);
        expect(s.target.value === right).toBe(true);
        s.props.view = other;
        s.props.view = frame;
        expect(s.target.value).toBeUndefined();
        s.send(right);
      }
      s.chooseTarget(left);
      s.props.viewerSeat = null;
      expect(s.targets.value.length).toBe(0);
      s.props.viewerSeat = 0;
      expect(s.target.value).toBeUndefined();
      expect(s.writes.length).toBe(0);
    });
    scope.stop();
  });
});

describe("炸弹猫 · 单一受众投影", () => {
  it("不替旧夹具补方向，新夹具本人和旁观只展示明确的座号顺序", async () => {
    const v = initial();
    expect((await render(v, 0)).includes("fw-direction")).toBe(false);
    for (const direction of [1, -1] as const) {
      const label = direction === 1 ? "座号递增" : "座号递减";
      const mine = await render({ ...v, direction }, 0);
      const watching = await render({ ...v, direction, self: null }, null);
      expect(mine.includes(label) && watching.includes(label)).toBe(true);
      expect(watching.includes("fw-actions")).toBe(false);
    }
  });

  it.each(["shuffle", "skip", "reverse"] as const)(
    "按当前许可和实体提交 %s，不推演下一席",
    (kind) => {
      const scope = effectScope();
      scope.run(() => {
        const s = mountSelection();
        const v = initial();
        const a = { kind, id: 3 },
          b = { kind, id: 4 };
        const action = { type: kind, id: b.id };
        const self = {
          ...v.self,
          hand: [a, b, first],
          actions: [action, { type: "draw" } as const],
        };
        s.props.view = { ...v, direction: 1, self };
        s.choose(a);
        expect(s.playable.value).toBeUndefined();
        s.send(action);
        expect(s.writes.length).toBe(0);
        s.choose(b);
        s.send(s.playable.value);
        s.send(action);
        expect(s.writes.length).toBe(1);
        expect(s.writes[0]?.action === action).toBe(true);
        expect(s.props.view.actor).toBe(0);
        expect(s.props.view.direction).toBe(1);
        expect(s.props.view.remaining).toBe(v.remaining);
        s.props.view = {
          ...v,
          baseVersion: null,
          phase: "paused",
          actor: null,
          self: { ...self, actions: [] },
        };
        expect(s.selected.value).toBeUndefined();
        expect(s.blocked.value).toBe(true);
      });
      scope.stop();
    },
  );

  it("牌面和弃牌用新名字，公开占比不随本人探雷结果变化", async () => {
    const base = initial();
    const view: FuseView = {
      ...base,
      bombs: 1,
      discard: "delegate",
      self: { ...base.self, prediction: { depth: 1 } },
    };
    const own = await render(view, 0);
    for (const name of ["瞭望", "探雷", "打捞", "转派"]) expect(own).toContain(name);
    for (const html of [own, await render({ ...view, self: null }, null)]) {
      expect(html).toContain('aria-label="公开炸弹占比 20%"');
      expect(html).toContain("炸弹占比");
      expect(html).toContain("转派");
    }
    for (const [bombs, percent, angle] of [
      [0, 0, 0],
      [5, 100, 252],
    ] as const) {
      const gauge = await render({ ...base, bombs }, 0);
      expect(gauge).toContain(`公开炸弹占比 ${percent}%`);
      expect(gauge).toContain(`rotate(${angle} 50 50)`);
    }
    expect(await render({ ...base, bombs: 6 }, 0)).toContain("风险未知");
  });

  it("瞭望和探雷只出现于当前本人，缺少公开摘要不猜弃牌和炸弹比例", async () => {
    const base = initial();
    const view: FuseView = {
      ...base,
      self: { ...base.self, peek: ["swap", "request", "bomb"], prediction: { depth: 3 } },
    };
    const own = await render(view, 0);
    for (const part of ["我的手牌", "交换、索要、炸弹", "第 3 张", "风险未知", "弃牌区"])
      expect(own.includes(part), part).toBe(true);
    const none = await render({ ...base, self: { ...base.self, prediction: { depth: null } } }, 0);
    expect(none.includes("牌堆中没有炸弹")).toBe(true);
    for (const html of [
      await render({ ...view, self: null }, null),
      await render(view, null),
      await render(view, 1),
      await render({ ...view, players: [{ seat: 0, out: "blast", count: 0 }] }, 0),
      await render({ ...view, phase: "end", baseVersion: null }, 0),
    ]) {
      expect(/我的手牌|仅你可见|fw-actions|fw-note|交换、索要|第 3 张/.test(html)).toBe(false);
    }
    const paused = await render({ ...view, phase: "paused", actor: null, baseVersion: null }, 0);
    expect(paused.includes("已暂停") && !paused.includes("对局已结束")).toBe(true);
  });

  it("只有同局同版公开数据生成风险读数，空牌堆及非法计数不显示百分比", () => {
    const v = initial();
    const pile = {
      gameId: v.gameId,
      baseVersion: v.baseVersion,
      bombs: 2,
      discard: "peek",
    } as const;
    expect(publicPile(v, pile)).toEqual({ risk: 40, discard: "peek" });
    expect(publicPile(v, undefined)).toBeNull();
    expect(publicPile(v, { ...pile, gameId: "另一局" })).toBeNull();
    expect(publicPile(v, { ...pile, baseVersion: 7 })).toBeNull();
    for (const bombs of [-1, 6, 1.5]) expect(publicPile(v, { ...pile, bombs })?.risk).toBeNull();
    expect(publicPile({ ...v, remaining: 0 }, pile)?.risk).toBeNull();
  });

  it("中央炸弹和十种手牌均有图标及名称", async () => {
    const v = initial();
    const hand = (Object.keys(fuseCards) as FuseKind[])
      .filter((k) => k !== "bomb")
      .map((kind, id) => ({ kind, id }));
    const html = await render(
      {
        ...v,
        players: [{ seat: 0, count: hand.length, out: null }],
        self: { ...v.self, hand, actions: [{ type: "draw" }] },
      },
      0,
    );
    expect(hand).toHaveLength(10);
    expect(html.match(/class="fw-glyph"/g)).toHaveLength(11);
    for (const { kind } of hand) expect(html.includes(fuseCards[kind][0])).toBe(true);
  });

  it("手中有牌不能代替授权，动作名单只允许摸牌时不可出牌", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection(),
        base = initial();
      s.props.view = { ...base, self: { ...base.self, actions: [{ type: "draw" }] } };
      s.choose(first);
      expect(s.selected.value?.id).toBe(first.id);
      expect(s.playable.value).toBeUndefined();
      s.send(actions[1]);
      s.send(s.draw.value);
      expect(s.writes.length).toBe(0);
      s.clear();
      s.props.seats = [{ name: "合成席", offline: true }];
      s.send(s.draw.value);
      expect(s.writes.length).toBe(0);
      s.props.seats = [{ name: "合成席" }];
      s.send(s.draw.value);
      expect(s.writes.length).toBe(1);
      expect(s.writes[0]?.action.type).toBe("draw");
    });
    scope.stop();
  });

  it("同窗同步保留未提交的手牌，阻止误点，期间截止后不复选", () => {
    const s = mountSelection();
    s.choose(first);
    s.props.busy = true;
    s.choose(first);
    s.send(s.playable.value);
    s.send(s.draw.value);
    s.props.busy = false;
    expect(s.selected.value).toBe(first);
    expect(s.playable.value).toBe(actions[1]);
    s.props.busy = true;
    s.props.seconds = 0;
    s.props.seconds = 10;
    s.props.busy = false;
    expect(s.selected.value).toBeUndefined();
    expect(s.writes).toHaveLength(0);
  });

  it("同版换序保留选牌，撤权、归零、切观战和换窗均清选且不复活", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      const base = initial();
      s.choose(first);
      s.props.view = {
        ...base,
        self: {
          ...base.self,
          actions: [...actions].reverse().map((a) => ({ ...a })),
          hand: base.self.hand.map((c) => ({ ...c })).reverse(),
        },
      };
      s.props.seconds = 19;
      expect(s.playable.value?.type).toBe("peek");
      expect(s.playable.value === s.props.view.self?.actions[2]).toBe(true);
      s.send(actions[1]);
      s.send(s.draw.value);
      expect(s.writes.length).toBe(0);
      s.props.view = { ...base, self: { ...base.self, actions: [{ type: "peek", id: 9 }] } };
      s.props.view = base;
      expect(s.selected.value).toBeUndefined();
      s.choose(first);
      s.props.seconds = 0;
      s.props.seconds = 5;
      expect(s.selected.value).toBeUndefined();
      s.choose(first);
      s.props.viewerSeat = null;
      expect(s.me.value).toBeNull();
      s.props.viewerSeat = 0;
      expect(s.selected.value).toBeUndefined();
      s.choose(first);
      s.props.view = { ...base, baseVersion: 9 };
      expect(s.selected.value).toBeUndefined();
      expect(s.writes.length).toBe(0);
    });
    scope.stop();
  });

  it("未知结果、同窗回退和过时拒绝不重复提交，当前明确拒绝才可重选", () => {
    const scope = effectScope();
    scope.run(() => {
      const s = mountSelection();
      s.choose(first);
      s.send(s.playable.value);
      s.send(actions[1]);
      expect(s.writes.length).toBe(1);
      expect(s.writes[0]?.expectedVersion).toBe(8);
      expect(s.writes[0]?.action === actions[1]).toBe(true);
      s.denials[0]?.();
      expect(s.selected.value).toBeUndefined();
      s.send(s.draw.value);
      s.props.busy = true;
      s.props.view = { ...initial(), baseVersion: 7 };
      expect(s.me.value).toBeNull();
      s.props.view = initial();
      s.props.busy = false;
      s.denials[0]?.();
      s.send(s.draw.value);
      expect(s.writes.length).toBe(2);
      s.props.viewerSeat = null;
      s.props.viewerSeat = 0;
      s.denials[1]?.();
      s.send(s.draw.value);
      expect(s.writes.length).toBe(2);
      s.props.view = { ...initial(), baseVersion: 9 };
      s.send(s.draw.value);
      expect(s.writes.length).toBe(3);
      expect(s.writes[2]?.expectedVersion).toBe(9);
    });
    scope.stop();
  });
});

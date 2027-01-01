// 场景清单 rows 用 0 起索引，依序对应 M01～M48。名称和主题都不是唯一键。
// 仅条件 = 规则有判据或可组合标题，但本免费桌没有足够的公开回执。预留只进点播。
// source 是核对用的来源说明，绝不在客户端取引擎、解析摘要或求值。
import type { FreeRoom } from "./free-room.js";
import type { MahjongView } from "./table-views.js";

export const mahjongSources = {
  m1: "games/mahjong/src/standard/score.ts · finish().theory.wins[]，每项记为 W",
  m2: "games/mahjong/src/sichuan/rules.ts · finish().batches[].wins[].score，每项记为 S",
  m1View:
    "games/mahjong/src/standard/free.ts · project().view，只投影副露等，result 至多含 winners",
  m2View: "games/mahjong/src/sichuan/free-room.ts · tableView，批次仅有 kind 和 wins[].seat",
  room: "apps/server/four/launch-rooms.mjs · finished 可附 mahjongWin，不发送最后一帧",
  adjudication:
    "games/mahjong/src/core/response.ts · resolveWindow；standard/table.ts 和 sichuan/play.ts 落副露",
} as const;

type Trigger =
  | "chi"
  | "pong"
  | "openKong"
  | "concealedKong"
  | "addedKong"
  | "self"
  | "afterKongSelf"
  | "rob"
  | "discard"
  | "afterKongDiscard"
  | "multiDiscard";
type Gate = {
  readonly status: "当前可用" | "仅条件" | "未支持";
  readonly source: string;
  readonly trigger: Trigger | null;
};
const off = (source: string): Gate => ({ status: "未支持", source, trigger: null });
const when = (source: string): Gate => ({ status: "仅条件", source, trigger: null });
const live = (trigger: Trigger, source: string): Gate => ({ status: "当前可用", source, trigger });
const noM1 = off("大众无此项");
const noM2 = off("四川无此项");
const reserve = off("预留点播，无现行独立裁决");
const meld = (kind: "chi" | "pong" | "openKong" | "concealedKong") =>
  live(kind, "view.melds[席] 新增 " + kind);
const batch = (kind: "self" | "rob" | "discard" | "multiDiscard", source: string) =>
  live(kind, "view.batches 新增 " + source + "，只限未终局批次");
type Row = readonly [
  name: string,
  theme: number,
  scope: string,
  category: string,
  m1: Gate,
  m2: Gate,
  note?: string,
];
const rows: readonly Row[] = [
  ["天胡", 0, "预留", "预留", reserve, reserve],
  ["地胡", 1, "预留", "预留", reserve, reserve],
  ["十三幺", 2, "预留", "预留", off("不收此拆型"), off("无字牌")],
  ["大三元", 3, "预留", "预留", reserve, off("无字牌")],
  ["大四喜", 4, "预留", "预留", reserve, off("无字牌")],
  ["十八罗汉", 5, "预留", "预留", reserve, reserve, "四杠不触发称号"],
  ["七对", 6, "共用", "牌形", when("W.pattern = 七对"), when("S.base = 七对")],
  [
    "清龙七对",
    7,
    "川组合",
    "组合",
    noM1,
    when("S.base = 七对 且 S.bonuses 含清一色、根"),
    "保留原根数",
  ],
  ["普通胡", 8, "大众", "牌形", when("W.pattern = 普通"), noM2, "无更具体标题时使用，不按总番判断"],
  ["平胡", 9, "四川", "牌形", noM1, when("S.base = 平胡")],
  ["碰碰胡", 10, "大众", "牌形", when("W.pattern = 碰碰胡"), noM2],
  ["对对胡", 10, "四川", "牌形", noM1, when("S.base = 对对胡")],
  ["混一色", 1, "大众", "花色", when("W.fan.混一色"), noM2],
  ["清一色", 9, "共用", "花色", when("W.fan.清一色"), when("S.bonuses.清一色")],
  ["字一色", 4, "大众", "花色", when("W.fan.字一色"), off("无字牌")],
  [
    "自摸",
    8,
    "共用",
    "来源",
    live("self", "finished.mahjongWin 为相邻终版 self 且胜席为摸打方"),
    batch("self", "self 单席"),
    "不能据此认定杠上花",
  ],
  [
    "杠上花",
    13,
    "共用",
    "来源",
    when("W.fan.杠上花"),
    live("afterKongSelf", "相邻公开版确认杠成立并补摸，下一版同席新增 self 批次且继续血战"),
    "替代本次 M16，缺少补摸前版时仅播自摸",
  ],
  [
    "杠上炮",
    14,
    "共用",
    "来源",
    when("W.fan.杠上炮"),
    live("afterKongDiscard", "公开补摸后同席立即弃牌，收窗新增单席 discard 批次且继续血战"),
    "替代本次 M38，多响只播 M32",
  ],
  [
    "抢杠胡",
    10,
    "共用",
    "来源",
    live("rob", "相邻抢杠窗收窗后 finished.mahjongWin 为 rob，全部胜席只播一次"),
    batch("rob", "rob 有胜席"),
    "有抢杠窗不等于抢杠成功",
  ],
  ["海底", 12, "大众", "来源", when("W.fan.海底"), noM2],
  ["河底", 12, "大众", "来源", when("W.fan.河底"), noM2],
  ["根", 9, "四川", "副标", noM1, when("S.bonuses.根"), "只展示原根数，不数暗牌或重算奖励"],
  ["金钩钓", 11, "四川", "番项", noM1, when("S.bonuses.金钩钓")],
  ["将对", 10, "四川", "番项", noM1, when("S.bonuses.将对")],
  ["带幺九", 1, "四川", "番项", noM1, when("S.bonuses.带幺九")],
  [
    "龙七对",
    15,
    "川组合",
    "组合",
    noM1,
    when("S.base = 七对 且 S.bonuses.根"),
    "同席清一色优先 M08",
  ],
  [
    "清七对",
    6,
    "组合",
    "组合",
    when("W.pattern = 七对 且 W.fan.清一色"),
    when("S.base = 七对 且 S.bonuses.清一色"),
    "四川有根优先 M08",
  ],
  [
    "清碰",
    10,
    "组合",
    "组合",
    when("W.pattern = 碰碰胡 且 W.fan.清一色"),
    when("S.base = 对对胡 且 S.bonuses.清一色"),
  ],
  ["清金钩钓", 11, "川组合", "组合", noM1, when("S.bonuses 含清一色、金钩钓")],
  ["将金钩钓", 11, "川组合", "组合", noM1, when("S.bonuses 含将对、金钩钓")],
  ["清幺九", 1, "川组合", "组合", noM1, when("S.bonuses 含清一色、带幺九"), "不与 M42 混用"],
  [
    "一炮多响",
    15,
    "共用",
    "批次",
    live(
      "multiDiscard",
      "弃牌窗与相邻终版 finished.mahjongWin 同一放铳席，含杠上炮，整批至少两家胡",
    ),
    batch("multiDiscard", "discard 多席"),
    "整批一次，标全胜席，不并入 rob",
  ],
  ["吃", 9, "大众动作", "副露", meld("chi"), off("四川禁吃"), "仅上家弃牌，选项与私锁不触发"],
  ["碰", 10, "共用动作", "副露", meld("pong"), meld("pong")],
  ["明杠", 10, "共用动作", "副露", meld("openKong"), meld("openKong"), "仅直杠"],
  [
    "暗杠",
    9,
    "共用动作",
    "副露",
    meld("concealedKong"),
    meld("concealedKong"),
    "只有种类与席位，不输出牌面",
  ],
  [
    "补杠",
    10,
    "共用动作",
    "副露",
    live("addedKong", "view.melds 同位 pong → addedKong"),
    live("addedKong", "view.melds 同位 pong → addedKong"),
    "收窗成立才播",
  ],
  [
    "胡",
    8,
    "共用动作",
    "批次",
    when("W.source 为 discard 或 kongDiscard"),
    batch("discard", "discard 单席"),
    "多响用 M32，不叠播",
  ],
  ["小三元", 3, "预留", "预留", reserve, off("无字牌")],
  ["小四喜", 4, "预留", "预留", reserve, off("无字牌")],
  ["绿一色", 9, "预留", "预留", reserve, reserve],
  ["清幺九", 5, "预留", "预留", reserve, noM2, "大众扩展示意，与四川 M31 分开"],
  ["连七对", 6, "预留", "预留", reserve, reserve],
  ["九莲宝灯", 5, "预留", "预留", reserve, reserve],
  ["四暗刻", 2, "预留", "预留", reserve, reserve],
  ["双龙七对", 15, "预留", "预留", noM1, reserve, "不另立称号，仍按龙七对和原根数"],
  ["清双龙七对", 7, "预留", "预留", noM1, reserve, "不另立称号，仍按清龙七对和原根数"],
  ["清十八罗汉", 5, "预留", "预留", reserve, reserve],
];

export const mahjongScenes = rows.map(
  ([name, theme, scope, category, m1, m2, note], index) =>
    ({
      id: "M" + String(index + 1).padStart(2, "0"),
      index,
      name,
      scope,
      category,
      theme,
      atlas: Math.floor(theme / 4),
      quadrant: theme % 4,
      m1,
      m2,
      note: note ?? "",
    }) as const,
);

// 仅传经宿主校验的同一订阅视图。每个桌面实例独立创建，重连、换席或恢复时先 reset()。
// 初帧、补帧只同步基线。调用方在新操作到达时收起旧效果，减动时用同一结果做静态提示。
type PublicView = Pick<
  MahjongView,
  | "gameId"
  | "variant"
  | "viewerSeat"
  | "version"
  | "stage"
  | "actor"
  | "remaining"
  | "melds"
  | "batches"
  | "offer"
>;

function mark(v: PublicView, epoch: number) {
  if (
    !v.gameId ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0 ||
    !Number.isSafeInteger(v.version) ||
    v.version < 1 ||
    v.stage === "end" ||
    !v.melds ||
    v.melds.length !== 4 ||
    (v.variant === "四川麻将" && !v.batches)
  )
    return null;
  // 不缓存整帧、私有字段、牌面、计时或姓名。
  return {
    epoch,
    id: v.gameId,
    variant: v.variant,
    viewer: v.viewerSeat,
    version: v.version,
    stage: v.stage,
    actor: v.actor,
    remaining: v.remaining,
    offer: v.offer?.kind,
    source: v.offer?.source,
    melds: v.melds.map((group) => group.map((m) => m.kind)),
    batches: v.batches?.length ?? 0,
  };
}

type Mark = NonNullable<ReturnType<typeof mark>>;

function drewOne(a: Mark, b: Mark) {
  return Number.isSafeInteger(b.remaining) && b.remaining >= 0 && a.remaining === b.remaining + 1;
}

function changedMeld(a: Mark, b: Mark, seat: number): Trigger | null {
  const before = a.melds[seat],
    after = b.melds[seat];
  if (!before || !after) return null;
  if (
    after.length === before.length &&
    a.stage === "response" &&
    a.offer === "rob" &&
    a.source === seat &&
    before.some((k, i) => k === "pong" && after[i] === "addedKong")
  )
    return "addedKong";
  if (after.length !== before.length + 1 || !before.every((k, i) => after[i] === k)) return null;
  const k = after.at(-1);
  if (a.stage === "turn" && a.actor === seat && k === "concealedKong") return k;
  if (a.stage !== "response" || a.offer !== "discard" || a.source === seat) return null;
  if (k === "chi") return b.variant === "大众麻将" ? k : null;
  return k === "pong" || k === "openKong" ? k : null;
}

function cue(mark: Pick<Mark, "variant">, trigger: Trigger, seats: number[]) {
  const game = mark.variant === "大众麻将" ? "m1" : "m2";
  const scene = mahjongScenes.find((r) => r[game].trigger === trigger);
  if (scene?.[game].status !== "当前可用") return null;
  // 不把核对说明、编号或回执字段带入文案。
  return { index: scene.index, name: scene.name, theme: scene.theme, seats };
}

export type MahjongCue = NonNullable<ReturnType<typeof cue>>;

function validSeat(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 4;
}

// 仅接收宿主已核验的当前房间。跨终局换页只保留公开标记，不传手牌或摘要给动效层。
export function mahjongFinishStep(room: FreeRoom) {
  if (room.game !== "m1" || room.phase === "waiting") return null;
  const scope = JSON.stringify([room.epoch, room.roomId, room.game, room.self, room.gameId]);
  const revision = room.version;
  if (room.phase === "playing") {
    const { frame, stateVersion: version } = room;
    if (
      frame.game !== "m1" ||
      frame.epoch !== room.epoch ||
      frame.view.gameId !== room.gameId ||
      frame.view.viewerSeat !== room.self ||
      frame.view.version !== version
    )
      return null;
    const { stage, offer } = frame.view;
    const actor = stage === "turn" ? frame.view.actor : null;
    const robSource = stage === "response" && offer?.kind === "rob" ? offer.source : null;
    const discardSource = stage === "response" && offer?.kind === "discard" ? offer.source : null;
    return {
      scope,
      revision,
      phase: room.phase,
      version,
      actor,
      ...(validSeat(robSource) ? { robSource } : {}),
      ...(validSeat(discardSource) ? { discardSource } : {}),
    };
  }
  const win = room.mahjongWin;
  const seats = Array.isArray(win?.seats) && win.seats.length <= 3 ? [...win.seats] : [];
  return {
    scope,
    revision,
    phase: room.phase,
    version: win?.version,
    kind: win?.kind,
    seats,
    ...(win?.kind === "discard" && validSeat(win.source) ? { source: win.source } : {}),
  };
}

export type MahjongFinishStep = NonNullable<ReturnType<typeof mahjongFinishStep>>;

// 首帧即终局只封存。已封存的同局不能被旧摸打帧重新打开，即使随后重读同一回执。
export function createMahjongFinishReader() {
  let previous: MahjongFinishStep | null = null;
  return (next: MahjongFinishStep | null) => {
    const last = previous;
    if (!last || !next || last.scope !== next.scope) {
      previous = next;
      return null;
    }
    if (last.phase === "finished" || next.revision <= last.revision) return null;
    previous = next;
    if (
      next.phase !== "finished" ||
      next.revision !== last.revision + 1 ||
      !Number.isSafeInteger(last.version) ||
      last.version < 1 ||
      !Number.isSafeInteger(next.version) ||
      next.version !== last.version + 1 ||
      !next.seats.length ||
      !next.seats.every(validSeat) ||
      new Set(next.seats).size !== next.seats.length
    )
      return null;
    if (next.kind === "self" && next.seats.length === 1 && next.seats[0] === last.actor)
      return cue({ variant: "大众麻将" }, "self", next.seats);
    if (next.kind === "rob" && last.robSource !== undefined && !next.seats.includes(last.robSource))
      return cue({ variant: "大众麻将" }, "rob", next.seats);
    if (
      next.kind === "discard" &&
      next.seats.length >= 2 &&
      last.discardSource !== undefined &&
      next.source === last.discardSource &&
      !next.seats.includes(last.discardSource)
    )
      return cue({ variant: "大众麻将" }, "multiDiscard", next.seats);
    return null;
  };
}

export function createMahjongCueReader() {
  let previous: (Mark & { afterKong?: true }) | null = null;
  return {
    reset() {
      previous = null;
    },
    read(view: PublicView, epoch: number) {
      const a = previous,
        b = mark(view, epoch);
      if (
        a &&
        b &&
        a.epoch === b.epoch &&
        a.id === b.id &&
        a.variant === b.variant &&
        a.viewer === b.viewer &&
        b.version <= a.version
      )
        return null;
      previous = b;
      if (
        !a ||
        !b ||
        a.epoch !== b.epoch ||
        a.id !== b.id ||
        a.variant !== b.variant ||
        a.viewer !== b.viewer ||
        b.version !== a.version + 1
      )
        return null;

      // 仅将四川已确认的补摸延续到同席紧接的弃牌窗。抢杠窗和私锁都不触发。
      if (b.stage === "response") {
        if (
          a.afterKong &&
          a.stage === "turn" &&
          b.actor === null &&
          b.offer === "discard" &&
          b.source === a.actor &&
          b.remaining === a.remaining &&
          b.batches === a.batches
        )
          previous = { ...b, afterKong: true };
        return null;
      }
      if (b.stage !== "turn" || b.actor === null) return null;
      if (b.batches !== a.batches) {
        if (b.variant !== "四川麻将" || b.batches !== a.batches + 1) return null;
        const batch = view.batches?.[a.batches];
        if (!batch?.wins.length) return null;
        const seats = batch.wins.map((w) => w.seat);
        if (batch.kind === "self") {
          if (a.stage !== "turn" || seats.length !== 1 || seats[0] !== a.actor) return null;
          // 自摸后仍在血战，下一在局者已实摸。仅消费紧邻上一版的补摸标记。
          const flower = a.afterKong && validSeat(b.actor) && b.actor !== a.actor && drewOne(a, b);
          return cue(b, flower ? "afterKongSelf" : "self", seats);
        }
        if (a.stage !== "response" || batch.kind !== a.offer) return null;
        if (batch.kind === "rob") return cue(b, "rob", seats);
        if (batch.kind === "discard") {
          if (seats.length > 1) return cue(b, "multiDiscard", seats);
          const winner = seats[0];
          if (
            a.afterKong &&
            validSeat(winner) &&
            winner !== a.source &&
            validSeat(b.actor) &&
            b.actor !== winner &&
            drewOne(a, b)
          )
            return cue(b, "afterKongDiscard", seats);
          return cue(b, "discard", seats);
        }
        return null;
      }
      const trigger = changedMeld(a, b, b.actor);
      // 四川三种杠均在成立时立即尾补。仅凭旧副露、抢杠窗或余张减少都不能确认。
      if (
        b.variant === "四川麻将" &&
        validSeat(b.actor) &&
        drewOne(a, b) &&
        (trigger === "concealedKong" ||
          trigger === "addedKong" ||
          (trigger === "openKong" && validSeat(a.source)))
      )
        previous = { ...b, afterKong: true };
      return trigger ? cue(b, trigger, [b.actor]) : null;
    },
  };
}

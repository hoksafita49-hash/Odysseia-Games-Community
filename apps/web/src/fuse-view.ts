import { computed, ref, watch } from "vue";

// 只接收一个受众的 project 结果。Web 无引擎包依赖，保留可结构赋值的只读界面。
export const fuseCards = {
  bomb: ["炸弹", "摸到后须拆除，否则出局。", "#5c6183", "#272b49"],
  defuse: ["拆除", "拆除后，秘密选个位置放回炸弹。", "#ff6862", "#be262a"],
  peek: ["瞭望", "偷看牌顶最多三张，顺序不变。", "#ba77ff", "#8130bf"],
  predict: ["探雷", "只告诉你最近的炸弹在第几张。", "#6670f6", "#403ab7"],
  shuffle: ["洗牌", "重新洗乱牌堆，之前的线索失效。", "#27cabc", "#007d7e"],
  bottom: ["打捞", "改摸最底下一张，也可能摸到炸弹。", "#73ce5c", "#28792d"],
  skip: ["跳过", "这回合不用摸牌，直接结束。", "#64a8ff", "#1366bf"],
  reverse: ["转向", "反转行动方向，本回合免摸牌。", "#ec76aa", "#af275d"],
  delegate: ["转派", "本回合免摸牌，指定一人立即多走一回合。", "#ff9e47", "#ba4f09"],
  request: ["索要", "向一人要牌，由对方挑一张交给你。", "#f1bf39", "#925b06"],
  swap: ["交换", "与一名玩家互换全部手牌。", "#5cbbdd", "#126889"],
} as const;

export type FuseKind = keyof typeof fuseCards;
export type FuseAction =
  | { type: "draw" }
  | { type: "defuse"; id: number }
  | { type: "reinsert"; position: number }
  | { type: "peek" | "predict" | "bottom" | "shuffle" | "skip" | "reverse" | "swap"; id: number }
  | { type: "swap-target"; id: number; target: number }
  | { type: "delegate"; id: number }
  | { type: "delegate-target"; id: number; target: number }
  | { type: "request"; id: number }
  | { type: "request-target"; id: number; target: number }
  | { type: "give"; id: number };
type Reinsert = Extract<FuseAction, { type: "reinsert" }>;
type Target = Extract<FuseAction, { target: number }>;
export type FuseCard = { id: number; kind: FuseKind };
export interface FuseView {
  gameId: string;
  ruleVersion: string;
  baseVersion: number | null;
  phase: "act" | "paused" | "end";
  stage?:
    | "turn"
    | "request-target"
    | "delegate-target"
    | "swap-target"
    | "give"
    | "defuse"
    | "reinsert"
    | "end";
  deadline?: number | null;
  actor: number | null;
  // 仅显式转派试算提供。索要时 actor 暂为答复席，回合归属不变。
  turn?: { seat: number; kind: "normal" | "extra"; extraBySeat: readonly number[] };
  direction?: 1 | -1 | undefined;
  remaining: number;
  bombs?: number;
  discard?: FuseKind;
  players: readonly {
    seat: number;
    count: number;
    offline?: boolean;
    out: "blast" | "exit" | "timeout" | null;
  }[];
  self: null | {
    seat: number;
    request?: { from: number; target: number };
    hand: readonly FuseCard[];
    actions: readonly FuseAction[];
    peek: readonly FuseKind[] | null;
    prediction: { depth: number | null } | null;
  };
}

export interface FuseProps {
  view: FuseView;
  // 来自宿主当前的已认证受众。换订阅时由父级卸载旧桌，未绑定或旁观传 null。
  viewerSeat: number | null;
  seats?: readonly { name: string; avatar?: string; offline?: boolean }[] | undefined;
  seconds?: number | null | undefined;
  duration?: number | undefined;
  busy?: boolean | undefined;
  // 仅可补充同局同版的公开牌堆摘要。没有公开依据时省略。
  publicPile?:
    | { gameId: string; baseVersion: number; discard?: FuseKind; bombs?: number }
    | undefined;
}
export type FusePacket = { gameId: string; expectedVersion: number; action: FuseAction };

export function publicPile(view: FuseView, pile: FuseProps["publicPile"]) {
  const summary = view.bombs !== undefined || view.discard !== undefined ? view : pile;
  if (!summary || summary.gameId !== view.gameId || summary.baseVersion !== view.baseVersion)
    return null;
  const { bombs, discard } = summary;
  const total = view.remaining;
  const risk =
    bombs !== undefined &&
    Number.isSafeInteger(bombs) &&
    bombs >= 0 &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    bombs <= total
      ? Math.round((bombs / total) * 100)
      : null;
  return { risk, discard };
}

function matches(a: FuseAction, card: FuseCard) {
  if (!("id" in a) || a.id !== card.id) return false;
  if (a.type === "give") return true;
  return a.type === card.kind;
}

// 沿用实体选择与当窗确认。只保留本人的选择键，不缓存整帧或私有观察。
export function useFuseSelection(
  props: Readonly<FuseProps>,
  submit: (packet: FusePacket, rejected: () => void) => void,
) {
  const highest = ref(-1);
  const picked = ref<{ id: number; kind: FuseKind; intent: FuseAction["type"] | undefined }>();
  const chosen = ref<Target>();
  const position = ref<number>();
  const pending = ref<symbol>();
  const stale = computed(() => {
    const v = props.view;
    return v.phase === "act" && (v.baseVersion === null || v.baseVersion < highest.value);
  });
  const seat = computed(() => props.view.players.find((p) => p.seat === props.viewerSeat));
  const me = computed(() => {
    const { self, phase } = props.view;
    return !stale.value &&
      phase !== "end" &&
      self &&
      seat.value?.out === null &&
      self.seat === props.viewerSeat
      ? self
      : null;
  });
  const expired = computed(
    () => props.seconds != null && !(props.seconds > 0 && Number.isFinite(props.seconds)),
  );
  const available = computed(() => {
    const v = props.view;
    return (
      !!me.value &&
      v.phase === "act" &&
      v.actor === me.value.seat &&
      v.baseVersion !== null &&
      Number.isSafeInteger(v.baseVersion) &&
      v.baseVersion >= 0 &&
      !seat.value?.offline &&
      !props.seats?.[me.value.seat]?.offline &&
      !expired.value
    );
  });
  // 只有索要双方的本人帧带有请求，不能从公共行动者或手牌数猜测。
  const request = computed(() => {
    const mine = me.value;
    const r = mine?.request;
    return r && props.view.actor === r.target && (mine.seat === r.from || mine.seat === r.target)
      ? r
      : undefined;
  });
  const actions = computed(() => {
    const mine = me.value;
    if (!available.value || !mine) return [];
    if (props.view.stage === "defuse") return mine.actions.filter((a) => a.type === "defuse");
    if (props.view.stage === "reinsert") return mine.actions.filter((a) => a.type === "reinsert");
    if (mine.request && request.value?.target !== mine.seat) return [];
    return mine.actions.filter((a) => (a.type === "give") === !!mine.request);
  });
  // 只认本人获准的位置。空堆的唯一位置也须明选，不按下标代选。
  const positions = computed(() =>
    actions.value.filter(
      (a): a is Reinsert =>
        props.view.stage === "reinsert" &&
        a.type === "reinsert" &&
        Number.isSafeInteger(a.position) &&
        a.position >= 1 &&
        a.position <= props.view.remaining + 1,
    ),
  );
  const insertion = computed(() => positions.value.find((a) => a.position === position.value));
  const giving = computed(() => actions.value.some((a) => a.type === "give"));
  const blocked = computed(() => !available.value || props.busy || !!pending.value);
  // 选席只来自本人当前授权。用动作、实体和席号重新匹配，绝不按列表顺序代选。
  const targets = computed(() =>
    actions.value.filter(
      (a): a is Target =>
        a.type === "swap-target" || a.type === "request-target" || a.type === "delegate-target",
    ),
  );
  const targeting = computed(() => targets.value.length > 0);
  const asking = computed(() => targets.value.some((a) => a.type === "request-target"));
  const delegating = computed(() => targets.value.some((a) => a.type === "delegate-target"));
  const target = computed(() => {
    const key = chosen.value;
    return (
      key &&
      targets.value.find((a) => a.type === key.type && a.id === key.id && a.target === key.target)
    );
  });
  const draw = computed(() =>
    targeting.value ? undefined : actions.value.find((a) => a.type === "draw"),
  );
  const selected = computed(() => {
    const key = picked.value;
    return key && me.value?.hand.find((c) => c.id === key.id && c.kind === key.kind);
  });
  const actionFor = (card: FuseCard) => actions.value.find((a) => matches(a, card));
  const playable = computed(() => {
    const card = selected.value;
    return card && !targeting.value ? actionFor(card) : undefined;
  });
  const clear = () => {
    picked.value = undefined;
    chosen.value = undefined;
    position.value = undefined;
  };

  watch(
    () => [props.view.gameId, props.view.baseVersion] as const,
    ([game, version], previous) => {
      if (previous?.[0] !== game) {
        highest.value = -1;
        pending.value = undefined;
        clear();
      }
      if (version !== null && Number.isSafeInteger(version) && version > highest.value) {
        highest.value = version;
        pending.value = undefined;
        clear();
      }
    },
    { immediate: true, flush: "sync" },
  );
  watch(
    [
      () => props.viewerSeat,
      () => props.view.self?.seat,
      () => props.view.self?.request?.from,
      () => props.view.self?.request?.target,
      () => props.view.phase,
      () => props.view.stage,
      () => props.view.actor,
      () => !!seat.value?.offline || !!props.seats?.[props.viewerSeat ?? -1]?.offline,
      expired,
    ],
    () => {
      clear();
      if (pending.value) pending.value = Symbol();
    },
    { flush: "sync" },
  );
  watch(
    [selected, playable, target, available, pending, targeting, insertion],
    () => {
      // 同窗同步或离开确认只暂时禁用操作。已提交或失去行动权才清选。
      if (!available.value || pending.value) return clear();
      if (targeting.value || !selected.value || picked.value?.intent !== playable.value?.type)
        picked.value = undefined;
      if (!target.value) chosen.value = undefined;
      if (!insertion.value) position.value = undefined;
    },
    { flush: "sync" },
  );

  function canChoose(card: FuseCard) {
    return (
      !blocked.value &&
      !targeting.value &&
      props.view.stage !== "reinsert" &&
      (props.view.stage !== "defuse" || actionFor(card)?.type === "defuse") &&
      (!me.value?.request || actionFor(card)?.type === "give")
    );
  }

  function choose(card: FuseCard) {
    if (!canChoose(card) || !me.value?.hand.includes(card)) return;
    if (picked.value?.id === card.id) return clear();
    picked.value = {
      id: card.id,
      kind: card.kind,
      intent: actionFor(card)?.type,
    };
  }

  function chooseTarget(option: Target) {
    if (blocked.value || !targets.value.includes(option)) return;
    chosen.value = { type: option.type, id: option.id, target: option.target };
  }

  function choosePosition(option: Reinsert) {
    if (!blocked.value && positions.value.includes(option)) position.value = option.position;
  }

  function send(action: FuseAction | undefined) {
    const { baseVersion, gameId } = props.view;
    if (blocked.value || !action || baseVersion === null || !actions.value.includes(action)) return;
    if (props.view.stage === "reinsert") {
      if (action !== insertion.value) return;
    } else if (targeting.value) {
      if (action !== target.value) return;
    } else if (action.type === "draw" ? !!selected.value : action !== playable.value) return;
    const id = Symbol();
    pending.value = id;
    submit({ gameId, expectedVersion: baseVersion, action }, () => {
      if (pending.value === id) pending.value = undefined;
    });
  }
  return {
    me,
    seat,
    stale,
    expired,
    blocked,
    pending,
    draw,
    selected,
    playable,
    request,
    giving,
    positions,
    insertion,
    choosePosition,
    targeting,
    asking,
    delegating,
    targets,
    target,
    chooseTarget,
    canChoose,
    choose,
    clear,
    send,
  };
}

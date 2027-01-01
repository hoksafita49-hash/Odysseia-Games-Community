import type { FenghuoAction, FenghuoOption, FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { computed, ref, watch } from "vue";
import { complete, includesAll, playerActions } from "./frame.js";
import { faceName, type PlayingCard, pip, suits, title } from "./guide.js";

export { complete };

export interface TableProps {
  view: FenghuoView;
  busy: boolean;
  seconds: number | null;
  viewerSeat?: number | null | undefined;
  names?: readonly string[] | undefined;
  recovered?: boolean | undefined;
  duration?: number | undefined;
}

export function seatName(view: FenghuoView, seat: number) {
  const hero = view.players.find((p) => p.seat === seat)?.hero;
  return hero ? title(hero) : `${seat + 1} 号位`;
}

export function othersAt(view: FenghuoView, anchor: number) {
  const offset = (n: number) => (n - anchor + view.seats) % view.seats;
  return view.players
    .filter((p) => p.seat !== anchor)
    .sort((a, b) => offset(a.seat) - offset(b.seat));
}

export function canPick(o: FenghuoOption, selected: number[], target: number) {
  if (!o.targets.includes(target) || selected.includes(target)) return false;
  if (o.pairs)
    return o.pairs.some(([a, b]) =>
      selected.length === 0
        ? a === target
        : selected.length === 1 && a === selected[0] && b === target,
    );
  return selected.length < o.maxTargets;
}

// 入站由房间层核对完整帧。组件换席过程中，旧 props 也不能短暂绘制到新受众。
export function matchesAudience({ view, viewerSeat }: TableProps) {
  const me = view.self;
  if (me && viewerSeat !== undefined && viewerSeat !== me.seat) return false;
  const seat = me?.seat ?? viewerSeat;
  const bound = view.players.find((p) => p.seat === seat);
  if (seat != null && !bound) return false;
  if (me && (!bound || bound.left || bound.dead || bound.role !== me.role || !!view.result))
    return false;
  return (
    !!view.result ||
    view.players.every(
      (p) =>
        p.dead ||
        p.seat === me?.seat ||
        (p.seat === view.lord ? p.role === "R01" : p.role === null),
    )
  );
}

export function useChoices(props: TableProps, act: (a: FenghuoAction, reject: () => void) => void) {
  const matched = computed(() => matchesAudience(props));
  const mine = computed(() => props.view.self);
  const anchor = computed(() => mine.value?.seat ?? props.viewerSeat ?? 0);
  const player = computed(() => props.view.players.find((p) => p.seat === anchor.value));
  const audience = computed(() =>
    JSON.stringify([props.view.gameId, props.viewerSeat, mine.value?.seat, props.view.seats]),
  );
  const spectator = computed(() => !mine.value && props.viewerSeat == null);
  const actions = computed(() => playerActions(props.view));
  const waitingCounter = computed(() => props.view.stage === "counter" && !actions.value.length);
  const prompt = computed(() =>
    waitingCounter.value ? "等待反制结算，无需操作" : props.view.prompt,
  );
  const modes = computed(() =>
    actions.value.filter((o) => o.type !== "pass" && o.type !== "end" && o.type !== "choose"),
  );
  const stop = computed(() => actions.value.find((o) => o.type === "end" || o.type === "pass"));
  const cards = ref<string[]>([]);
  const targets = ref<number[]>([]);
  const split = ref(0);
  const key = ref("");
  const pending = ref<symbol>();
  const note = ref("");
  const gestureKey = computed(() =>
    JSON.stringify([
      audience.value,
      props.view.stage,
      props.view.baseVersion,
      props.view.actor,
      props.view.turn,
      props.view.source,
      props.view.target,
      props.view.face,
    ]),
  );
  const option = computed(() => actions.value.find((o) => o.key === key.value));
  const expired = computed(() => props.seconds !== null && props.seconds <= 0);
  const unauthorized = computed(
    () =>
      !mine.value ||
      !matched.value ||
      !player.value ||
      player.value.dead ||
      player.value.left ||
      props.view.stage === "end" ||
      props.view.baseVersion === null ||
      props.view.deadline === null,
  );
  const blocked = computed(
    () =>
      unauthorized.value ||
      !!pending.value ||
      props.busy ||
      player.value?.offline ||
      expired.value ||
      props.seconds === null,
  );
  const selecting = computed(
    () =>
      !!option.value && option.value.maxTargets > 0 && cards.value.length >= option.value.minCards,
  );
  const ready = computed(
    () =>
      !blocked.value &&
      !!option.value &&
      complete(option.value, cards.value, targets.value, split.value),
  );
  const dirty = computed(
    () => !!option.value || cards.value.length > 0 || targets.value.length > 0,
  );
  const owned = computed(() => [...(mine.value?.hand ?? []), ...(player.value?.equipment ?? [])]);
  const visible = computed(() => [
    ...owned.value,
    ...props.view.table,
    ...(mine.value?.privateCards ?? []),
    ...props.view.players.flatMap((p) => [...p.equipment, ...p.judgments]),
  ]);
  const selectedCard = computed(() => visible.value.find((c) => c.id === cards.value.at(-1)));
  const extra = computed(() => {
    const o = option.value;
    if (o?.type === "order") {
      const order = [...cards.value, ...o.ids.filter((id) => !cards.value.includes(id))];
      return order.map((id) => ({
        id,
        card: mine.value?.privateCards.find((c) => c.id === id) ?? null,
      }));
    }
    const list = o?.ids ?? [];
    return list
      .filter((id) => !owned.value.some((c) => c.id === id))
      .map((id) => ({ id, card: visible.value.find((c) => c.id === id) ?? null }));
  });
  const quick = computed(() => {
    const active = option.value;
    if (active?.type === "choose" || active?.type === "order") return [];
    // 牌面相同也不得合并实体。选择某张后只列出可用它完成的其他意图。
    if (cards.value.length) return modes.value.filter((o) => o.key !== active?.key && fitsCards(o));
    if (props.view.stage === "play")
      return modes.value.filter((o) => o.type === "skill" || !!o.skill || !o.ids.length);
    return modes.value;
  });

  function fitsCards(o: FenghuoOption) {
    return cards.value.length <= o.maxCards && includesAll(o.ids, cards.value);
  }
  function specific(o: FenghuoOption) {
    // 五谷、移牌和麒麟弓在桌面亮牌中选取，不把亮牌当成自己的费用。
    if (!o.ids.length && o.face) {
      const c = props.view.table.find((c) => c.id === o.key);
      return c ? pip(c) : "";
    }
    if (o.ids.length === 1) {
      const c = visible.value.find((c) => c.id === o.ids[0]);
      return c ? `${faceName(c.artId)} ${pip(c)}` : "";
    }
    if (o.skill === "乱击") {
      const group = mine.value?.hand.filter((c) => o.ids.includes(c.id)) ?? [];
      const first = group[0];
      if (first && group.every((c) => c.suit === first.suit))
        return `${suits[first.suit]} · 可选 ${group.length} 张`;
    }
    return "";
  }
  function reset() {
    note.value = "";
    key.value = "";
    split.value = 0;
    cards.value = [];
    targets.value = [];
  }
  function begin(o: FenghuoOption) {
    const keep = cards.value.filter((id) => o.ids.includes(id));
    reset();
    key.value = o.key;
    if (o.type === "order") split.value = o.ids.length;
    else if (keep.length <= o.maxCards) cards.value = keep;
  }
  function cancel() {
    if (pending.value) return;
    const current = option.value;
    reset();
    // 观星只能重排，取消本次排序也要保留原来的五张牌和操作入口。
    if (current?.type === "order" && !unauthorized.value && !expired.value) begin(current);
  }
  function move(from: number, to: number) {
    if (blocked.value || option.value?.type !== "order" || from === to) return;
    const row = extra.value;
    if (!row[from] || !row[to] || row.some((entry) => !entry.card)) return;
    const order = row.map((entry) => entry.id);
    order.splice(from, 1);
    order.splice(to, 0, row[from].id);
    cards.value = order;
    note.value = "";
  }
  function choose(o: FenghuoOption) {
    if (blocked.value) return;
    const live = actions.value.find((a) => a.key === o.key && a.type === o.type);
    if (!live) return;
    if (key.value === live.key) return cancel();
    begin(live);
  }
  function pick(id: string) {
    if (blocked.value) return;
    note.value = "";
    if (cards.value.includes(id)) {
      targets.value = [];
      cards.value = cards.value.filter((c) => c !== id);
      const o = option.value;
      if (
        cards.value.length === 0 &&
        (o?.type === "play" || o?.type === "recast" || o?.type === "respond")
      )
        reset();
      return;
    }
    let live = option.value;
    if (!live?.ids.includes(id) || live.maxCards === 0) {
      if (live && lockPurpose(live)) {
        note.value = "这张牌不适用，切换操作请先取消";
        return;
      }
      const possible = modes.value.filter((o) => o.ids.includes(id) && o.maxCards > 0);
      const direct = possible.filter((o) => !o.skill && o.type !== "recast");
      if (possible.length > 1 && direct.length !== 1) {
        reset();
        cards.value = [id];
        return;
      }
      const first = direct[0] ?? possible[0];
      if (!first) {
        note.value = live?.skill ? "这张牌不能用于当前技能" : "当前不能使用这张牌";
        return;
      }
      reset();
      begin(first);
      live = first;
    }
    if (live.maxCards === 1) cards.value = [id];
    else if (cards.value.length < live.maxCards) cards.value = [...cards.value, id];
    else {
      note.value = "已达张数上限，请先撤选";
      return;
    }
    targets.value = [];
  }
  function canTarget(seat: number) {
    const o = option.value;
    if (!o || !selecting.value || blocked.value) return false;
    return (
      targets.value.includes(seat) || canPick(o, o.maxTargets === 1 ? [] : targets.value, seat)
    );
  }
  function target(seat: number) {
    if (blocked.value || !selecting.value) return;
    note.value = "";
    const o = option.value;
    if (!o) return;
    if (targets.value.includes(seat)) {
      // 取消有序对的第一个目标时，第二个不能留作新的首目标。
      targets.value = o.pairs
        ? targets.value.slice(0, targets.value.indexOf(seat))
        : targets.value.filter((n) => n !== seat);
    } else if (canTarget(seat))
      targets.value = o.maxTargets === 1 ? [seat] : [...targets.value, seat];
    else
      note.value = targets.value.length === o.maxTargets ? "请先撤选目标" : "当前不能指定这名角色";
  }
  function skill(name: string) {
    if (blocked.value) return [];
    const options = modes.value.filter((o) => o.skill === name);
    if (options.length === 1 && options[0]) choose(options[0]);
    return options;
  }
  function lockPurpose(o: FenghuoOption) {
    return o.type === "skill" || o.type === "order" || o.type === "recast";
  }
  function available(c: PlayingCard) {
    const o = option.value;
    if (o && lockPurpose(o)) return o.ids.includes(c.id) && o.maxCards > 0;
    return modes.value.some((o) => o.ids.includes(c.id) && o.maxCards > 0);
  }
  function send(finish = false) {
    const o = finish ? stop.value : option.value;
    const ids = finish ? [] : [...cards.value];
    const order = finish ? [] : [...targets.value];
    if (!o || blocked.value || !complete(o, ids, order, split.value)) return;
    const action: FenghuoAction = { type: o.type, key: o.key, cards: ids, targets: order };
    if (o.type === "order") action.split = split.value;
    const token = Symbol();
    pending.value = token;
    act(action, () => {
      if (pending.value !== token) return;
      pending.value = undefined;
      note.value = "未提交成功，请核对当前操作";
    });
  }

  function validSelection() {
    if (!key.value) return !cards.value.length || modes.value.some(fitsCards);
    const o = option.value;
    return (
      !!o &&
      fitsCards(o) &&
      targets.value.length <= o.maxTargets &&
      targets.value.every((seat, i) => canPick(o, targets.value.slice(0, i), seat))
    );
  }
  watch(
    [gestureKey, expired, unauthorized, actions],
    (next, previous) => {
      // 本地倒计时归零先清草稿。同一窗口再校钟时，已送出的动作仍需等明确回复。
      const changed = next[0] !== previous[0] || unauthorized.value || !actions.value.length;
      if (changed) pending.value = undefined;
      if (changed || expired.value || !validSelection()) reset();
      const first = modes.value[0];
      if (
        !dirty.value &&
        !pending.value &&
        !expired.value &&
        !unauthorized.value &&
        first &&
        modes.value.length === 1 &&
        first.type !== "play" &&
        !stop.value &&
        (first.maxCards > 0 || first.maxTargets > 0)
      )
        begin(first);
    },
    { immediate: true, flush: "sync" },
  );
  const instruction = computed(() => {
    const o = option.value;
    if (pending.value) return "已提交，等待确认";
    if (expired.value) return "时间已到，等待同步";
    if (props.busy || (player.value?.offline && mine.value)) return "正在同步牌桌";
    if (waitingCounter.value) return prompt.value;
    if (note.value) return note.value;
    if (cards.value.length && !o) return "这张牌有多种用途，请选择操作";
    if (o?.type === "order")
      return cards.value.length === o.ids.length
        ? `从左向右 · 置顶 ${split.value} 张，置底 ${o.ids.length - split.value} 张`
        : `拖动排序或依次点牌 · 已选 ${cards.value.length}/${o.ids.length}`;
    if (o && cards.value.length < o.minCards) {
      if (o.label === "拼点") return "拼点 · 选一张手牌比点数";
      const hint = o.skill === "乱击" ? specific(o) : "";
      return `${o.skill ?? o.label} · ${hint ? `${hint} · ` : ""}选牌 ${cards.value.length}/${o.minCards}`;
    }
    if (o && targets.value.length < o.minTargets) {
      if (o.pairs) {
        if (o.face === "C11")
          return targets.value.length ? "借刀 · 再选杀的目标" : "借刀 · 先选持武器者";
        if (o.skill === "离间")
          return targets.value.length ? "离间 · 再选接受决斗者" : "离间 · 先选发起决斗者";
        return targets.value.length ? "请选择第二个目标" : "请选择第一个目标";
      }
      if (o.skill === "强袭") return `${o.label} · 请选择目标`;
      if (o.maxTargets > o.minTargets) return `请选择 ${o.minTargets} 至 ${o.maxTargets} 名目标`;
      return `请选择目标 ${targets.value.length}/${o.minTargets}`;
    }
    if (o && targets.value.length) {
      const names = targets.value.map((s) => seatName(props.view, s)).join(" → ");
      if (o.skill === "强袭") return `${o.label} → ${names}`;
      return targets.value.length < o.maxTargets
        ? `${names} · 可再选 ${o.maxTargets - targets.value.length} 人`
        : names;
    }
    if (o?.label === "拼点" && selectedCard.value)
      return `拼点 · ${pip(selectedCard.value)} · 请确认`;
    if (o && o.maxCards > o.minCards)
      return `${o.skill ?? o.label} · 已选 ${cards.value.length}/${o.maxCards} 张`;
    if (o && !o.ids.length && specific(o)) return `${o.label} ${specific(o)} · 请确认`;
    if (o) return o.label;
    if (props.view.stage === "play" && modes.value.length)
      return modes.value.some((a) => a.skill) ? "请选择手牌或技能" : "请选择手牌";
    return props.view.prompt;
  });
  return {
    matched,
    mine,
    anchor,
    player,
    audience,
    spectator,
    actions,
    waitingCounter,
    prompt,
    modes,
    quick,
    stop,
    cards,
    targets,
    split,
    option,
    gestureKey,
    pending,
    blocked,
    selecting,
    ready,
    dirty,
    selectedCard,
    extra,
    instruction,
    specific,
    cancel,
    move,
    reset,
    choose,
    pick,
    target,
    skill,
    available,
    canTarget,
    send,
  };
}

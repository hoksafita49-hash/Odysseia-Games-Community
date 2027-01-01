import { defineComponent, h, onBeforeUnmount, type PropType, watch } from "vue";
import DoudizhuTable from "./DoudizhuTable.vue";
import MahjongTable from "./MahjongTable.vue";
import { createMahjongCueReader, type MahjongCue } from "./mahjong-action.js";
import { useTableClock } from "./table-clock.js";
import {
  frozenWinner,
  type TableAudience,
  type TableFrame,
  type TableIntent,
  tableKey,
  underReview,
} from "./table-frame.js";
import type {
  ChessAction,
  ChessView,
  DAction,
  DView,
  MAction,
  MahjongView,
} from "./table-views.js";
import XiangqiTable from "./XiangqiTable.vue";

export { type TableAudience, type TableFrame, type TableIntent, tableKey } from "./table-frame.js";

type Play<A> = { gameId: string; expectedVersion: number; action: A };

function scoped<T extends DView | ChessView | MahjongView>(
  view: T,
  blocked: boolean,
  scope?: string,
) {
  const copy = { ...view, busy: blocked || view.busy };
  delete copy.preferenceKey;
  if (scope) copy.preferenceKey = scope;
  return copy;
}

export default defineComponent({
  name: "GameTable",
  inheritAttrs: false,
  props: {
    blocked: Boolean,
    audience: { type: Object as PropType<TableAudience>, required: true },
    frame: { type: Object as PropType<TableFrame | null>, required: true },
  },
  emits: {
    submit: (_intent: TableIntent, _onRejected: () => void) => true,
    select: () => true,
  },
  setup(props, { emit }) {
    // 胡牌后必须重建为只读桌。这里只跨该次重建保留相邻公开批次的动效。
    const batches = createMahjongCueReader();
    let entryWin: MahjongCue | null = null;
    let previousScope: string | undefined;
    watch(
      [() => props.frame, () => props.audience] as const,
      ([f, a]) => {
        entryWin = null;
        if (!f || f.game !== "m2" || tableKey(a, f) === null) {
          batches.reset();
          previousScope = undefined;
          return;
        }
        if (a.preferenceKey !== previousScope) batches.reset();
        previousScope = a.preferenceKey;
        const cue = batches.read(f.view, a.epoch);
        if (a.seat !== null && frozenWinner(f) && cue?.seats.includes(a.seat)) entryWin = cue;
      },
      { immediate: true },
    );
    const clock = useTableClock(() =>
      tableKey(props.audience, props.frame) === null ? null : props.frame,
    );
    let live = true;
    onBeforeUnmount(() => {
      live = false;
    });
    return () => {
      const f = props.frame;
      const a = props.audience;
      const key = tableKey(a, f);
      if (!f || key === null) return null;
      const seconds = clock.seconds.value;
      const active = () =>
        live &&
        !underReview(f) &&
        !frozenWinner(f) &&
        key === tableKey(props.audience, props.frame);
      const onSelect = () => {
        if (active() && !props.blocked && !f.view.busy && clock.open()) emit("select");
      };
      const submit = (intent: TableIntent, reject: () => void) => {
        if (
          props.blocked ||
          a.seat === null ||
          props.frame !== f ||
          !active() ||
          intent.gameId !== a.gameId
        )
          return;
        if (f.view.busy || !clock.open()) return;
        if (intent.game === "x1" && intent.action.type === "reply") {
          const pending = f.game === "x1" ? f.view.pending : null;
          if (!pending || intent.action.requestId !== pending.id || !clock.open(pending.expires))
            return;
        }
        // 只有宿主收到明确拒绝才调用第二参。过期回执不能作用于新桌。
        emit("submit", intent, () => {
          if (active()) reject();
        });
      };
      const common = { key, onSelect };
      switch (f.game) {
        case "d1":
          return h(DoudizhuTable, {
            ...common,
            view: { ...scoped(f.view, props.blocked, a.preferenceKey), seconds },
            onSubmit: (play: Play<DAction>, reject: () => void) =>
              submit({ ...play, game: "d1" }, reject),
          });
        case "x1":
          return h(XiangqiTable, {
            ...common,
            view: {
              ...scoped(f.view, props.blocked, a.preferenceKey),
              seconds,
              ...(f.view.now !== undefined && clock.now.value !== undefined
                ? { now: clock.now.value }
                : {}),
            },
            allowed: f.allowed ?? [],
            onSubmit: (action: ChessAction, reject: () => void) =>
              submit({ game: "x1", gameId: f.view.gameId, action }, reject),
          });
        case "m1":
        case "m2":
          return h(MahjongTable, {
            ...common,
            entryWin,
            view: { ...scoped(f.view, props.blocked, a.preferenceKey), seconds },
            onSubmit: (play: Play<MAction>, reject: () => void) =>
              submit({ ...play, game: f.game }, reject),
          });
      }
    };
  },
});

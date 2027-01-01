<script lang="ts">
import { defineComponent, h, onMounted, onUnmounted, type PropType, ref, watch } from "vue";
import type { FreeRoom } from "./free-room.js";
import PokerCard from "./PokerCard.vue";
import PokerEffect from "./PokerEffect.vue";
import { motionKey, readFlag } from "./table-visual.js";

// LiveClub 先校验当前房间。跨页只留同一订阅的公开版号、行动席和余张，不保留原帧。
export function doudizhuFinishStep(room: FreeRoom) {
  if (
    room.game !== "d1" ||
    room.phase === "waiting" ||
    !room.members.some((m) => m.seat === room.self && m.online)
  )
    return null;
  const scope = JSON.stringify([room.epoch, room.roomId, room.gameId, room.self]);
  const revision = room.version;
  if (room.phase === "playing") {
    const { frame, stateVersion } = room;
    if (frame.game !== "d1" || frame.view.version !== stateVersion) return null;
    const { phase, actor, counts, played } = frame.view;
    const seat =
      phase === "play" &&
      actor !== null &&
      Array.isArray(played) &&
      (counts[actor] === 4 || (counts[actor] === 2 && !played.includes(52) && !played.includes(53)))
        ? actor
        : null;
    const remaining = seat === null ? null : counts[seat];
    return { scope, revision, phase: room.phase, version: stateVersion, seat, remaining };
  }
  const { doudizhuRocket: rocket, doudizhuBomb: bomb } = room;
  const hit = rocket ?? bomb;
  const kind = rocket && bomb ? null : rocket ? "rocket" : bomb ? "bomb" : null;
  return {
    scope,
    revision,
    phase: room.phase,
    version: hit?.version,
    seat: hit?.seat,
    kind,
  } as const;
}

type Step = NonNullable<ReturnType<typeof doudizhuFinishStep>>;

export default defineComponent({
  props: { step: { type: Object as PropType<Step>, required: true } },
  setup(props) {
    let last: Step | undefined;
    const visible = ref<"rocket" | "bomb">();
    let motion: MediaQueryList | undefined;
    function stop() {
      visible.value = undefined;
      motion?.removeEventListener?.("change", onMotion);
      motion = undefined;
    }
    function onMotion(event: MediaQueryListEvent) {
      if (event.matches) stop();
    }
    watch(
      () => props.step,
      (step) => {
        const before = last;
        // 终局首帧也封存。重读回执、旧帧往返及再来一局的准备更新都不重新点播。
        if (before && (before.phase === "finished" || step.revision <= before.revision)) return;
        last = step;
        if (
          !before ||
          step.phase !== "finished" ||
          !step.kind ||
          before.remaining !== (step.kind === "rocket" ? 2 : 4) ||
          step.scope !== before.scope ||
          step.revision !== before.revision + 1 ||
          !Number.isSafeInteger(before.version) ||
          before.version < 1 ||
          step.version !== before.version + 1 ||
          before.seat === null ||
          ![0, 1, 2].includes(before.seat) ||
          step.seat !== before.seat ||
          typeof document === "undefined" ||
          document.hidden ||
          typeof window === "undefined" ||
          typeof window.matchMedia !== "function" ||
          readFlag(motionKey)
        )
          return;
        const query = window.matchMedia("(prefers-reduced-motion: reduce)");
        if (query.matches) return;
        // 只在本次播放期间监听。开启减动直接结束，关闭时不恢复。
        motion = query;
        motion.addEventListener?.("change", onMotion);
        visible.value = step.kind;
      },
      { immediate: true },
    );
    if (typeof document !== "undefined") {
      onMounted(() => document.addEventListener("visibilitychange", stop));
      onUnmounted(() => {
        stop();
        document.removeEventListener("visibilitychange", stop);
      });
    }
    return () =>
      visible.value
        ? h("div", { class: `dv-final-${visible.value}`, "aria-hidden": true }, [
            h(PokerEffect, { kind: visible.value, onDone: stop }),
            visible.value === "rocket" &&
              h("div", { class: "dv-final-pair" }, [
                h(PokerCard, { card: 52 }),
                h(PokerCard, { card: 53 }),
              ]),
          ])
        : null;
  },
});
</script>

<style scoped>
:is(.dv-final-rocket, .dv-final-bomb) {
  --dv-script: "STKaiti", "KaiTi", "Kaiti SC", "Songti SC", var(--serif, serif);
  position: fixed;
  pointer-events: none;
  container: lake / size;
  bottom: max(2dvh, env(safe-area-inset-bottom));
  right: max(2vw, env(safe-area-inset-right));
  width: min(33vw, 24rem);
  height: min(66dvh, 17rem);
}
.dv-final-pair {
  position: absolute;
  display: flex;
  gap: 3px;
  left: 50%;
  top: 46%;
  translate: -50%;
  width: min(31cqw, 31cqh);
  aspect-ratio: 1.4;
  animation: dv-final-arrive 260ms ease-out both;
}
@keyframes dv-final-arrive {
  from { opacity: 0; transform: translateY(16%) scale(.75); }
}
@media (orientation: portrait) {
  :is(.dv-final-rocket, .dv-final-bomb) {
    inset-inline: 0;
    margin-inline: auto;
    width: min(90vw, 24rem);
    height: min(38dvh, 17rem);
  }
}
@media (prefers-reduced-motion: reduce) {
  :is(.dv-final-rocket, .dv-final-bomb) { display: none; }
}
</style>

<script lang="ts">
import { defineComponent, h, onBeforeUnmount, type PropType, shallowRef, watch } from "vue";
import MahjongArt from "./MahjongArt.vue";
import {
  createMahjongFinishReader,
  type MahjongCue,
  type MahjongFinishStep,
  mahjongScenes,
} from "./mahjong-action.js";

const duration = 420;
const multiDiscard = (win: MahjongCue) => mahjongScenes[win.index]?.id === "M32";

export default defineComponent({
  props: { step: { type: Object as PropType<MahjongFinishStep>, required: true } },
  setup(props) {
    const read = createMahjongFinishReader();
    const art = shallowRef<MahjongCue | null>(null);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    onBeforeUnmount(() => clearTimeout(expiry));
    watch(
      () => props.step,
      (step) => {
        const next = read(step);
        if (!next) return;
        art.value = next;
        // 席位与本次题字同时退场。重读终局、更新准备状态都不续时。
        if (multiDiscard(next))
          expiry = setTimeout(() => {
            art.value = null;
          }, duration);
      },
      { immediate: true },
    );
    return () => {
      const win = art.value;
      if (!win) return null;
      const title = h(MahjongArt, { theme: win.theme, label: win.name, duration });
      if (!multiDiscard(win))
        return h("div", { class: "mj-finish-effect", "aria-hidden": true }, [title]);
      return h("div", { class: "mj-finish-effect mj-finish-multi" }, [
        h("div", { class: "mj-finish-title" }, [title]),
        h("div", { class: "mj-finish-winners", role: "status", "aria-label": win.name }, [
          h("span", "胡牌"),
          ...win.seats.map((seat) => h("b", { key: seat }, `${seat + 1} 号位`)),
        ]),
      ]);
    };
  },
});
</script>

<style scoped>
.mj-finish-effect {
  pointer-events: none;
  position: fixed;
  inset-inline: 0;
  bottom: max(5dvh, env(safe-area-inset-bottom));
  margin-inline: auto;
  width: min(78vw, 40dvh, 24rem);
  aspect-ratio: 2;
}
.mj-finish-multi {
  min-width: min(78vw, 11.5rem);
  display: grid;
  grid-template-rows: 1fr auto;
  justify-items: center;
  container-type: inline-size;
}
.mj-finish-title {
  position: relative;
  width: 100%;
}
.mj-finish-title :deep(strong) {
  font-size: clamp(20px, 13cqw, 54px);
}
.mj-finish-winners {
  display: flex;
  align-items: center;
  gap: 0.5em;
  white-space: nowrap;
  padding: 0.25em 0.65em;
  border: 1px solid #d9b775;
  border-radius: 1em;
  color: #f8d58d;
  background: #093d39;
  font: 600 clamp(12px, 6cqw, 17px) / 1.35 system-ui, sans-serif;
}
.mj-finish-winners b {
  color: #fff5ce;
  font-variant-numeric: tabular-nums;
}
.mj-finish-winners b + b {
  border-left: 1px solid #d9b77580;
  padding-left: 0.5em;
}
@media (orientation: landscape) and (max-height: 540px) {
  .mj-finish-effect {
    left: auto;
    right: max(3vw, env(safe-area-inset-right));
    width: min(30vw, 54dvh);
  }
}
</style>

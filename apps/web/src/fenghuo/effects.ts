import type { FenghuoView } from "@odysseia/fenghuo-sanguo/protocol";
import { type ComputedRef, onBeforeUnmount, ref, watch } from "vue";
import { motionKey, readFlag, writeFlag } from "../table-visual.js";
import type { TableProps } from "./choices.js";

// 只比较相邻的可见帧。多目标以当前窗为准，恢复或切回不补播。
export function cue(now: FenghuoView, before: FenghuoView) {
  if (
    now.gameId !== before.gameId ||
    now.self?.seat !== before.self?.seat ||
    now.baseVersion === null ||
    before.baseVersion === null ||
    now.baseVersion !== before.baseVersion + 1
  )
    return;
  for (const p of now.players) {
    const prev = before.players.find((old) => old.seat === p.seat);
    if (!prev?.hero) continue;
    if (p.dead && !prev.dead) return "death";
    if (p.dying && !prev.dying) return "dying";
    if (p.hp > prev.hp) return "heal";
    if (p.hp < prev.hp) return "wound";
    if (p.equipment.some((c) => !prev.equipment.some((item) => item.id === c.id))) return "equip";
  }
  if (now.face === "C02" || now.face === "C12") return "fire";
  if (now.face === "C03" || now.face === "C21") return "thunder";
  if (now.face === "C15") return "arrows";
  if (now.face === "C01") return "slash";
  if (now.phase === "judge") return "judge";
  if (now.stage === "skill") return "skill";
  if (now.logs.at(-1) !== before.logs.at(-1) && now.logs.at(-1)?.includes("【闪】")) return "dodge";
  if (now.discardCount > before.discardCount) return "discard";
  if (now.table.length) return "play";
  return undefined;
}

export function useEffects(props: TableProps, audience: ComputedRef<string>) {
  const reduced = ref(readFlag(motionKey));
  const effect = ref("");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timeout);
    effect.value = "";
  }
  function toggle() {
    reduced.value = !reduced.value;
    writeFlag(motionKey, reduced.value);
    clear();
  }
  watch([() => props.view, audience], ([v, id], [old, last]) => {
    clear();
    if (
      id !== last ||
      props.recovered ||
      reduced.value ||
      typeof document === "undefined" ||
      document.hidden
    )
      return;
    effect.value = cue(v, old) ?? "";
    if (effect.value) timeout = setTimeout(clear, 540);
  });
  onBeforeUnmount(clear);
  return { effect, reduced, toggle };
}

import type { FenghuoOption } from "@odysseia/fenghuo-sanguo/protocol";
import {
  type ComputedRef,
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import type { TableProps } from "./choices.js";
import type { PlayingCard } from "./guide.js";

type Topic = { seat: number; skill?: string } | { card: string } | { artId: string };
type Sheet = "catalog" | "inspect" | "logs" | "actions" | "hand";
export function useStudy(props: TableProps, audience: ComputedRef<string>) {
  const panel = ref<Sheet>();
  const stage = useTemplateRef<HTMLElement>("stage");
  const compact = ref(false);
  const tab = ref<"logs" | "details">("details");
  const selected = ref<Topic>();
  const hovered = ref<Topic>();
  const skillFilter = ref("");
  let observer: ResizeObserver | undefined;
  onMounted(() => {
    if (stage.value && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(([entry]) => {
        if (entry) compact.value = entry.contentRect.width < 1050 || entry.contentRect.height < 630;
      });
      observer.observe(stage.value);
    }
  });
  onBeforeUnmount(() => observer?.disconnect());
  watch(audience, () => {
    panel.value = undefined;
    selected.value = undefined;
    hovered.value = undefined;
    tab.value = "details";
  });
  const topic = computed(() => (panel.value ? selected.value : (hovered.value ?? selected.value)));
  const details = computed(() => {
    const v = props.view;
    const t = topic.value;
    const player = v.players.find((p) => p.seat === (t && "seat" in t ? t.seat : v.lord));
    if (t && "card" in t) {
      // 只按引用查本帧。转移、出局和换席后不留上一帧的私牌副本。
      const card = [
        ...(v.self?.hand ?? []),
        ...(v.self?.privateCards ?? []),
        ...v.table,
        ...v.players.flatMap((p) => [...p.equipment, ...p.judgments]),
      ].find((c) => c.id === t.card);
      if (card) return { artId: card.artId, card };
    }
    if (t && "artId" in t && v.self?.candidates.includes(t.artId)) return { artId: t.artId };
    if (player?.hero)
      return {
        artId: player.hero,
        player,
        emphasis: t && "seat" in t ? (t.skill ?? "") : "",
        name: props.names?.[player.seat] ?? "",
      };
    return { artId: v.self?.role ?? "R01" };
  });
  function open(t: Topic, mode: "hover" | "pin" | "inspect") {
    if (mode === "hover") {
      hovered.value = t;
      return;
    }
    selected.value = t;
    hovered.value = undefined;
    tab.value = "details";
    if (mode === "inspect" || compact.value) panel.value = "inspect";
  }
  function seatTopic(seat: number, mode: "hover" | "pin" | "inspect", skill = "") {
    open({ seat, skill }, mode);
  }
  function cardTopic(card: PlayingCard, mode: "hover" | "pin" | "inspect") {
    open({ card: card.id }, mode);
  }
  function showOptions(name = "") {
    skillFilter.value = name;
    panel.value = "actions";
  }
  function filterOptions(options: FenghuoOption[], current: FenghuoOption[]) {
    return skillFilter.value ? options.filter((o) => o.skill === skillFilter.value) : current;
  }
  function close() {
    panel.value = undefined;
    hovered.value = undefined;
  }
  return {
    panel,
    tab,
    hovered,
    details,
    open,
    seatTopic,
    cardTopic,
    showOptions,
    filterOptions,
    close,
  };
}

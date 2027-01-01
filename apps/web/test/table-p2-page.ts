import { createApp, h, ref, shallowRef } from "vue";
import D from "../src/DoudizhuTable.vue";
import M from "../src/MahjongTable.vue";
import type { DAction, MAction, MahjongView } from "../src/table-views.js";
import "@odysseia/ui";
import "../src/entry.css";

const base = { gameId: "sample", version: 8, seconds: 10, busy: false };
const view = shallowRef({ ...base });
const tiles = shallowRef<MahjongView>();
const log = ref<string[]>([]);
const denied: (() => void)[] = [];
function scene(response: boolean) {
  tiles.value = {
    ...base,
    version: response ? 10 : 9,
    stage: response ? "response" : "declare",
    variant: "四川麻将",
    remaining: 55,
    actor: null,
    counts: [13, 13, 13, 14],
    river: [],
    offer: response ? { source: 3, face: 0, kind: "discard" } : null,
    mine: {
      hand: { concealed: [0, 1, 4, 8, 12, 20, 22, 24, 28, 36, 40, 49, 50] },
      locked: null,
      ...(response ? { responses: [{ kind: "pong", tiles: [0, 1] }] } : { suits: [0, 1, 2] }),
    },
  };
}
function tick() {
  const v = tiles.value;
  if (v) tiles.value = structuredClone({ ...v, seconds: 9 });
}
function settleBusy() {
  if (tiles.value) tiles.value = { ...tiles.value, busy: false, seconds: 9 };
  else view.value = { ...base, seconds: 9 };
}
function control(label: string, onClick: () => void) {
  return h("button", { type: "button", class: "game-button quiet", onClick }, label);
}
createApp({
  setup: () => () =>
    h("main", { style: "display:flex;min-height:100dvh;flex-direction:column" }, [
      h("nav", [
        control("结果未知", settleBusy),
        control("明确拒绝", () => {
          denied.at(-1)?.();
          settleBusy();
        }),
        control("旧拒绝", () => denied.at(-2)?.()),
        control("定缺", () => scene(false)),
        control("响应", () => scene(true)),
        control("刷新", tick),
        control("锁定缺万", () => {
          const v = tiles.value;
          if (v?.stage === "declare" && v.mine)
            tiles.value = { ...v, busy: false, mine: { ...v.mine, locked: 0 } };
        }),
      ]),
      tiles.value
        ? h(M, {
            view: tiles.value,
            onSubmit: ({ action }: { action: MAction }, reject: () => void) => {
              denied.push(reject);
              if (tiles.value) tiles.value = { ...tiles.value, busy: true };
              if (action.kind === "missing") log.value.push("定缺 " + action.suit);
              if (action.kind === "respond" && action.choice.kind === "pong")
                log.value.push("碰 " + action.choice.tiles.join(","));
            },
          })
        : h(D, {
            view: {
              ...view.value,
              phase: "play",
              self: { seat: 0, hand: [0, 4], choice: null },
              actor: 0,
              landlord: 0,
              counts: [2, 3, 4],
              bottom: [0, 1, 4],
              multipliers: [],
              table: null,
            },
            onSubmit: ({ action }: { action: DAction }, reject: () => void) => {
              if (action.type === "play") log.value.push("出牌 " + action.cards.join(","));
              denied.push(reject);
              view.value = { ...base, busy: true };
            },
          }),
      ...log.value.map((line) => h("output", line)),
    ]),
}).mount("#app");

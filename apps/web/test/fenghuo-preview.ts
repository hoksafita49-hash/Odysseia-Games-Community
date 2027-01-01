import type { FenghuoAction } from "@odysseia/fenghuo-sanguo/protocol";
import { createApp, h } from "vue";
import FenghuoTable from "../src/fenghuo/FenghuoTable.vue";
import { title } from "../src/fenghuo/guide.js";
import { mockOption, mockView } from "./fenghuo-fixture.js";

const query = new URLSearchParams(location.search);
const sample = mockView(query.get("seats") === "8" ? 8 : 5, query.has("stress"));
const scene = (["S01", "S02", "S03", "S04", "S05"] as const).find(
  (id) => id === query.get("scene"),
);
if (scene) sample.scene = scene;
const me = sample.self;
if (me && query.get("stage") === "choose") {
  sample.stage = "choose";
  sample.prompt = "请选择武将";
  me.candidates = ["H14", "H16", "H17", "H44", "H48"];
  me.actions = me.candidates.map((hero) => mockOption("choose", title(hero), { hero }));
  me.hand = [];
}
if (me && query.get("stage") === "respond") {
  sample.stage = "respond";
  sample.source = 1;
  sample.face = "C01";
  sample.prompt = "请打出闪";
  me.actions = [
    mockOption("respond", "闪", { ids: ["b"], minCards: 1, maxCards: 1 }),
    mockOption("pass", "放弃"),
  ];
}
if (query.has("watch")) {
  sample.self = null;
  for (const p of sample.players) {
    p.distance = null;
    if (p.seat !== sample.lord) p.role = null;
  }
}
const root = document.getElementById("app");
if (!root) throw new Error("缺少合成牌桌容器");
document.body.style.margin = "0";
root.style.cssText = "width:100vw;height:100dvh";
createApp({
  setup() {
    return () =>
      h(FenghuoTable, {
        view: sample,
        busy: false,
        seconds: 18,
        duration: 40,
        viewerSeat: sample.self?.seat ?? null,
        onAct: (action: FenghuoAction) => {
          root.dataset.action = JSON.stringify(action);
          root.dataset.count = String(Number(root.dataset.count ?? 0) + 1);
        },
      });
  },
}).mount(root);

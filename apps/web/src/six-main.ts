import { defineAsyncComponent } from "vue";
import { mountSixClub } from "./launch-main.js";
import { acceptsWebOrigin } from "./web-site.js";

// 只有六款网页装入派对桌。首发网页不打包其牌桌图片及交互。
if (acceptsWebOrigin(location.origin)) {
  mountSixClub(
    defineAsyncComponent(() => import("./party/PartyTable.vue")),
    defineAsyncComponent(() => import("./party/PartyOutcome.vue")),
  );
} else {
  document
    .getElementById("app")
    ?.replaceChildren("游戏入口与当前站点不符，请从 Discord 原面板重新进入。");
}

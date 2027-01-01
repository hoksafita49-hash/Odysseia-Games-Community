import { defineAsyncComponent } from "vue";
import cover from "./fenghuo/art/S01.webp?url";
import { mountSevenClub } from "./launch-main.js";

// 仅七款入口解析新图。大厅只引用战场封面，按需打开图鉴、牌桌和结算。
mountSevenClub(
  defineAsyncComponent(() => import("./party/PartyTable.vue")),
  defineAsyncComponent(() => import("./party/PartyOutcome.vue")),
  {
    table: defineAsyncComponent(() => import("./fenghuo/FenghuoTable.vue")),
    outcome: defineAsyncComponent(() => import("./fenghuo/FenghuoResult.vue")),
    catalog: defineAsyncComponent(() => import("./fenghuo/FenghuoCatalog.vue")),
    cover,
  },
);

import { createApp } from "vue";
import App from "./App.vue";
import {
  type FenghuoComponents,
  fenghuoCatalogKey,
  fenghuoCoverKey,
  fenghuoOutcomeKey,
  fenghuoTableKey,
  freeSessionKey,
  type Offer,
  type OutcomeComponent,
  type PartyComponent,
  partyOutcomeKey,
  partyTableKey,
} from "./free-room.js";
import { gateway } from "./gateway.js";
import { useRoom } from "./live.js";
import "./entry.css";

// 只由与服务端同一 freePlan 的隔离入口选择玩法，不消费网址或本机存储的玩法参数。
export function mountFreeClub(game: Offer["game"]) {
  if (!["x1", "d1", "m1", "m2"].includes(game)) throw Error("未装配该玩法");
  return mount(game);
}

// 共服入口只接受当前已认证连接的同步回执，不从页面或持久化偏好加载玩法。
export function mountFourClub() {
  return mount("four");
}

export function mountSixClub(table: PartyComponent, outcome: OutcomeComponent) {
  return mount("six", table, outcome);
}

export function mountSevenClub(
  table: PartyComponent,
  outcome: OutcomeComponent,
  fenghuo: FenghuoComponents,
) {
  return mount("seven", table, outcome, fenghuo);
}

function mount(
  game: Offer["game"] | "four" | "six" | "seven",
  table?: PartyComponent,
  outcome?: OutcomeComponent,
  fenghuo?: FenghuoComponents,
) {
  const app = createApp(App, { gateway });
  if (table) app.provide(partyTableKey, table);
  if (outcome) app.provide(partyOutcomeKey, outcome);
  if (fenghuo) {
    app.provide(fenghuoTableKey, fenghuo.table);
    app.provide(fenghuoOutcomeKey, fenghuo.outcome);
    app.provide(fenghuoCatalogKey, fenghuo.catalog);
    app.provide(fenghuoCoverKey, fenghuo.cover);
  }
  app.provide(freeSessionKey, (recheck, originalOnly) => useRoom(recheck, originalOnly, game));
  app.mount("#app");
  return app;
}

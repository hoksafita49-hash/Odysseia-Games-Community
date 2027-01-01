// 只替换传输。牌桌、提交、终局和切页仍使用六款入口的组件，房间与引擎留在 Node 端。
import { createApp, defineAsyncComponent, nextTick } from "vue";
import {
  type FreeRequest,
  type FreeRoom,
  freeSessionKey,
  partyOutcomeKey,
  partyTableKey,
} from "../src/free-room.js";
import LiveClub from "../src/LiveClub.vue";
import { useRoom } from "../src/live.js";
import "../src/entry.css";

const live = useRoom(() => {}, false, "six");
const requests: FreeRequest[] = [];
live.scope.value = "full";
const app = createApp(LiveClub, { user: { displayName: "测试席", avatarUrl: null } });
app.provide(
  partyTableKey,
  defineAsyncComponent(() => import("../src/party/PartyTable.vue")),
);
app.provide(
  partyOutcomeKey,
  defineAsyncComponent(() => import("../src/party/PartyOutcome.vue")),
);
app.provide(freeSessionKey, () => ({
  ...live,
  start: async () => {},
  sendFree(request) {
    if (request.type === "sync" || request.type === "watchExit") throw Error("本例只允许本席操作");
    requests.push(request);
  },
}));
app.mount("#app");

Object.assign(window, {
  async showFog(room: FreeRoom | null) {
    if (room) live.epoch.value = room.epoch;
    live.room.value = room;
    live.offline.value = !room;
    await nextTick();
  },
  takeFogActions: () => requests.splice(0),
});

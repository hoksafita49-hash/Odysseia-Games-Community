import { createApp } from "vue";
import FenghuoTable from "../src/fenghuo/FenghuoTable.vue";
import { fenghuoTableKey, freeSessionKey } from "../src/free-room.js";
import LiveClub from "../src/LiveClub.vue";
import { useRoom } from "../src/live.js";
import { mockView } from "./fenghuo-fixture.js";
import "../src/entry.css";

// 仅在测试入口装配本地投影和聊天权限，不启动连接或发送消息。
const size = new URLSearchParams(location.search).get("seats") === "8" ? 8 : 5;
const game = size === 8 ? "fh8" : "fh5";
const view = mockView(size);
if (view.baseVersion === null || view.deadline === null) throw Error("缺少测试回合");
const members = ([0, 1, 2, 3, 4, 5, 6, 7] as const).slice(0, size).map((seat) => ({
  seat,
  displayName: `玩家${seat + 1}`,
  online: true,
  ready: false,
  reconnectUntil: null,
}));
const live = useRoom(() => {}, false, "seven");
const scope = { roomId: "sample", gameId: view.gameId, phase: "playing" } as const;
live.scope.value = "full";
live.offline.value = false;
live.epoch.value = 1;
live.room.value = {
  ...scope,
  game,
  mode: "free",
  timing: "标准",
  epoch: 1,
  version: 3,
  stateVersion: view.baseVersion,
  readyEpoch: 1,
  host: 0,
  self: 0,
  members,
  frame: {
    game,
    epoch: 1,
    view,
    seats: members.map((m) => ({ name: m.displayName, offline: false })),
    clock: { now: view.deadline - 18000, deadline: view.deadline, version: view.baseVersion },
  },
};
live.social.enabled.value = true;
live.social.frame.value = {
  ...scope,
  messages: [],
  canText: true,
  canInteract: false,
  allowedPhrases: [],
  allowedEmojis: [],
  context: {
    game,
    phase: "playing",
    mode: "friends",
    free: true,
    role: "player",
    quick: false,
    identitySpeech: true,
  },
};
const app = createApp(LiveClub, { user: { displayName: "玩家1", avatarUrl: null } });
app.provide(freeSessionKey, () => ({
  ...live,
  start: async () => {},
  background: () => {},
  foreground: () => {},
}));
app.provide(fenghuoTableKey, FenghuoTable);
app.mount("#app");

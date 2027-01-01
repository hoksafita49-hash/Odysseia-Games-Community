// SPDX-License-Identifier: AGPL-3.0-only
// 仅在离线截图库的 Vite 测试入口挂载真实组件。大厅统计与人员均为合成样本。
import { createApp, h, provide } from "vue";
import "@odysseia/ui";
import "/src/entry.css";
import Lobby from "/src/lobby/Lobby.vue";
import PartyTable from "/src/party/PartyTable.vue";
import { useSound } from "/src/sound.ts";
import { tableSoundKey } from "/src/table-visual.ts";
import TableDemo from "/test/TableDemo.vue";

const game = new URL(location.href).searchParams.get("game");
function showLobby() {
  const games = ["d1", "x1", "m1", "m2", "fuse", "fog"].map((game, i) => ({
    game,
    counts: {
      online: [5, 3, 7, 4, 5, 4][i],
      waiting: [1, 1, 1, 0, 1, 0][i],
      playing: 1,
      joinable: [1, 1, 1, 0, 1, 0][i],
      watchable: [1, 0, 1, 1, 0, 0][i],
    },
    actions: ["rules", "browse", "watch", "quick", "friends", "create"],
  }));
  const lobby = {
    region: "shore",
    server: "云帆社",
    regions: [{ id: "shore", name: "海风厅" }],
    counts: { online: 28, waiting: 4, playing: 6, joinable: 4, watchable: 3 },
    games,
    rooms: [],
    settings: true,
  };
  createApp(Lobby, { user: { displayName: "青禾", avatarUrl: null }, lobby }).mount("#app");
}
if (game === "lobby") showLobby();
else if (game === "fog" || game === "fuse") {
  window.mountParty = (payload) => {
    createApp({
      setup() {
        provide(tableSoundKey, useSound());
        return () =>
          h("main", { style: { height: "100dvh", display: "flex" } }, [h(PartyTable, payload)]);
      },
    }).mount("#app");
  };
} else createApp(TableDemo).mount("#app");

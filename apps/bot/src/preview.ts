import {
  createPanelPlanner,
  createRouter,
  deferPrivate,
  failure,
  inviteCard,
  type Layout,
  readConfig,
} from "./index.js";

// 固定样本可复现，不把环境变量、真实邀请或交互载荷打印到终端。
const config = readConfig({
  NODE_ENV: "test",
  DISCORD_CLIENT_ID: "100000000000000001",
  BOT_GUILD_ID: "100000000000000002",
  BOT_CHANNEL_ID: "100000000000000003",
  BOT_PANEL_MESSAGE_ID: "100000000000000004",
  APP_ORIGIN: "https://game.example.com",
});
const route = createRouter(config);
const plan = createPanelPlanner(config);
// 终端仅展示样式和文案，不输出绑定目标或可用的邀请地址。
function panelSample(layout: Layout) {
  const update = plan(layout);
  if (update.kind !== "edit") throw Error("预览面板未绑定。");
  return { kind: update.kind, body: update.body };
}

const card = inviteCard(config, "offline_sample_locator_01");
const sample = {
  album: panelSample("album"),
  compact: panelSample("compact"),
  invitation: {
    embeds: card.embeds,
    components: card.components.map((row) => ({
      type: row.type,
      components: row.components.map((item) => {
        if (!("url" in item)) throw Error("邀请预览仅支持链接按钮。");
        return { type: item.type, style: item.style, label: item.label };
      }),
    })),
  },
  denied: failure(config, "ROOM_UNAVAILABLE"),
  pending: deferPrivate(),
  personal: route({
    type: 3,
    id: "100000000000000005",
    application_id: config.applicationId,
    guild_id: config.guildId,
    channel_id: config.channelId,
    member: { user: { id: "100000000000000006" } },
    message: { id: "100000000000000004" },
    data: { component_type: 2, custom_id: "album:1:coins" },
  }),
};
console.log(JSON.stringify(sample, null, 2));

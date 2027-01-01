import type { BotConfig } from "./config.js";
import { type Layout, panel } from "./messages.js";

// 一个实例只对应一条频道绑定。只输出计划，不做网络写入。
// 初始化后须先取得持久化的消息 ID，再用新配置恢复。未知发送结果不得补发。
export function createPanelPlanner(config: BotConfig) {
  const target = { guildId: config.guildId, channelId: config.channelId };
  let paused = false;
  return (
    layout: Layout = "album",
    operation: "refresh" | "initialize" | "missing" | "forbidden" = "refresh",
  ) => {
    if (operation === "missing" || operation === "forbidden") paused = true;
    if (paused) {
      return { kind: "stop", reason: "请核对原面板消息与频道权限，暂停更新。" } as const;
    }
    if (config.panelId) {
      return {
        kind: "edit",
        ...target,
        messageId: config.panelId,
        body: panel(config, layout),
      } as const;
    }
    if (operation !== "initialize") {
      return { kind: "stop", reason: "尚未绑定常驻消息，请先核对频道并初始化。" } as const;
    }
    const body = panel(config, layout);
    paused = true;
    return { kind: "create", ...target, body } as const;
  };
}

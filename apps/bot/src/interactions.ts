import type { ErrorCode } from "@odysseia/core";
import { type BotConfig, isId } from "./config.js";
import {
  actionFor,
  type Layout,
  panel,
  previewAction,
  privateReply,
  unavailableInvite,
} from "./messages.js";

type Context = {
  id: string;
  application_id: string;
  guild_id?: string;
  channel_id: string;
  member: { user: { id: string } };
};

// 由将来的可信传输适配器提取。这里不接收原始 HTTP 请求、令牌、角色或任意目标用户。
export type OfflineInteraction = Context &
  (
    | { type: 2; data: { name: string } }
    | { type: 3; message: { id: string }; data: Parameters<typeof actionFor>[1] }
  );

export function failure(config: BotConfig, code: ErrorCode) {
  switch (code) {
    case "ROOM_UNAVAILABLE":
      return unavailableInvite(config);
    case "UNAUTHORIZED":
    case "SESSION_EXPIRED":
      return privateReply("请先在大厅登录，再回到面板重试。", config);
    case "RATE_LIMITED":
      return privateReply("操作太快了，请稍后再试。");
    case "BANNED":
    case "ROLE_REQUIRED":
      return privateReply("当前无法使用此功能，请确认游戏资格。");
    default:
      return privateReply("暂时无法核验，请稍后再试。");
  }
}

const expired = () => privateReply("此面板已失效，请回到指定游戏频道，使用最新面板。");
const replayWindow = 15 * 60_000;
const capacity = 4096;

export function createReplayGuard() {
  // 只记交互 ID 和点击时间，不缓存资料、回复或授权。满载时拒绝新请求。
  const seen = new Map<string, number>();
  // 限流本身也是一次应答。单独限额，防止挤掉已受理记录或占用其恢复的容量。
  const limited = new Map<string, number>();
  const clicks = new Map<string, number>();
  function prune(entries: Map<string, number>, now: number) {
    for (const [key, until] of entries) {
      if (until > now) break;
      entries.delete(key);
    }
  }

  return {
    accept(id: string, now: number): "duplicate" | "ignore" | "limited" | "ok" {
      prune(seen, now);
      prune(limited, now);
      if (seen.has(id) || limited.has(id)) return "duplicate";
      if (seen.size >= capacity) {
        if (limited.size >= capacity) return "ignore";
        limited.set(id, now + replayWindow);
        return "limited";
      }
      seen.set(id, now + replayWindow);
      return "ok";
    },
    click(key: string, now: number) {
      prune(clicks, now);
      if (clicks.has(key)) return false;
      clicks.set(key, now + 1500);
      return true;
    },
  } as const;
}

export function createRouter(config: BotConfig, layout: Layout = "album") {
  const current = panel(config, layout);
  const guard = createReplayGuard();
  return (event: OfflineInteraction, now = Date.now()) => {
    const userId = event?.member?.user?.id;
    if (
      !isId(event?.id) ||
      !isId(userId) ||
      event.application_id !== config.applicationId ||
      !Number.isSafeInteger(now) ||
      now < 0
    ) {
      return { kind: "ignore" } as const;
    }
    const status = guard.accept(event.id, now);
    if (status === "limited") return failure(config, "RATE_LIMITED");
    if (status !== "ok") return { kind: status } as const;

    if (event.type === 2) {
      return event.data?.name === "游戏管理"
        ? privateReply("管理入口尚未开放。请勿在频道提交管理信息。")
        : privateReply("此指令不可用。");
    }
    if (event.guild_id !== config.guildId || event.channel_id !== config.channelId) {
      return privateReply("请在指定游戏频道使用面板。");
    }
    if (
      event.type !== 3 ||
      !config.panelId ||
      event.message?.id !== config.panelId ||
      !event.data
    ) {
      return expired();
    }
    const action = actionFor(current, event.data);
    if (!action) return expired();

    if (!guard.click(`${userId}:${action}`, now))
      return privateReply("刚刚已受理，请查看上一次回复，稍后可再试。");
    return previewAction(action, config);
  };
}

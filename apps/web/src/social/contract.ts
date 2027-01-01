import type {
  RoomEmojiId,
  RoomSocialContext,
  RoomSocialInput,
  RoomSocialMessage,
} from "@odysseia/core/room-social";

// 只传当前受众可见的记录，不传游戏事件、牌局状态或原始账号。
export type SocialRecord = { id: string; at: number; text: string };
// 只有服务端已投影的公开事件可以触发系统表情。缺省时隐藏该效果。
export type SocialEffect = { id: string; at: number; emoji: RoomEmojiId };

export type SocialFeed = {
  scope: string; // 脱敏的房间与受众标识，切房或换人时更换，普通切屏保持
  preferenceKey?: string; // 本机脱敏偏好命名空间，缺省只保留当前会话
  selfSenderKey?: string; // 本人房内匿名代号，与座位和连接代次无关。旧帧缺省时不猜测归属。
  self: number | null; // 本人席位，旁观为 null
  context: RoomSocialContext;
  messages: readonly RoomSocialMessage[]; // 同房按接收顺序，含历史
  records: readonly SocialRecord[];
  effects?: readonly SocialEffect[];
  canText: boolean; // 仅来自本阶段服务端 sync，断线或未同步时均置 false
  canInteract: boolean;
  allowedPhrases: readonly string[];
  allowedEmojis: readonly RoomEmojiId[];
};

export function ownMessage(feed: SocialFeed, line: RoomSocialMessage) {
  return feed.self !== null && line.senderKey === feed.selfSenderKey;
}

// 外层核对 scope、封装请求和处理重复回执。显示消息只取服务端推送和同步列表。
export type SocialSend = (
  input: RoomSocialInput,
  scope: string,
) => Promise<{ ok: boolean; code?: string }>;

export type SocialProps = {
  feed: SocialFeed;
  send: SocialSend;
  urgent?: boolean; // 需要优先操作时暂时收起
  turnWindow?: string | null | undefined; // 本人普通操作开始时让出覆盖牌桌的区域，随后仍可主动打开
};

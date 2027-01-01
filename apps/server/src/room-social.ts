import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  type RoomSocialContext as Policy,
  parseRoomSocial,
  type RoomSocialInput,
  type RoomSocialMessage,
  roomSocialOptions,
} from "@odysseia/core/room-social";

type Participant = {
  actorId: string;
  seat: number | null;
  online: boolean;
  alive: boolean;
  watching: boolean;
};

// 只在服务端收到事件时从当前连接和本房名单构造，不接受客户端提供的身份、角色或互动开关。
export type RoomSocialContext = Participant & {
  roomId: string;
  game: Policy["game"];
  gameId: string | null;
  phase: Policy["phase"];
  nick: string;
  avatar?: string | null;
  owner: boolean;
  participants: readonly Participant[];
  mode: "free" | "competitive";
  private: boolean;
  enabled: boolean;
  pendingReveal?: boolean;
  /** 仅取自权威身份局。免费、发牌完成、非救援且本人存活时才可为真。 */
  identitySpeech?: boolean;
};

type Room = {
  salt: Buffer;
  round?: { gameId: string; quick: boolean };
  history: { actionId: string; readers: string[]; message: RoomSocialMessage }[];
};
type Failure =
  "BAD_COMMAND" | "UNAUTHORIZED" | "STALE" | "FORBIDDEN" | "RATE_LIMITED" | "DUPLICATE";
type Receipt = { ok: false; code: Failure } | { ok: true; message: RoomSocialMessage };

const maxHistory = 100;
const textMs = 2000;
const interactionMs = 5000;
const repeatMs = 10000; // 重复消息限制独立于两次发言的最小间隔。

function member(ctx: RoomSocialContext) {
  if (
    !ctx.roomId?.trim() ||
    !ctx.actorId?.trim() ||
    !ctx.nick?.trim() ||
    ctx.watching !== false ||
    ctx.online !== true ||
    ctx.seat === null ||
    !Number.isSafeInteger(ctx.seat) ||
    ctx.seat < 0 ||
    !Array.isArray(ctx.participants) ||
    (ctx.phase === "waiting" ? ctx.gameId !== null : !ctx.gameId?.trim())
  )
    return null;
  const matches = ctx.participants.filter((p) => p.actorId === ctx.actorId || p.seat === ctx.seat);
  const me = matches[0];
  if (
    matches.length !== 1 ||
    !me ||
    me.actorId !== ctx.actorId ||
    me.seat !== ctx.seat ||
    me.online !== true ||
    me.watching !== false
  )
    return null;
  const playing = ctx.phase === "playing";
  const alive = ctx.alive === true && me.alive === true;
  // 救援只暂停发言。身份局阵亡者在整局裁决前连历史与实时消息也不接收。
  if (playing && (ctx.game === "fh5" || ctx.game === "fh8") && !alive) return null;
  return { seat: ctx.seat, muted: !alive || (playing && ctx.pendingReveal === true) };
}

function envelope(value: unknown): value is Record<string, unknown> & { actionId: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = ["roomId", "gameId", "phase", "actionId", "input"];
  return (
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.getOwnPropertyDescriptor(value, key)?.value !== undefined) &&
    "actionId" in value &&
    typeof value.actionId === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.actionId)
  );
}

function account(value: string, ctx: RoomSocialContext) {
  return (
    /\d{17,20}/u.test(value) ||
    ctx.participants.some(({ actorId }) => actorId && value.includes(actorId))
  );
}

function profile(ctx: RoomSocialContext, seat: number) {
  const nick = ctx.nick.trim();
  // 自定义头像 URL 路径直接含平台账号。只允许无账号的公共默认图，否则使用本机首字。
  const avatar = ctx.avatar;
  return {
    nick:
      account(nick, ctx) || /[<>@\p{Cc}\p{Bidi_Control}]/u.test(nick) ? `玩家${seat + 1}` : nick,
    avatar:
      avatar && /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/.test(avatar)
        ? avatar
        : null,
    owner: ctx.owner === true,
  };
}

function normalized(value: string) {
  return value
    .normalize("NFKC")
    .replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, "")
    .toLowerCase();
}

// 代号只在这张桌的存续期内稳定。换游戏、压席和重连不改变历史发言者。
function senderKeyFor(room: Room, actorId: string) {
  return createHmac("sha256", room.salt).update(actorId).digest("base64url");
}

function limited(
  room: Room,
  senderKey: string,
  actionId: string,
  input: RoomSocialInput,
  now: number,
): Failure | null {
  // 同一玩家的重试优先按原操作号去重，不因后续发言进入新冷却而改变回执。
  if (room.history.some((e) => e.actionId === actionId && e.message.senderKey === senderKey))
    return "DUPLICATE";
  const text = input.type === "text" ? normalized(input.text) : null;
  for (const { message } of room.history) {
    if (message.senderKey !== senderKey) continue;
    const { input: past, at } = message;
    const elapsed = now - at;
    if (elapsed < 0) return "STALE";
    if (text !== null && past.type === "text") {
      if (elapsed < textMs) return "RATE_LIMITED";
      if (elapsed < repeatMs && text === normalized(past.text)) return "DUPLICATE";
    } else if (text === null && past.type !== "text" && elapsed < interactionMs) {
      return "RATE_LIMITED";
    }
  }
  return null;
}

// 每个权威房间宿主创建一次。核验、限频与写入均同步完成，不推进游戏版本或触碰棋钟。
export function createRoomSocial() {
  const rooms = new Map<string, Room>();

  function access(ctx: RoomSocialContext) {
    const me = member(ctx);
    if (!me) return null;
    let room = rooms.get(ctx.roomId);
    if (!room) {
      room = { salt: randomBytes(32), history: [] };
      rooms.set(ctx.roomId, room);
    }
    const free = ctx.mode === "free";
    const hidden = ctx.private === true;
    let quick = hidden && free && ctx.enabled === true;
    // 开局由宿主传入已确认的值。同局重新取投影、断线恢复均不能把开关重新打开或关闭。
    if (ctx.phase === "playing" && ctx.gameId) {
      if (room.round?.gameId !== ctx.gameId) room.round = { gameId: ctx.gameId, quick };
      quick = room.round.quick && hidden && free;
    }
    const policy: Policy = {
      game: ctx.game,
      phase: ctx.phase,
      mode: hidden ? "friends" : "public",
      free,
      role: me.muted ? "eliminated" : "player",
      quick,
      identitySpeech: free && !me.muted && ctx.identitySpeech === true,
    };
    return { room, policy, seat: me.seat };
  }

  function send(ctx: RoomSocialContext, value: unknown, now: number): Receipt {
    const accessNow = access(ctx);
    if (!accessNow) return { ok: false, code: "UNAUTHORIZED" };
    if (!envelope(value) || !Number.isSafeInteger(now) || now < 0)
      return { ok: false, code: "BAD_COMMAND" };
    if (value.roomId !== ctx.roomId || value.gameId !== ctx.gameId || value.phase !== ctx.phase)
      return { ok: false, code: "STALE" };

    const { room, policy, seat } = accessNow;
    const input = parseRoomSocial(value.input, policy);
    if (!input || (input.type === "text" && account(input.text, ctx)))
      return { ok: false, code: "FORBIDDEN" };
    const senderKey = senderKeyFor(room, ctx.actorId);
    const code = limited(room, senderKey, value.actionId, input, now);
    if (code) return { ok: false, code };

    const message: RoomSocialMessage = {
      id: randomUUID(),
      senderKey,
      seat,
      ...profile(ctx, seat),
      at: now,
      input,
    };
    // 私人桌转公开、补位或换人后，新成员只能读到自己在桌期间的内容。
    const readers = ctx.participants
      .filter(
        (p) =>
          p.seat !== null &&
          !p.watching &&
          (ctx.phase !== "playing" || (ctx.game !== "fh5" && ctx.game !== "fh8") || p.alive),
      )
      .map((p) => p.actorId);
    room.history.push({ actionId: value.actionId, readers, message: structuredClone(message) });
    if (room.history.length > maxHistory) room.history.shift();
    return { ok: true, message };
  }

  function sync(ctx: RoomSocialContext) {
    const accessNow = access(ctx);
    if (!accessNow?.policy.free) return null;
    const { room, policy } = accessNow;
    const allowed = roomSocialOptions(policy);
    // 仅作历史快照。只有 send 首次受理的新消息可触发实时互动。
    return {
      selfSenderKey: senderKeyFor(room, ctx.actorId),
      context: policy,
      messages: structuredClone(
        room.history
          .filter((entry) => entry.readers.includes(ctx.actorId))
          .map((entry) => entry.message),
      ),
      canText: allowed.text,
      canInteract: allowed.phrases.length > 0 || allowed.emojis.length > 0,
      allowedPhrases: allowed.phrases.map((p) => p.id),
      allowedEmojis: [...allowed.emojis],
    };
  }

  // 仅用于本次 send 受理后的逐连接广播。收件席位从当前房间重取，不复用聊天发起时的缓存。
  function canReceive(recipient: RoomSocialContext, sender: RoomSocialContext) {
    return (
      sender.mode === "free" &&
      recipient.mode === "free" &&
      recipient.roomId === sender.roomId &&
      recipient.game === sender.game &&
      recipient.gameId === sender.gameId &&
      recipient.phase === sender.phase &&
      member(recipient) !== null
    );
  }

  return { send, sync, canReceive, clear: (roomId: string) => rooms.delete(roomId) };
}

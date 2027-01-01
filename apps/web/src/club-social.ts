import type {
  RoomEmojiId,
  RoomSocialContext,
  RoomSocialInput,
  RoomSocialMessage,
} from "@odysseia/core/room-social";
import type { Socket } from "socket.io-client";
import { computed, ref, shallowRef } from "vue";
import { clubChannel, count, label, record } from "./club-channel.js";
import { collectRecords, emptyRecords } from "./club-records.js";
import type { FreeRoom } from "./free-room.js";
import { avatar } from "./gateway.js";
import type { SocialFeed, SocialSend } from "./social/contract.js";
import { validSenderKey } from "./social/settings.js";

type Scope = Pick<FreeRoom, "roomId" | "gameId" | "phase">;
export type ClubHistory = Scope & {
  preferenceKey?: string;
  selfSenderKey?: string;
  context: RoomSocialContext;
  messages: RoomSocialMessage[];
  canText: boolean;
  canInteract: boolean;
  allowedPhrases: string[];
  allowedEmojis: RoomEmojiId[];
};
const retained = 100;

function matches(a: Scope, b: Scope) {
  return a.roomId === b.roomId && a.gameId === b.gameId && a.phase === b.phase;
}
function scope(raw: unknown): raw is Scope & Record<string, unknown> {
  return (
    record(raw) &&
    label(raw.roomId) &&
    (raw.phase === "waiting"
      ? raw.gameId === null
      : (raw.phase === "playing" || raw.phase === "finished") && label(raw.gameId))
  );
}
function socialInput(raw: unknown): raw is RoomSocialInput {
  return (
    record(raw) &&
    Object.keys(raw).length === 2 &&
    (raw.type === "text"
      ? label(raw.text)
      : (raw.type === "phrase" || raw.type === "emoji") && label(raw.id))
  );
}
function message(raw: unknown): RoomSocialMessage | null {
  if (
    !record(raw) ||
    !label(raw.id) ||
    !label(raw.senderKey) ||
    !count(raw.seat) ||
    !label(raw.nick) ||
    !(raw.avatar === null || label(raw.avatar)) ||
    typeof raw.owner !== "boolean" ||
    !count(raw.at) ||
    !socialInput(raw.input)
  )
    return null;
  return {
    id: raw.id,
    senderKey: raw.senderKey,
    seat: raw.seat,
    nick: raw.nick,
    avatar: avatar(raw.avatar),
    owner: raw.owner,
    at: raw.at,
    input: raw.input,
  };
}
function history(raw: unknown): ClubHistory | null {
  if (
    !scope(raw) ||
    !Array.isArray(raw.messages) ||
    typeof raw.canText !== "boolean" ||
    typeof raw.canInteract !== "boolean" ||
    !Array.isArray(raw.allowedPhrases) ||
    !raw.allowedPhrases.every(label) ||
    !Array.isArray(raw.allowedEmojis) ||
    !raw.allowedEmojis.every(label)
  )
    return null;
  const context = raw.context;
  if (
    !record(context) ||
    context.free !== true ||
    context.phase !== raw.phase ||
    !(context.role === "player" || context.role === "eliminated") ||
    !(context.mode === "friends" || context.mode === "public" || context.mode === "mixed") ||
    typeof context.quick !== "boolean" ||
    !label(context.game) ||
    (context.identitySpeech !== undefined && typeof context.identitySpeech !== "boolean")
  )
    return null;
  const messages: RoomSocialMessage[] = [];
  for (const line of raw.messages.slice(-retained)) {
    const item = message(line);
    if (!item) return null;
    if (!messages.some((m) => m.id === item.id)) messages.push(item);
  }
  return {
    roomId: raw.roomId,
    gameId: raw.gameId,
    phase: raw.phase,
    ...(typeof raw.preferenceKey === "string" && /^[0-9a-f]{64}$/.test(raw.preferenceKey)
      ? { preferenceKey: raw.preferenceKey }
      : {}),
    ...(validSenderKey(raw.selfSenderKey) ? { selfSenderKey: raw.selfSenderKey } : {}),
    messages,
    canText: raw.canText,
    canInteract: raw.canInteract,
    context: {
      game: context.game as RoomSocialContext["game"],
      phase: raw.phase,
      mode: context.mode,
      free: true,
      role: context.role,
      quick: context.quick,
      identitySpeech: context.identitySpeech === true,
    },
    allowedPhrases: raw.allowedPhrases,
    allowedEmojis: raw.allowedEmojis as RoomEmojiId[],
  };
}

export function clubSocial(current: () => FreeRoom | null) {
  const channel = clubChannel();
  const enabled = ref(false);
  const busy = ref(false);
  const frame = shallowRef<ClubHistory | null>(null);
  const audience = ref("");
  const records = shallowRef(emptyRecords);
  let reader: Pick<ClubHistory, "selfSenderKey" | "preferenceKey"> | undefined;
  function authorized(room: FreeRoom, row: ClubHistory) {
    return (
      enabled.value &&
      matches(row, room) &&
      row.context.game === room.game &&
      room.members.some((m) => m.seat === room.self && m.online)
    );
  }
  function clearRecords() {
    reader = undefined;
    records.value = emptyRecords;
  }
  function updateRecords(room: FreeRoom) {
    const row = frame.value;
    if (!row || !authorized(room, row)) return;
    try {
      records.value = collectRecords(records.value, room);
    } catch {
      // 记录仅供阅读。缺少公开字段不能打断牌桌同步、改变操作锁或引发重连。
      records.value = emptyRecords;
    }
  }
  const feed = computed<SocialFeed | null>(() => {
    const room = current();
    const row = frame.value;
    if (!room || !row || !authorized(room, row)) return null;
    return {
      scope: audience.value,
      ...(row.preferenceKey ? { preferenceKey: row.preferenceKey } : {}),
      ...(row.selfSenderKey ? { selfSenderKey: row.selfSenderKey } : {}),
      self: room.self,
      context: row.context,
      messages: row.messages,
      records: records.value.rows,
      canText: row.canText,
      canInteract: row.canInteract,
      allowedPhrases: row.allowedPhrases,
      allowedEmojis: row.allowedEmojis,
    };
  });
  let early: ClubHistory | null = null;
  let request = 0;

  function reset() {
    request++;
    frame.value = null;
    busy.value = false;
  }
  function close() {
    reset();
    early = null;
    audience.value = "";
    clearRecords();
    channel.close();
    enabled.value = false;
  }
  function transition(previous: FreeRoom | null, next: FreeRoom | null) {
    if (!enabled.value) return;
    const changed =
      !next ||
      !previous ||
      !matches(previous, next) ||
      previous.epoch !== next.epoch ||
      previous.self !== next.self;
    if (changed) reset();
    if (
      !next ||
      !previous ||
      previous.roomId !== next.roomId ||
      previous.game !== next.game ||
      previous.epoch !== next.epoch ||
      previous.self !== next.self
    ) {
      audience.value = next ? crypto.randomUUID() : "";
      clearRecords();
    } else if (previous.gameId !== next.gameId) clearRecords();
    if (enabled.value && next && early && matches(early, next)) {
      acceptHistory(next, early);
      return;
    }
    if (changed && previous) early = null;
    if (next) updateRecords(next);
  }
  function acceptHistory(room: FreeRoom, next: ClubHistory) {
    if (
      reader &&
      (reader.selfSenderKey !== next.selfSenderKey || reader.preferenceKey !== next.preferenceKey)
    ) {
      // 早到历史和同址换人遵守同一个清理边界。
      reset();
      clearRecords();
      audience.value = crypto.randomUUID();
    }
    reader = {
      ...(next.selfSenderKey ? { selfSenderKey: next.selfSenderKey } : {}),
      ...(next.preferenceKey ? { preferenceKey: next.preferenceKey } : {}),
    };
    frame.value = next;
    early = null;
    updateRecords(room);
  }
  function bind(client: Socket, allowed: boolean) {
    if (!allowed) return close();
    if (channel.open(client)) {
      enabled.value = true;
      transition(null, current());
    }
  }
  // 首次同步、换桌、再开时，历史可早于房间整帧。仅在三项都匹配后显示。
  function receiveHistory(raw: unknown) {
    const next = history(raw);
    if (!next) {
      early = null;
      reset();
      clearRecords();
      // 同房撤权后再次许可也要换受众，撤权前的草稿不能进入新窗口。
      audience.value = enabled.value && current() ? crypto.randomUUID() : "";
      return;
    }
    const room = current();
    if (enabled.value && room && matches(next, room)) {
      acceptHistory(room, next);
    } else early = next;
  }
  function receiveTalk(raw: unknown) {
    if (!scope(raw)) return;
    const item = message(raw.message);
    if (!item) return;
    const room = current();
    const target = enabled.value && room && matches(raw, room) ? frame.value : early;
    if (!target || !matches(raw, target) || target.messages.some((m) => m.id === item.id)) return;
    const next = { ...target, messages: [...target.messages, item].slice(-retained) };
    if (target === frame.value) frame.value = next;
    else early = next;
  }
  const send: SocialSend = async (input, origin) => {
    const room = current();
    const currentFrame = frame.value;
    if (
      !feed.value ||
      origin !== audience.value ||
      busy.value ||
      !room ||
      !currentFrame ||
      !socialInput(input)
    )
      return { ok: false, code: "STALE" };
    const allowed =
      input.type === "text"
        ? currentFrame.canText
        : currentFrame.canInteract &&
          (input.type === "phrase"
            ? currentFrame.allowedPhrases.includes(input.id)
            : currentFrame.allowedEmojis.includes(input.id));
    if (!allowed) return { ok: false, code: "FORBIDDEN" };
    const id = ++request;
    busy.value = true;
    const reply = await channel.ask("room:social", {
      roomId: room.roomId,
      gameId: room.gameId,
      phase: room.phase,
      actionId: crypto.randomUUID(),
      input,
    });
    if (id !== request) return { ok: false, code: "STALE" };
    busy.value = false;
    // 仅使用服务端投影。回执与推送先后均可，按消息编号去重，不展示本地草稿。
    if (record(reply) && reply.ok === true) {
      if (reply.message)
        receiveTalk({
          roomId: room.roomId,
          gameId: room.gameId,
          phase: room.phase,
          message: reply.message,
        });
      return { ok: true };
    }
    return { ok: false, code: record(reply) && label(reply.code) ? reply.code : "UNAVAILABLE" };
  };
  return { enabled, busy, frame, feed, bind, close, transition, receiveHistory, receiveTalk, send };
}

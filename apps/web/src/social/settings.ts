import type { RoomSocialMessage } from "@odysseia/core/room-social";

// 一键关闭只覆盖显示和发送，不改动各项选择，恢复时也不擅自打开声音。
const defaults = {
  display: true,
  chat: true,
  bubbles: true,
  phrases: true,
  playerEmoji: true,
  systemEmoji: true,
  chatSound: false,
  emojiSound: false,
  reduceMotion: false,
  quiet: false,
};

export type SocialFlag = keyof typeof defaults;
export type SocialSettings = typeof defaults & { blocked: string[] };
const flags = Object.keys(defaults) as SocialFlag[];
const validKey = (key: string | undefined): key is string => !!key && /^[0-9a-f]{64}$/.test(key);
export function validSenderKey(key: unknown): key is string {
  return typeof key === "string" && /^[\w-]{43}$/.test(key);
}

// 本机只记最近修改过的房间，不保存房号、对局号、昵称和消息正文。
const maxRooms = 32;
const maxBlocked = 100;
function roomKeys(self: string | undefined, keys: readonly unknown[]) {
  return [...new Set(keys.filter(validSenderKey))].filter((key) => key !== self).slice(-maxBlocked);
}
function readBlocks(key: string) {
  const rooms = new Map<string, string[]>();
  const raw = window.localStorage.getItem(key);
  if (!raw) return rooms;
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return rooms;
    for (const row of rows.slice(-maxRooms)) {
      if (!Array.isArray(row) || !validSenderKey(row[0]) || !Array.isArray(row[1])) continue;
      const blocked = roomKeys(row[0], row[1]);
      if (blocked.length) rooms.set(row[0], blocked);
    }
  } catch {
    // 存储内容损坏时恢复空表，下次保存可重建。
  }
  return rooms;
}
function roomsKey(preferenceKey: string) {
  return `odysseia.social.block.v2.${preferenceKey}`;
}
function blockKey(preferenceKey: string, scope: string) {
  return `odysseia.social.block.v1.${JSON.stringify([preferenceKey, scope])}`;
}
function preferenceKeyFor(key: string) {
  return `odysseia.social.v2.${key}`;
}
function userFlags(data: unknown) {
  const result = { ...defaults };
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const source = data as Record<string, unknown>;
    for (const k of flags) if (typeof source[k] === "boolean") result[k] = source[k];
  }
  return result;
}

export function loadSettings(
  preferenceKey: string | undefined,
  scope: string,
  selfSenderKey?: string,
): SocialSettings {
  const settings: SocialSettings = { ...defaults, blocked: [] };
  if (!validKey(preferenceKey)) return settings;
  try {
    const fresh = window.localStorage.getItem(preferenceKeyFor(preferenceKey));
    if (fresh) Object.assign(settings, userFlags(JSON.parse(fresh)));
    else {
      const old = window.localStorage.getItem(`odysseia.social.v1.${preferenceKey}`);
      const prior = old && JSON.parse(old);
      if (typeof prior?.chat === "boolean") settings.chat = prior.chat;
      if (prior?.interactions === false) {
        settings.phrases = false;
        settings.playerEmoji = false;
        settings.systemEmoji = false;
      }
    }
  } catch {
    // 只读或损坏的浏览器存储不影响本次使用。
  }
  try {
    if (validSenderKey(selfSenderKey)) {
      settings.blocked = readBlocks(roomsKey(preferenceKey)).get(selfSenderKey) ?? [];
      return settings;
    }
    // 无房内本人代号的旧帧只能沿用当前标签的临时范围。
    const previous = window.sessionStorage.getItem(blockKey(preferenceKey, scope));
    const list = previous && JSON.parse(previous);
    if (Array.isArray(list)) settings.blocked = roomKeys(undefined, list);
  } catch {
    // 读取房内屏蔽和设备偏好互不依赖。
  }
  return settings;
}

export function saveSettings(
  preferenceKey: string | undefined,
  scope: string,
  settings: SocialSettings,
  selfSenderKey?: string,
) {
  if (!validKey(preferenceKey)) return false;
  let saved = true;
  try {
    // 仅保存布尔开关。昵称、消息、发言时间、牌局信息都不进入跨房间存储。
    window.localStorage.setItem(
      preferenceKeyFor(preferenceKey),
      JSON.stringify(userFlags(settings)),
    );
  } catch {
    saved = false;
  }
  try {
    if (validSenderKey(selfSenderKey)) {
      const key = roomsKey(preferenceKey);
      const rooms = readBlocks(key);
      const blocked = roomKeys(selfSenderKey, settings.blocked);
      rooms.delete(selfSenderKey);
      if (blocked.length) rooms.set(selfSenderKey, blocked);
      if (rooms.size) window.localStorage.setItem(key, JSON.stringify([...rooms].slice(-maxRooms)));
      else window.localStorage.removeItem(key);
      return saved;
    }
    const key = blockKey(preferenceKey, scope);
    const blocked = roomKeys(undefined, settings.blocked);
    if (blocked.length) window.sessionStorage.setItem(key, JSON.stringify(blocked));
    else window.sessionStorage.removeItem(key);
  } catch {
    saved = false;
  }
  return saved;
}

export function visibleMessages(messages: readonly RoomSocialMessage[], options: SocialSettings) {
  if (options.quiet || !options.display) return [];
  const seen = new Set<string>();
  const blocked = new Set(options.blocked);
  return messages.filter(({ id, senderKey, input }) => {
    if (seen.has(id) || blocked.has(senderKey)) return false;
    seen.add(id);
    if (input.type === "text") return options.chat;
    if (input.type === "phrase") return options.phrases;
    return input.type === "emoji" && options.playerEmoji;
  });
}

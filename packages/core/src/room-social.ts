const games = ["x1", "d1", "m1", "m2", "fuse", "fog", "fh5", "fh8"] as const;
const phases = ["waiting", "playing", "finished"] as const;
export type RoomSocialGame = (typeof games)[number];

// 服务端从当前房间、席位和本局冻结的开关构造，不能从发送内容取值。
export interface RoomSocialContext {
  game: RoomSocialGame;
  phase: (typeof phases)[number];
  mode: "friends" | "public" | "mixed";
  free: boolean;
  role: "player" | "eliminated" | "spectator";
  quick: boolean;
  // 身份局由服务端确认初始发牌已完成、本人存活且全桌未处于濒死救援，不看行棋或出牌权。
  identitySpeech?: boolean;
}

export const roomEmojiNames = Object.freeze({
  E01: "开心",
  E02: "大笑",
  E03: "大哭",
  E04: "震惊",
  E05: "无语",
  E06: "生气",
  E07: "偷笑",
  E08: "鼓掌",
  E09: "自闭",
  E10: "疑惑",
  E11: "打瞌睡",
  E12: "求饶",
  E13: "叉腰",
  E14: "害羞",
  E15: "比耶",
  E16: "拜拜",
});
export type RoomEmojiId = keyof typeof roomEmojiNames;
export const roomEmojiIds = Object.freeze(Object.keys(roomEmojiNames) as RoomEmojiId[]);

export type RoomSocialInput =
  | { type: "text"; text: string }
  | { type: "phrase"; id: string }
  | { type: "emoji"; id: RoomEmojiId };

export interface RoomSocialMessage {
  id: string;
  senderKey: string;
  seat: number;
  nick: string;
  avatar: string | null;
  owner: boolean;
  at: number;
  input: RoomSocialInput;
}

export interface RoomPhrase {
  readonly id: string;
  readonly text: string;
  readonly games: readonly RoomSocialGame[];
  readonly phases: readonly RoomSocialContext["phase"][];
}

function group(
  games: RoomPhrase["games"],
  phases: RoomPhrase["phases"],
  entries: readonly [string, string][],
): RoomPhrase[] {
  Object.freeze(games);
  Object.freeze(phases);
  return entries.map(([id, text]) => Object.freeze({ id, text, games, phases }));
}

// 编号独立于列表顺序。同文的通用娱乐与游戏专用语保留各自的适用范围。
export const roomPhrases: readonly RoomPhrase[] = Object.freeze([
  ...group(
    games,
    ["waiting"],
    [
      ["P01", "大家好呀！"],
      ["P02", "请多指教！"],
      ["P03", "好久不见！"],
      ["P04", "很高兴认识你！"],
      ["P05", "今天也要开心！"],
    ],
  ),
  ...group(
    games,
    ["waiting"],
    [
      ["P06", "人呢人呢？"],
      ["P07", "准备好了吗？"],
      ["P08", "就等你啦！"],
      ["P09", "稍等一下～"],
      ["P10", "马上回来！"],
    ],
  ),
  ...group(games, phases, [
    ["P11", "哈哈哈哈哈！"],
    ["P12", "啊？"],
    ["P13", "不会吧！"],
    ["P14", "太离谱了！"],
    ["P15", "这合理吗？"],
    ["P16", "有点意思！"],
    ["P17", "我服了！"],
    ["P18", "真有你的！"],
    ["P19", "让我缓缓……"],
    ["P20", "绷不住了。"],
  ]),
  ...group(
    games,
    ["finished"],
    [
      ["P21", "打得不错！"],
      ["P22", "心服口服！"],
      ["P23", "感谢各位手下留情！"],
      ["P24", "下次一定赢！"],
      ["P25", "再来一局！"],
      ["P26", "今天状态不错！"],
      ["P27", "下一把一定翻盘！"],
      ["P28", "先撤了，拜拜～"],
      ["P29", "下次再一起玩！"],
    ],
  ),
  ...group(
    ["x1"],
    ["finished"],
    [
      ["P30", "好棋！"],
      ["P31", "高手啊！"],
      ["P32", "这步没想到。"],
      ["P33", "棋逢对手！"],
      ["P34", "甘拜下风！"],
      ["P35", "再战三百回合！"],
    ],
  ),
  ...group(
    ["d1"],
    ["finished"],
    [
      ["P36", "这把地主不好当啊！"],
      ["P37", "今天手气真不错！"],
      ["P38", "一手好牌打稀烂。"],
      ["P39", "差一点就赢了！"],
      ["P40", "这牌打得漂亮！"],
      ["P41", "输得心服口服！"],
    ],
  ),
  ...group(
    ["m1"],
    ["finished"],
    [
      ["P42", "今天牌运不太行啊！"],
      ["P43", "好家伙！"],
      ["P44", "这也能胡？"],
      ["P45", "看来今天不宜打牌。"],
      ["P46", "就差那么一点！"],
      ["P47", "下一把该我了！"],
    ],
  ),
  ...group(
    ["m2"],
    ["finished"],
    [
      ["P48", "血战到底！"],
      ["P49", "今天手气有点背。"],
      ["P50", "怎么又是我？"],
      ["P51", "这把打得痛快！"],
      ["P52", "一切尽在掌握！"],
      ["P53", "下把一定翻盘！"],
    ],
  ),
  ...group(
    ["fuse"],
    ["finished"],
    [
      ["P54", "怎么又是我炸了！"],
      ["P55", "活着真好！"],
      ["P56", "命不该绝！"],
      ["P57", "猫猫震惊！"],
      ["P58", "差点就没了！"],
      ["P59", "今天运气不错！"],
    ],
  ),
  ...group(
    ["fog"],
    ["finished"],
    [
      ["P60", "差点就信了！"],
      ["P61", "好演技！"],
      ["P62", "真有你的！"],
      ["P63", "被你骗到了！"],
      ["P64", "我就知道！"],
      ["P65", "这把算你厉害！"],
    ],
  ),
]);

interface RoomSocialOptions {
  text: boolean;
  phrases: readonly RoomPhrase[];
  emojis: readonly RoomEmojiId[];
}

export function roomSocialOptions(context: RoomSocialContext): RoomSocialOptions {
  const { game, phase, mode, role, free, quick, identitySpeech } = context;
  const playing = phase === "playing";
  const identity = game === "fh5" || game === "fh8";
  const seated = role === "player" || (identity && !playing && role === "eliminated");
  if (
    !seated ||
    free !== true ||
    !games.includes(game) ||
    !phases.includes(phase) ||
    (mode !== "friends" && mode !== "public" && mode !== "mixed") ||
    (playing && identity && identitySpeech !== true)
  ) {
    return { text: false, phrases: [], emojis: [] };
  }
  const fixed = !playing || (mode === "friends" && quick === true);
  return {
    text: !playing || game === "x1" || identity,
    phrases: fixed
      ? roomPhrases.filter((p) => p.games.includes(game) && p.phases.includes(phase))
      : [],
    emojis: fixed ? roomEmojiIds : [],
  };
}

export const roomTextLimit = 100;
// 为 4096 字节实时帧的消息类型、同局标识、回执及 JSON 转义保留余量。
export const roomTextByteLimit = 3584;
const encoder = new TextEncoder();
const graphemes =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "grapheme" })
    : null;
// 旧客户端也要能加载固定互动表。只有完整的标准表情可以携带连接符和变体选择符。
function supportedEmojiPattern(pattern: string) {
  try {
    return new RegExp(pattern, "v");
  } catch {
    return null;
  }
}
const emojiCluster = supportedEmojiPattern(String.raw`^\p{RGI_Emoji}$`);
const hidden = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;
const markupOrLink =
  /[<>@\\]|&#(?:x[\da-f]+|\d+);?|\]\s*\(|\/\/|(?:https?|ftp|file|data|javascript|mailto|blob):|www\./iu;
const addressOrFile =
  /(?:\d{1,3}\.){3}\d{1,3}|[a-z\d-]。[a-z]{2,}|(?:^|[^.])\.(?:\p{L}|7z)|(?:^|[\s.])\/\S/iu;

function parseText(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > roomTextByteLimit ||
    encoder.encode(value).byteLength > roomTextByteLimit
  )
    return null;
  const text = value.trim();
  if (!text || !graphemes) return null;
  // 对原文检查首尾控制符，兼容等价的全角标点仅用于校验。
  if (/[\p{Cc}\p{Zl}\p{Zp}\uFEFF]/u.test(value)) return null;
  const normalized = text.normalize("NFKC");
  if (markupOrLink.test(normalized) || addressOrFile.test(normalized)) return null;
  let count = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (
      ++count > roomTextLimit ||
      /^\p{M}/u.test(segment) ||
      (hidden.test(segment) && !emojiCluster?.test(segment))
    )
      return null;
  }
  return text;
}

export function parseRoomSocial(
  input: unknown,
  context: RoomSocialContext,
): RoomSocialInput | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if ((proto !== Object.prototype && proto !== null) || Reflect.ownKeys(input).length !== 2)
    return null;
  const type: unknown = Object.getOwnPropertyDescriptor(input, "type")?.value;
  const allowed = roomSocialOptions(context);
  if (type === "text" && allowed.text) {
    const text = parseText(Object.getOwnPropertyDescriptor(input, "text")?.value);
    return text === null ? null : { type, text };
  }
  const id: unknown = Object.getOwnPropertyDescriptor(input, "id")?.value;
  if (type === "phrase" && typeof id === "string" && allowed.phrases.some((p) => p.id === id))
    return { type, id };
  if (type === "emoji") {
    const found = allowed.emojis.find((e) => e === id);
    if (found) return { type, id: found };
  }
  return null;
}

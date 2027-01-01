import { expect, it } from "vitest";
import {
  parseRoomSocial,
  type RoomSocialContext,
  roomEmojiIds,
  roomEmojiNames,
  roomPhrases,
  roomSocialOptions,
  roomTextByteLimit,
  roomTextLimit,
} from "../src/room-social.js";

const playing: RoomSocialContext = {
  game: "m1",
  phase: "playing",
  mode: "friends",
  free: true,
  role: "player",
  quick: true,
};
const waiting: RoomSocialContext = { ...playing, phase: "waiting", quick: false };
const text = { type: "text", text: "大家好！" };
const phrase = { type: "phrase", id: "P11" };
const emoji = { type: "emoji", id: "E01" };

function disabled(ctx: RoomSocialContext) {
  expect(roomSocialOptions(ctx)).toEqual({ text: false, phrases: [], emojis: [] });
  for (const input of [text, phrase, emoji]) expect(parseRoomSocial(input, ctx)).toBeNull();
}

it("保留全部固定文案和两个同文不同用途的编号，不能改写允许范围", () => {
  expect(roomPhrases.map((p) => p.id)).toEqual(
    Array.from({ length: 65 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`),
  );
  expect(roomPhrases.filter((p) => p.text === "真有你的！").map((p) => p.id)).toEqual([
    "P18",
    "P62",
  ]);
  expect(Object.isFrozen(roomPhrases)).toBe(true);
  for (const p of roomPhrases) {
    expect([p, p.phases, p.games].every(Object.isFrozen)).toBe(true);
  }
  expect(roomEmojiIds.map((id) => roomEmojiNames[id])).toEqual(
    "开心 大笑 大哭 震惊 无语 生气 偷笑 鼓掌 自闭 疑惑 打瞌睡 求饶 叉腰 害羞 比耶 拜拜".split(" "),
  );
  expect(roomEmojiIds).toEqual(
    Array.from({ length: 16 }, (_, i) => `E${String(i + 1).padStart(2, "0")}`),
  );
  expect(Object.isFrozen(roomEmojiIds)).toBe(true);
});

it("等候与整局结束开放文字，专用语只在对应游戏整局结束可用", () => {
  const games = ["x1", "d1", "m1", "m2", "fuse", "fog", "fh5", "fh8"] as const;
  for (const [index, game] of games.entries()) {
    for (const phase of ["waiting", "finished"] as const) {
      const ctx = { ...waiting, game, phase, mode: "mixed" as const };
      const options = roomSocialOptions(ctx);
      expect(options.text).toBe(true);
      expect(parseRoomSocial(text, ctx)).toEqual(text);
      expect(options.emojis).toEqual(roomEmojiIds);
      const ids: string[] = [];
      for (const [i, p] of roomPhrases.entries()) {
        const allowed =
          phase === "waiting"
            ? i < 20
            : (i >= 10 && i < 29) || (i >= 29 && Math.floor((i - 29) / 6) === index);
        if (allowed) ids.push(p.id);
        const input = { type: "phrase", id: p.id };
        expect(parseRoomSocial(input, ctx)).toEqual(allowed ? input : null);
      }
      expect(options.phrases.map((p) => p.id)).toEqual(ids);
    }
  }
});

it("局中固定互动只认明示开启的免费私人房，与象棋和身份局文字权限分开", () => {
  for (const game of ["m1", "m2", "fuse", "fog", "d1", "x1", "fh5", "fh8"] as const) {
    const ctx = { ...playing, game, identitySpeech: true };
    const canTalk = game === "x1" || game === "fh5" || game === "fh8";
    for (const mode of ["friends", "public", "mixed"] as const) {
      for (const quick of [true, false]) {
        const current = { ...ctx, mode, quick };
        const enabled = quick && mode === "friends";
        expect(roomSocialOptions(current)).toEqual({
          text: canTalk,
          phrases: enabled ? roomPhrases.slice(10, 20) : [],
          emojis: enabled ? roomEmojiIds : [],
        });
        expect(parseRoomSocial(text, current)).toEqual(canTalk ? text : null);
        for (const id of roomEmojiIds)
          expect(parseRoomSocial({ type: "emoji", id }, current)).toEqual(
            enabled ? { type: "emoji", id } : null,
          );
        expect(parseRoomSocial(phrase, current)).toEqual(enabled ? phrase : null);
        for (const id of ["P01", "P10", "P21", "P42", "P62"])
          expect(parseRoomSocial({ type: "phrase", id }, current)).toBeNull();
      }
    }
    disabled({ ...ctx, free: false });
  }
});

it("五人和八人身份局由权威发言状态控制，初始发牌前和濒死救援期间三类输入全停", () => {
  for (const game of ["fh5", "fh8"] as const) {
    disabled({ ...playing, game });
    const live = { ...playing, game, identitySpeech: true };
    const paused = { ...live, identitySpeech: false };
    const strategy = { type: "text", text: "我猜 2 号是反贼，先打 2，大家跟我合作！" };
    disabled(paused);
    for (const input of [strategy, phrase, emoji]) {
      expect(parseRoomSocial(input, live)).toEqual(input);
      expect(parseRoomSocial(input, paused)).toBeNull();
      expect(parseRoomSocial(input, live)).toEqual(input);
    }
    expect(parseRoomSocial(strategy, { ...live, mode: "public", quick: false })).toEqual(strategy);
    disabled({ ...live, role: "eliminated" });
    disabled({ ...live, free: false });
    expect(parseRoomSocial({ ...strategy, identitySpeech: true }, paused)).toBeNull();
    for (const key of [
      "target",
      "private",
      "faction",
      "attachment",
      "screenshot",
      "hand",
      "identity",
      "proof",
    ]) {
      expect(parseRoomSocial({ ...strategy, [key]: "x" }, live)).toBeNull();
    }
  }
});

it("身份局仍在房的阵亡席等候和整局裁决后可发文字，旁观无发送权", () => {
  for (const game of ["fh5", "fh8"] as const) {
    for (const phase of ["waiting", "playing", "finished"] as const) {
      const ctx = { ...waiting, game, phase, identitySpeech: false };
      disabled({ ...ctx, role: "spectator", identitySpeech: true });
      disabled({ ...ctx, role: "eliminated", free: false });
      if (phase === "playing") continue;
      for (const role of ["player", "eliminated"] as const) {
        expect(parseRoomSocial(text, { ...ctx, role })).toEqual(text);
      }
    }
  }
  for (const phase of ["waiting", "playing", "finished"] as const) {
    for (const role of ["spectator", "eliminated"] as const) disabled({ ...playing, phase, role });
  }
});

it("只接收对应类型的两个自有数据字段，拒绝冒用身份、指定接收方或改开关", () => {
  for (const input of [
    null,
    [],
    false,
    42,
    "P11",
    {},
    { type: "text" },
    { type: "emoji", id: "E17" },
    { type: "phrase", id: "哈哈哈哈哈！" },
    { type: "emoji", id: "😀" },
    { type: "phrase", id: "P1" },
    { type: "phrase", id: ["P11"] },
    { type: "text", text: { file: "a.png" } },
    { type: "link", text: "你好" },
    { ...phrase, id: "E01" },
    { ...emoji, id: "P11" },
    { ...emoji, seat: 0 },
    { ...text, target: null },
    { ...text, quick: true },
    { ...text, identitySpeech: true },
    { ...text, senderKey: "x" },
    { ...emoji, text: "好" },
    { ...phrase, [Symbol()]: 1 },
    Object.create(emoji),
    Object.defineProperty({ ...text }, "private", { value: true }),
    {
      type: "text",
      get text() {
        throw new Error("不应读取访问器");
      },
    },
  ])
    expect(parseRoomSocial(input, waiting)).toBeNull();
  const plain = Object.assign(Object.create(null), emoji);
  expect(parseRoomSocial(plain, waiting)).toEqual(emoji);
  expect(parseRoomSocial(plain, waiting)).not.toBe(plain);
});

it("按字素保留文字和组合表情，原始 UTF-8 另有上限", () => {
  expect(roomTextLimit).toBe(100);
  expect(roomTextByteLimit).toBe(3584);
  // 组合字素的字符数可以很小，编码后仍需为 Socket.IO 信封留足空间。
  expect(parseRoomSocial({ type: "text", text: "a" + "\u0301".repeat(1800) }, waiting)).toBeNull();
  for (const value of [
    "你好。欢迎来玩！",
    "嗯。OK 了，等我一下～",
    "准备好了……再来一局！",
    "还差 1/2",
    "开局 1.5 秒",
    "👩🏽‍🔬❤️🇨🇳1️⃣",
    "e\u0301",
    "👨‍👩‍👧‍👦".repeat(100),
    "麻".repeat(100),
  ]) {
    expect(parseRoomSocial({ type: "text", text: ` ${value} ` }, waiting)).toEqual({
      type: "text",
      text: value,
    });
  }
  for (const value of [
    "",
    "    ",
    "👩‍🔬".repeat(101),
    "好".repeat(101),
    `a${"\u0301".repeat(2048)}`,
    `${" ".repeat(4096)}a`,
  ])
    expect(parseRoomSocial({ type: "text", text: value }, waiting)).toBeNull();
});

it("拒绝链接、文件、标签、提及、换行和不可见控制字符", () => {
  for (const value of [
    "https://example.org",
    "看 www.example.com",
    "房间 example.net",
    "example。com",
    "example．net",
    "[打开](地址)",
    "📎.zip",
    "附件.7z",
    "/tmp/file",
    "../资料",
    "&#64;大家",
    "１２７．０．０．１",
    "mailto:a@b.cn",
    "file:///a",
    "data:text/plain,hello",
    "附件.png",
    "C:\\tmp\\a",
    "<b>好</b>",
    "＜br＞",
    "@人",
    "＠人",
    "早\n安",
    "\t好",
    "好\r",
    "a\u2028b",
    "a\u2029b",
    "好\u0000",
    "a\u200bb",
    "a\u200db",
    "\u202e好",
    "a\ufe0f",
    "\ufeff好",
    "好\u2060",
    "好\u00ad",
    "好\ud800",
    "\u2800",
    "\u0301",
    "你\ufe0f好",
    "\u200d",
    "💡\u200d",
    "a\u{E0065}",
  ]) {
    expect(parseRoomSocial({ type: "text", text: value }, waiting)).toBeNull();
  }
});

it("服务端上下文缺失或不合法时不放开对应发送能力", () => {
  for (const change of [
    { game: "unknown" },
    { mode: "unknown" },
    { phase: "pendingReveal" },
    { role: "owner" },
    { free: 1 },
  ]) {
    disabled({ ...waiting, ...change } as RoomSocialContext);
  }
  disabled({ ...playing, quick: 1 } as unknown as RoomSocialContext);
  disabled({ ...playing, game: "fh8", identitySpeech: "true" } as unknown as RoomSocialContext);
});

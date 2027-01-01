import { randomUUID } from "node:crypto";
import { type RoomSocialInput, roomEmojiIds, roomSocialOptions } from "@odysseia/core/room-social";
import { expect, it } from "vitest";
import { createRoomSocial, type RoomSocialContext } from "../src/room-social.js";

const first = { actorId: "local-player-one", seat: 0, online: true, alive: true, watching: false };
const second = { ...first, actorId: "local-player-two", seat: 1 };
const table: RoomSocialContext = {
  ...first,
  roomId: "room-one",
  game: "x1",
  gameId: "round-one",
  phase: "playing",
  nick: "小星",
  avatar: `https://cdn.discordapp.com/avatars/${"123456789".repeat(2)}/abcdef.png`,
  owner: true,
  participants: [first, second],
  mode: "free",
  private: true,
  enabled: true,
};

function command(ctx: RoomSocialContext, input: RoomSocialInput = { type: "text", text: "你好" }) {
  const { roomId, gameId, phase } = ctx;
  return { roomId, gameId, phase, actionId: randomUUID(), input };
}
const emoji = { type: "emoji", id: "E01" } as const;
const phrase = { type: "phrase", id: "P11" } as const;
const text = (value: string) => ({ type: "text" as const, text: value });

it("消息由服务器署名，同房同人重连续用本房代号，不携带账号、原始头像路径或操作号", () => {
  const social = createRoomSocial();
  const ctx = { ...table, version: 19, deadline: 30000, secret: "内部字段" };
  const req = command(ctx, text("好棋 👏"));
  const before = structuredClone({ ctx, req });
  const sent = social.send(ctx, req, 300);
  if (!sent.ok) throw Error("象棋发言未受理");
  const { id, senderKey } = sent.message;
  expect(id).toBeTruthy();
  expect(senderKey).toBeTruthy();
  expect(sent.message).toEqual({
    id,
    senderKey,
    nick: "小星",
    avatar: null,
    seat: 0,
    owner: true,
    at: 300,
    input: req.input,
  });
  expect({ ctx, req }).toEqual(before);
  const replay = social.sync(structuredClone(ctx));
  expect(replay).toEqual({
    selfSenderKey: senderKey,
    context: {
      game: "x1",
      phase: "playing",
      mode: "friends",
      free: true,
      role: "player",
      quick: true,
      identitySpeech: false,
    },
    messages: [sent.message],
    canText: true,
    canInteract: true,
    allowedPhrases: roomSocialOptions({
      game: "x1",
      phase: "playing",
      mode: "friends",
      free: true,
      role: "player",
      quick: true,
    }).phrases.map((p) => p.id),
    allowedEmojis: roomEmojiIds,
  });
  for (const hidden of [
    first.actorId,
    second.actorId,
    "123456789012345678",
    req.actionId,
    ctx.secret,
  ])
    expect(JSON.stringify(replay)).not.toContain(hidden);
  const other = { ...ctx, ...second, owner: false, nick: "棋友" };
  const reply = social.send(other, command(other), 300);
  if (!reply.ok) throw Error("对手发言未受理");
  expect(reply.message.senderKey).not.toBe(senderKey);
  expect(reply.message.owner).toBe(false);
  const again = social.send(ctx, command(ctx), 2300);
  if (!again.ok) throw Error("重连后未受理");
  expect(again.message.senderKey).toBe(senderKey);
  expect(again.message.id).not.toBe(id);
});

it("原席离开后同房换游戏压席，按本人代号认历史，补位不继承，清房即换代号", () => {
  const social = createRoomSocial();
  const third = { ...first, actorId: "local-player-three", seat: 2 };
  const before: RoomSocialContext = {
    ...table,
    game: "fuse",
    phase: "finished",
    participants: [first, second, third],
  };
  const mine = { ...before, ...second, owner: false };
  const key = social.sync(mine)?.selfSenderKey;
  expect(key).toMatch(/^[\w-]{43}$/);
  const a = social.send(before, command(before), 0);
  const b = social.send(mine, command(mine, text("换象棋")), 0);
  if (!a.ok || !b.ok) throw Error("原桌发言失败");
  expect(a.message.senderKey).not.toBe(key);
  expect(b.message.senderKey).toBe(key);
  const next: RoomSocialContext = {
    ...table,
    ...second,
    seat: 0,
    phase: "waiting",
    gameId: null,
    participants: [
      { ...second, seat: 0 },
      { ...third, seat: 1 },
    ],
  };
  expect(social.sync(next)).toMatchObject({
    selfSenderKey: key,
    messages: [a.message, b.message],
  });
  expect(social.sync({ ...next, online: false })).toBeNull();
  const back = { ...next, gameId: "新局", phase: "playing" } as const;
  expect(social.sync(back)?.selfSenderKey).toBe(key);
  const substitute = { ...first, actorId: "new-player" };
  const other = social.sync({
    ...next,
    ...substitute,
    participants: [substitute, { ...third, seat: 1 }],
  });
  expect(other?.messages).toEqual([]);
  expect(other?.selfSenderKey).not.toBe(key);
  expect(social.sync({ ...next, roomId: "旁桌" })?.selfSenderKey).not.toBe(key);
  const remote = createRoomSocial().sync(next);
  expect(remote?.selfSenderKey).not.toBe(key);
  expect(remote?.messages).toEqual([]);
  social.clear(next.roomId);
  expect(social.sync(next)?.selfSenderKey).not.toBe(key);
  expect(social.sync(next)?.messages).toEqual([]);
});

it("拒绝匿名、观战、离线、错席、名单缺失及重复占席，不能借房主身份读取历史", () => {
  const social = createRoomSocial();
  expect(social.send(table, command(table), 0).ok).toBe(true);
  for (const changes of [
    { actorId: "" },
    { nick: "  " },
    { seat: -1 },
    { actorId: "不在本房" },
    { seat: null },
    { seat: 1 },
    { online: false },
    { watching: true },
    { participants: [] },
    { participants: [{ ...first, online: false }] },
    { participants: [{ ...first, watching: true }] },
    { participants: [first, { ...second, seat: 0 }] },
    { participants: [first, { ...first, seat: 1 }] },
  ]) {
    const ctx = { ...table, ...changes };
    expect(social.sync(ctx)).toBeNull();
    expect(social.send(ctx, command(ctx), 13000)).toEqual({ ok: false, code: "UNAUTHORIZED" });
  }
  expect(social.sync(table)?.messages).toHaveLength(1);
});

it("只认当前房间、局号和阶段，不接收客户端身份、定向、系统或文件字段", () => {
  const social = createRoomSocial();
  const req = command(table);
  for (const change of [{ roomId: "room-two" }, { gameId: "old" }, { phase: "finished" }]) {
    expect(social.send(table, { ...req, ...change }, 0)).toEqual({ ok: false, code: "STALE" });
  }
  for (const input of [
    null,
    [],
    {},
    { ...req, actionId: "坏编号" },
    { ...req, target: 1 },
    { ...req, anonymous: true },
    { ...req, senderKey: "伪造" },
    { ...req, selfSenderKey: "伪造" },
    { ...req, at: 0 },
    { ...req, owner: true },
    { ...req, actorId: first.actorId },
    { ...req, enabled: true },
    { ...req, input: { type: "system", text: "已完成" } },
    { ...req, input: { ...emoji, target: 1 } },
    { ...req, input: { ...phrase, anonymous: true } },
    { ...req, input: { ...req.input, file: "photo" } },
    { ...req, input: { type: "emoji", id: "E17" } },
    { ...req, input: { type: "phrase", id: "P30" } },
  ])
    expect(social.send(table, input, 0).ok).toBe(false);
  for (const at of [Number.NaN, -1, 0.5, Number.POSITIVE_INFINITY])
    expect(social.send(table, req, at).ok).toBe(false);
  expect(social.sync(table)?.messages).toEqual([]);
  expect(social.send(table, req, 0).ok).toBe(true);
});

it("按字素校验普通文字，拒绝链接、文件、标签、提及和账号；拒绝不耗冷却", () => {
  const social = createRoomSocial();
  const family = "👩‍👩‍👧‍👦";
  for (const raw of [
    "",
    "   ",
    family.repeat(101),
    "https://example.invalid",
    "<b>文字</b>",
    "复盘.zip",
    "@everyone",
    "打开\n消息",
    first.actorId,
    second.actorId,
    "123456789012345678",
  ])
    expect(social.send(table, command(table, text(raw)), 0).ok).toBe(false);
  expect(social.send(table, command(table, text(family.repeat(100))), 0).ok).toBe(true);
});

it("同一玩家断线后仍限频，同号只写一次，间隔消息不绕过重复文本窗口", () => {
  const social = createRoomSocial();
  const req = command(table, text("ＡＢＣ"));
  expect(social.send(table, req, 0).ok).toBe(true);
  const back = structuredClone(table);
  expect(social.send(back, req, 1)).toEqual({ ok: false, code: "DUPLICATE" });
  expect(social.send(back, { ...req, input: emoji }, 1)).toEqual({ ok: false, code: "DUPLICATE" });
  expect(social.send(back, command(back), 1999)).toEqual({ ok: false, code: "RATE_LIMITED" });
  expect(social.send(back, command(back), 2000).ok).toBe(true);
  expect(social.send(back, command(back, text("abc")), 9999)).toEqual({
    ok: false,
    code: "DUPLICATE",
  });
  expect(social.send(back, command(back, text("abc")), 10000).ok).toBe(true);
  expect(social.send(back, req, 22000)).toEqual({ ok: false, code: "DUPLICATE" });
  expect(social.sync(back)?.messages).toHaveLength(3);
});

it("文字独立计时，快捷语与表情共用五秒，同一席位换连接不重置", () => {
  const social = createRoomSocial();
  expect(social.send(table, command(table), 0).ok).toBe(true);
  expect(social.send(table, command(table, emoji), 0).ok).toBe(true);
  const back = structuredClone(table);
  expect(social.send(back, command(back, phrase), 4999)).toEqual({
    ok: false,
    code: "RATE_LIMITED",
  });
  expect(social.send(back, command(back, phrase), 5000).ok).toBe(true);
  expect(social.send(back, command(back, emoji), 9999)).toEqual({
    ok: false,
    code: "RATE_LIMITED",
  });
  expect(social.send(back, command(back, emoji), 10000).ok).toBe(true);
  expect(social.sync(back)?.messages).toHaveLength(4);
});

it.each(["d1", "m1", "m2", "fuse", "fog"] as const)(
  "%s 等待与整局结束可聊，局中只收已开放的白名单互动",
  (game) => {
    const social = createRoomSocial();
    const ctx = { ...table, game };
    const waiting = { ...ctx, phase: "waiting", gameId: null } as const;
    const finished = { ...ctx, phase: "finished" } as const;
    const old = command(waiting);
    expect(social.send(waiting, old, 0).ok).toBe(true);
    expect(social.send(ctx, old, 2000)).toEqual({ ok: false, code: "STALE" });
    expect(social.sync(ctx)).toMatchObject({ canText: false, canInteract: true });
    expect(social.send(ctx, command(ctx), 12000).ok).toBe(false);
    expect(social.send(ctx, command(ctx, phrase), 12000).ok).toBe(true);
    expect(social.send(finished, command(ctx, emoji), 20000)).toEqual({ ok: false, code: "STALE" });
    expect(social.send(finished, command(finished), 20000).ok).toBe(true);
  },
);

it("开局前须明示开启，公开、混合或竞技桌不能开启局中互动，局中不能再切换", () => {
  for (const config of [{ enabled: false }, { private: false }, { mode: "competitive" as const }]) {
    const social = createRoomSocial();
    const ctx = { ...table, ...config };
    expect(social.sync(ctx)?.canInteract ?? false).toBe(false);
    expect(social.send(ctx, command(ctx, emoji), 0).ok).toBe(false);
    expect(social.send(table, command(table, phrase), 5000).ok).toBe(false);
    const next = { ...table, gameId: "下一局" };
    expect(social.send(next, command(next, emoji), 5000).ok).toBe(true);
    expect(social.sync({ ...next, enabled: false })?.canInteract).toBe(true);
  }
});

it.each(["fh5", "fh8"] as const)(
  "%s 发牌前禁言，发牌后所有活人不受回合限制，救援全桌静默后恢复",
  (game) => {
    const social = createRoomSocial();
    const participants = Array.from({ length: game === "fh5" ? 5 : 8 }, (_, seat) => ({
      ...first,
      seat,
      actorId: `player-${seat}`,
    }));
    const players = participants.map((person) => ({
      ...table,
      ...person,
      game,
      participants,
      owner: person.seat === 0,
      nick: `同桌${person.seat + 1}`,
      deadline: 9900,
      version: 42,
    }));
    const before = structuredClone(players);
    const publicSpeech = text("我猜他是忠臣，这轮和我联手吧");
    for (const ctx of players) {
      for (const input of [publicSpeech, phrase, emoji]) {
        expect(social.send(ctx, command(ctx, input), 0).ok).toBe(false);
      }
      expect(social.sync(ctx)).toEqual({
        selfSenderKey: expect.stringMatching(/^[\w-]{43}$/),
        context: {
          game,
          phase: "playing",
          mode: "friends",
          free: true,
          role: "player",
          quick: true,
          identitySpeech: false,
        },
        messages: [],
        canText: false,
        canInteract: false,
        allowedPhrases: [],
        allowedEmojis: [],
      });
    }
    for (const player of players) {
      const live = { ...player, identitySpeech: true };
      expect(social.send(live, command(live, publicSpeech), 1).ok).toBe(true);
      expect(social.send(live, command(live, emoji), 1).ok).toBe(true);
    }
    for (const player of players) {
      const rescue = { ...player, identitySpeech: false };
      for (const input of [text("有人救吗"), phrase, emoji])
        expect(social.send(rescue, command(rescue, input), 6000).ok).toBe(false);
      const snap = social.sync(rescue);
      expect(snap).toMatchObject({
        canText: false,
        canInteract: false,
        allowedPhrases: [],
        allowedEmojis: [],
      });
      expect(snap?.messages).toHaveLength(players.length * 2);
    }
    for (const player of players) {
      const resumed = { ...player, identitySpeech: true };
      expect(social.send(resumed, command(resumed, text("继续")), 6001).ok).toBe(true);
      expect(social.send(resumed, command(resumed, phrase), 6001).ok).toBe(true);
    }
    expect(players).toEqual(before);
  },
);

it.each(["fh5", "fh8"] as const)(
  "%s 阵亡后不能读发，整局裁决后留房原席恢复，观战仍不可读发",
  (game) => {
    const social = createRoomSocial();
    const live = { ...table, game, identitySpeech: true };
    expect(social.send(live, command(live), 0).ok).toBe(true);
    const dead = { ...live, alive: false, participants: [{ ...first, alive: false }, second] };
    for (const ctx of [
      dead,
      { ...dead, alive: true },
      { ...live, alive: false },
      { ...live, watching: true },
    ]) {
      // 即使上游滞留一个可说话的阶段标记，最新席位或本人任一记录阵亡都必须拒绝。
      expect(social.sync(ctx)).toBeNull();
      for (const input of [text("我还在"), phrase, emoji])
        expect(social.send(ctx, command(ctx, input), 3000).ok).toBe(false);
    }
    const finished = { ...dead, phase: "finished", identitySpeech: false } as const;
    expect(social.sync(finished)).toMatchObject({ canText: true });
    expect(social.send(finished, command(dead), 3000)).toEqual({ ok: false, code: "STALE" });
    expect(social.send(finished, command(finished, text("精彩！")), 3000).ok).toBe(true);
    expect(social.sync({ ...finished, watching: true })).toBeNull();
    expect(social.sync({ ...finished, participants: [second] })).toBeNull();
    const waiting = { ...finished, phase: "waiting", gameId: null } as const;
    expect(social.send(waiting, command(waiting, text("再来")), 5000).ok).toBe(true);
  },
);

it.each(["fh5", "fh8"] as const)("%s 身份局文字与互动分权，无阵营、私聊或凭证通道", (game) => {
  const social = createRoomSocial();
  const ctx = { ...table, game, identitySpeech: true, private: false };
  const req = command(ctx, text("我是主公"));
  for (const payload of [
    { ...req, faction: "阵营" },
    { ...req, recipient: 1 },
    { ...req, input: { ...req.input, target: 1 } },
    { ...req, input: { ...req.input, screenshot: "截图" } },
    { ...req, input: { ...req.input, hand: ["牌"] } },
    { ...req, input: { ...req.input, proof: "身份凭证" } },
    { ...req, input: { ...req.input, identity: "主公" } },
    { ...req, input: { ...req.input, identitySpeech: true } },
  ])
    expect(social.send(ctx, payload, 0).ok).toBe(false);
  expect(social.sync(ctx)).toEqual({
    selfSenderKey: expect.stringMatching(/^[\w-]{43}$/),
    context: {
      game,
      phase: "playing",
      mode: "public",
      free: true,
      role: "player",
      quick: false,
      identitySpeech: true,
    },
    messages: [],
    canText: true,
    canInteract: false,
    allowedPhrases: [],
    allowedEmojis: [],
  });
  expect(social.send(ctx, req, 0).ok).toBe(true);
  expect(social.send(ctx, command(ctx, emoji), 0).ok).toBe(false);
  expect(social.send({ ...ctx, mode: "competitive" }, command(ctx), 20000).ok).toBe(false);
});

it("淘汰、待揭示及席位状态不一致均不可发言或互动", () => {
  const social = createRoomSocial();
  const dead = { ...first, alive: false };
  for (const changes of [
    { pendingReveal: true },
    { alive: false },
    { participants: [dead, second] },
    { alive: false, participants: [dead, second] },
  ]) {
    const ctx = { ...table, ...changes };
    for (const input of [text("你好"), phrase, emoji])
      expect(social.send(ctx, command(ctx, input), 0).ok).toBe(false);
    expect(social.sync(ctx)).toMatchObject({ canText: false, canInteract: false });
  }
  expect(social.sync(table)?.messages).toEqual([]);
});

it("只留本房最近一百条，快照隔离且不补播，清房后旧消息、冷却与代号一并消失", () => {
  const social = createRoomSocial();
  const other = { ...table, roomId: "room-two" };
  const req = command(other);
  const foreign = social.send(other, req, 0);
  if (!foreign.ok) throw Error("缺少对照房消息");
  for (let i = 0; i <= 100; i++) {
    expect(social.send(table, command(table, text(`第${i}条`)), 2000 * i).ok).toBe(true);
  }
  const history = social.sync(table);
  if (!history) throw Error("缺少重连快照");
  expect(history.messages).toHaveLength(100);
  expect(history.messages[0]?.input).toEqual(text("第1条"));
  expect(history.messages.at(-1)?.input).toEqual(text("第100条"));
  const key = history.messages[0]?.senderKey;
  expect(key).not.toBe(foreign.message.senderKey);
  expect(new Set(history.messages.map((m) => m.senderKey))).toEqual(new Set([key]));
  expect(new Set(history.messages.map((m) => m.id)).size).toBe(100);
  history.messages.splice(0);
  expect(social.sync(table)?.messages).toHaveLength(100);
  social.clear(table.roomId);
  expect(social.sync(table)?.messages).toEqual([]);
  expect(social.sync(other)?.messages).toEqual([foreign.message]);
  const fresh = social.send(table, command(table, text("第100条")), 200000);
  if (!fresh.ok) throw Error("清理后冷却未释放");
  expect(fresh.message.senderKey).not.toBe(key);
});

it("发送回执、原请求与重连结果都不能修改保存的内容", () => {
  const social = createRoomSocial();
  const req = command(table);
  const sent = social.send(table, req, 0);
  if (!sent.ok) throw Error("发送失败");
  const original = structuredClone(sent.message);
  Object.assign(req.input, { text: "篡改一" });
  Object.assign(sent.message.input, { text: "篡改二" });
  const [copy] = social.sync(table)?.messages ?? [];
  if (!copy) throw Error("缺少消息");
  Object.assign(copy.input, { text: "篡改三" });
  expect(social.sync(table)?.messages).toEqual([original]);
});

it("身份变动使用最新名单，替补不继承原席代号，客户端不能覆盖昵称或房主", () => {
  const social = createRoomSocial();
  const was = social.send(table, command(table), 10);
  if (!was.ok) throw Error("原席发言失败");
  const replacement = { ...first, actorId: "local-replacement" };
  const roster = [replacement, second];
  const old = { ...table, participants: roster };
  expect(social.sync(old)).toBeNull();
  expect(social.send(old, command(old), 3000).ok).toBe(false);

  const avatar = "https://cdn.discordapp.com/embed/avatars/2.png";
  const fresh = { ...old, ...replacement, nick: second.actorId, avatar, owner: false };
  const sent = social.send(fresh, command(fresh), 10);
  if (!sent.ok) throw Error("当前席发言失败");
  expect(sent.message).toMatchObject({ nick: "玩家1", avatar, owner: false, seat: 0 });
  expect(sent.message.senderKey).not.toBe(was.message.senderKey);
});

it("派对局待揭示时不得用固定互动发送信号，复核通过也不重放此前的请求", () => {
  const social = createRoomSocial();
  const ctx = { ...table, game: "fog" } as const;
  const hidden = { ...ctx, pendingReveal: true };
  expect(social.send(hidden, command(hidden, emoji), 10).ok).toBe(false);
  expect(social.send(hidden, command(hidden, phrase), 10).ok).toBe(false);
  expect(social.sync(ctx)?.messages).toEqual([]);
  expect(social.send(ctx, command(ctx, phrase), 10).ok).toBe(true);
  expect(social.sync(hidden)).toMatchObject({ canText: false, canInteract: false });
});

it("同刻双击只受理一条，退时拒绝，换局不接受旧局信封", () => {
  const social = createRoomSocial();
  const one = command(table);
  const two = command(table, text("第二条"));
  expect(social.send(table, one, 3000).ok).toBe(true);
  expect(social.send(table, two, 3000)).toEqual({ ok: false, code: "RATE_LIMITED" });
  expect(social.send(table, command(table, emoji), 2999)).toEqual({ ok: false, code: "STALE" });
  const next = { ...table, gameId: "round-two" };
  expect(social.send(next, two, 5000)).toEqual({ ok: false, code: "STALE" });
  expect(social.sync(next)?.messages).toHaveLength(1);
});

it("信封仅接收普通数据字段，拒绝继承的定向目标和动态身份字段", () => {
  const social = createRoomSocial();
  const valid = command(table);
  const inherited = Object.assign(Object.create({ target: 1 }), valid);
  let read = false;
  const dynamic = {
    ...valid,
    get input() {
      read = true;
      return valid.input;
    },
  };
  for (const value of [inherited, dynamic]) {
    expect(social.send(table, value, 0)).toEqual({ ok: false, code: "BAD_COMMAND" });
  }
  expect(read).toBe(false);
  expect(social.send(table, valid, 0).ok).toBe(true);
});

it("重试旧操作号即使遇到后续发言的冷却，仍明确按重复处理", () => {
  const social = createRoomSocial();
  const first = command(table);
  expect(social.send(table, first, 0).ok).toBe(true);
  expect(social.send(table, command(table, text("轮到你了")), 2000).ok).toBe(true);
  expect(social.send(table, first, 2001)).toEqual({ ok: false, code: "DUPLICATE" });
  expect(social.sync(table)?.messages).toHaveLength(2);
});

it("历史与实时消息一致逐席核验，身份局只在裁决后重新纳入仍在房的阵亡座位", () => {
  const social = createRoomSocial();
  const sender = { ...table, game: "fh8", identitySpeech: true } as const;
  const recipient = { ...sender, ...second, owner: false, nick: "另一席" };
  expect(social.canReceive(recipient, sender)).toBe(true);
  for (const changes of [
    { watching: true },
    { online: false },
    { actorId: "离房" },
    { alive: false },
    { participants: [first, { ...second, alive: false }] },
    { mode: "competitive" as const },
  ]) {
    const other = { ...recipient, ...changes };
    expect(social.canReceive(other, sender)).toBe(false);
    expect(social.sync(other)).toBeNull();
  }
  for (const changes of [
    { roomId: "其他房" },
    { gameId: "新局" },
    { game: "fh5" as const },
    { phase: "finished" as const },
  ])
    expect(social.canReceive({ ...recipient, ...changes }, sender)).toBe(false);
  const ended = {
    ...sender,
    phase: "finished",
    participants: [first, { ...second, alive: false }],
  } as const;
  expect(social.canReceive({ ...ended, ...second, alive: false }, ended)).toBe(true);
});

it("同步可用项仅列本局白名单 ID，结算专用短语不提前开放，改写数组不污染后续同步", () => {
  const social = createRoomSocial();
  const active = social.sync(table);
  if (!active) throw Error("缺少本人同步");
  expect(active.allowedPhrases).toContain("P11");
  expect(active.allowedPhrases).not.toContain("P30");
  expect(active.allowedEmojis).toEqual(roomEmojiIds);
  active.allowedPhrases.length = 0;
  active.allowedEmojis.length = 0;
  expect(social.sync(table)?.allowedPhrases).toContain("P11");
  expect(social.sync(table)?.allowedEmojis).toHaveLength(16);
  const end = social.sync({ ...table, phase: "finished" });
  expect(end?.allowedPhrases).toContain("P30");
  expect(end?.allowedPhrases).not.toContain("P36");
});

it("原席重连可补读，后来补位者不能翻看私人阶段聊天，阵亡阶段不补发", () => {
  const social = createRoomSocial();
  const disconnected = { ...second, online: false };
  const prior = { ...table, participants: [first, disconnected] };
  expect(social.send(prior, command(prior), 0).ok).toBe(true);
  expect(social.sync({ ...table, ...second })?.messages).toHaveLength(1);
  const replacement = { ...second, actorId: "later" };
  const now = { ...table, ...replacement, private: false, participants: [first, replacement] };
  expect(social.sync(now)?.messages).toEqual([]);
  expect(social.send(now, command(now), 3000).ok).toBe(true);
  expect(social.sync(now)?.messages).toHaveLength(1);
  const dead = { ...second, alive: false };
  const game = {
    ...table,
    game: "fh8",
    gameId: "round-2",
    identitySpeech: true,
    participants: [first, dead],
  } as const;
  expect(social.send(game, command(game, text("本回合联手")), 8000).ok).toBe(true);
  expect(social.sync({ ...game, ...dead })).toBeNull();
  const end = social.sync({ ...game, ...dead, phase: "finished" });
  expect(end?.canText).toBe(true);
  expect(end?.messages).toHaveLength(1);
  expect(end?.messages[0]?.input).toEqual(text("你好"));
});

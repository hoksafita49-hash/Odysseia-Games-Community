import type { RoomSocialContext, RoomSocialMessage } from "@odysseia/core/room-social";
import { roomEmojiIds, roomPhrases } from "@odysseia/core/room-social";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRenderer, h, markRaw, nextTick, provide, ref, shallowRef } from "vue";
import { clubSocial } from "../src/club-social.js";
import type { FreeRoom } from "../src/free-room.js";
import type { SocialFeed, SocialSend } from "../src/social/contract.js";
import SocialDrawer from "../src/social/SocialDrawer.vue";
import { tableSoundKey } from "../src/table-visual.js";

// 真实 Vue 模板与公共目录。内存宿主只模拟节点、可见性与输入事件，不接真实账号或网络。
class ElementStub extends EventTarget {
  parent: ElementStub | null = null;
  children: ElementStub[] = [];
  props: Record<string, unknown> = {};
  text = "";
  value = "";
  scrollTop = 0;
  scrollHeight = 500;
  clientHeight = 200;
  style = { setProperty: vi.fn() };
  focus = vi.fn();
  getRootNode() {
    return document;
  }
  tag: string;
  constructor(tag: string, text = "") {
    super();
    this.tag = tag;
    this.text = text;
    markRaw(this);
  }
  get content(): string {
    return this.text + this.children.map((child) => child.content).join("");
  }
}

function remove(node: ElementStub) {
  if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
  node.parent = null;
}
function insert(node: ElementStub, parent: ElementStub, anchor?: ElementStub | null) {
  remove(node);
  node.parent = parent;
  parent.children.splice(
    anchor ? parent.children.indexOf(anchor) : parent.children.length,
    0,
    node,
  );
}
const { render } = createRenderer<ElementStub, ElementStub>({
  createElement: (tag) => new ElementStub(tag),
  createText: (t) => new ElementStub("text", t),
  createComment: () => new ElementStub("comment"),
  insertStaticContent(html, parent, anchor) {
    const item = new ElementStub("static", html);
    insert(item, parent, anchor);
    return [item, item];
  },
  parentNode: (n) => n.parent,
  nextSibling: (n) => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  insert,
  remove,
  setText(n, text) {
    n.text = text;
  },
  setElementText(n, text) {
    n.text = text;
    n.children = [];
  },
  patchProp(n, key, _, value) {
    n.props[key] = value;
  },
});
const root = new ElementStub("root");
function all(n = root): ElementStub[] {
  return [n, ...n.children.flatMap((item) => all(item))];
}
function named(name: string) {
  return all().filter((node) => String(node.props.class).split(" ").includes(name));
}
function button(label: string) {
  return all().find(
    (node) =>
      node.tag === "button" &&
      (node.props["aria-label"] === label || node.content.trim() === label),
  );
}
function flag(label: string) {
  return all().find((n) => n.tag === "input" && n.props["aria-label"] === label);
}
async function fire(node: ElementStub | undefined, event = "onClick", info: object = {}) {
  const handler = node?.props[event];
  if (typeof handler !== "function" || node?.props.disabled) throw Error(`缺少可用控件 ${event}`);
  handler(info);
  await nextTick();
}
async function type(text: string) {
  const input = all().find((n) => n.tag === "textarea");
  if (!input) throw Error("未开放文字输入");
  input.value = text;
  input.dispatchEvent(new Event("input"));
  await nextTick();
  return input;
}
const send = vi.fn<SocialSend>();
function receipt() {
  type Result = Awaited<ReturnType<SocialSend>>;
  let resolve!: (result: Result) => void;
  const promise = new Promise<Result>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}
const changed = vi.fn();
const storage = new Map<string, string>();
const keyboard = Object.assign(new EventTarget(), { height: 340, offsetTop: 20 });
beforeEach(() => {
  send.mockReset().mockResolvedValue({ ok: true });
  changed.mockClear();
  storage.clear();
  const memory = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  };
  vi.stubGlobal("window", {
    localStorage: memory,
    sessionStorage: memory,
    visualViewport: keyboard,
    innerHeight: 700,
  });
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("Document", EventTarget);
  vi.stubGlobal("HTMLTextAreaElement", ElementStub);
});
afterEach(() => {
  render(null, root);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const context: RoomSocialContext = {
  game: "m2",
  phase: "waiting",
  mode: "friends",
  quick: false,
  role: "player",
  free: true,
};
const selfSenderKey = "m".repeat(43);
const guestKey = "p".repeat(43);
const base: SocialFeed = {
  allowedPhrases: roomPhrases.map((p) => p.id),
  allowedEmojis: roomEmojiIds,
  context,
  scope: "test-table",
  preferenceKey: "81".repeat(32),
  selfSenderKey,
  self: 0,
  canText: true,
  canInteract: true,
  messages: [],
  records: [{ id: "r1", at: 123, text: "换三张已完成" }],
};
function msg(id: string, text = "一起玩"): RoomSocialMessage {
  return {
    id,
    at: 5000,
    seat: 1,
    senderKey: guestKey,
    nick: "同桌",
    avatar: null,
    owner: true,
    input: { type: "text", text },
  };
}
async function show(feed = base, urgent = false) {
  render(h(SocialDrawer, { feed, send, urgent, onOpenChange: changed }), root);
  await nextTick();
}
async function expand(feed = base) {
  await show(feed);
  await fire(named("social-launch")[0]);
}

it("压席后本人的旧消息仍靠自己一侧，只能屏蔽原席玩家，提示与未读不认旧席号", async () => {
  const mine = { ...msg("m", "我的旧发言"), senderKey: selfSenderKey, nick: "自己" };
  const prior = { ...msg("p", "原席发言"), seat: 0 };
  const feed = { ...base, messages: [mine, prior] };
  await expand(feed);
  expect(named("social-own").map((n) => n.content)).toEqual([
    expect.stringContaining("我的旧发言"),
  ]);
  expect(button("屏蔽 自己")).toBeUndefined();
  expect(button("屏蔽 同桌")).toBeDefined();
  await fire(button("收起聊天与对局记录"));
  await show({ ...feed, messages: [mine, prior, { ...mine, id: "m2" }] });
  expect(named("social-toast")).toHaveLength(0);
  expect(named("social-badge")).toHaveLength(0);
  await show({ ...feed, messages: [mine, prior, { ...mine, id: "m2" }, { ...prior, id: "p2" }] });
  expect(named("social-toast")[0]?.content).toContain("原席发言");
  expect(named("social-badge")[0]?.content).toBe("1");
});

it("同房换游戏、续席、重登录保留屏蔽，旧草稿和请求失效，换房或换账号不继承", async () => {
  const other = { ...msg("a", "屏蔽我"), seat: 0 };
  const current: FreeRoom = {
    roomId: "房内测试",
    epoch: 1,
    version: 1,
    readyEpoch: 1,
    mode: "free",
    game: "fuse",
    host: 0,
    self: 1,
    phase: "finished",
    gameId: "上局",
    timing: "标准",
    summary: "本局结束",
    members: ([0, 1] as const).map((seat) => ({
      seat,
      displayName: "同桌",
      online: true,
      ready: false,
      reconnectUntil: null,
    })),
  };
  const next: FreeRoom = {
    ...current,
    epoch: 2,
    game: "x1",
    phase: "waiting",
    gameId: null,
    self: 0,
    locator: null,
  };
  let room: FreeRoom = current;
  const social = clubSocial(() => room);
  function sync(key = selfSenderKey, preferenceKey = base.preferenceKey) {
    const { game, roomId, phase, gameId } = room;
    social.receiveHistory({
      ...base,
      roomId,
      phase,
      gameId,
      selfSenderKey: key,
      preferenceKey,
      context: { ...context, game, phase },
      messages: [other],
    });
    const feed = social.feed.value;
    if (!feed) throw Error("缺少同步后的本人聊天视图");
    return feed;
  }
  social.bind({} as Socket, true);
  const old = sync();
  await expand(old);
  await fire(button("屏蔽 同桌"));
  await type("不交给下一局");
  room = next;
  social.transition(current, room);
  const changed = sync();
  expect(changed.scope).not.toBe(old.scope);
  await expect(social.send({ type: "text", text: "旧输入" }, old.scope)).resolves.toEqual({
    ok: false,
    code: "STALE",
  });
  await expand(changed);
  expect(all().find((n) => n.tag === "textarea")?.value).toBe("");
  expect(root.content).not.toContain("屏蔽我");
  expect(changed.selfSenderKey).toBe(selfSenderKey);
  social.close();
  render(null, root);
  social.receiveHistory(null);
  social.bind({} as Socket, true);
  const back = sync();
  expect(back.scope).not.toBe(changed.scope);
  await expand(back);
  expect(root.content).not.toContain("屏蔽我");
  await fire(button("收起聊天与对局记录"));
  social.receiveTalk({ ...next, message: { ...other, id: "b" } });
  const latest = social.feed.value;
  if (!latest) throw Error("未收到重连后的消息");
  expect(latest.messages.map((line) => line.id)).toEqual(["a", "b"]);
  await show(latest);
  expect(named("social-toast")).toHaveLength(0);
  expect(named("social-badge")).toHaveLength(0);
  const replacement = sync("n".repeat(43), "44".repeat(32));
  expect(replacement.scope).not.toBe(back.scope);
  await expand(replacement);
  expect(root.content).toContain("屏蔽我");
  await expect(social.send({ type: "text", text: "上一位的草稿" }, back.scope)).resolves.toEqual({
    ok: false,
    code: "STALE",
  });
  room = { ...next, roomId: "另一桌" };
  social.transition(next, room);
  await expand(sync("r".repeat(43)));
  expect(root.content).toContain("屏蔽我");
  social.receiveTalk({ ...next, message: { ...other, id: "其他桌的消息" } });
  expect(social.feed.value?.messages.map((line) => line.id)).toEqual(["a"]);
  for (const value of ["原始账号", "123456789012345678", "M".repeat(42)]) {
    expect(sync(value).selfSenderKey).toBeUndefined();
  }
  expect(JSON.stringify([...storage])).not.toMatch(/屏蔽我|不交给下一局|同桌|房内测试/);
  expect(send).not.toHaveBeenCalled();
  social.close();
});

it("纯文本、长昵称、头像回退和记录分栏，屏蔽只在本房生效，全部关闭仍能看记录", async () => {
  const text = "<strong>普通字符</strong>";
  const other = {
    ...msg("a", text),
    nick: "来宾".repeat(70),
    avatar: "https://example.invalid/avatar",
  };
  const feed = { ...base, messages: [other] };
  await expand(feed);
  expect(named("social-bubble")[0]?.content).toBe(text);
  expect(all().some((n) => n.tag === "img" || n.tag === "strong")).toBe(false);
  expect(root.content).toContain("房主");
  expect(root.content).not.toContain("换三张已完成");
  await fire(button("屏蔽"));
  expect(root.content).not.toContain(text);
  await fire(button("聊天设置"));
  await fire(button("关闭娱乐互动"));
  await fire(button("对局记录"));
  expect(root.content).toContain("换三张已完成");
  expect(named("social-compose")).toHaveLength(0);
  expect([...storage.values()].join("")).not.toContain("来宾");
  expect([...storage.values()].join("")).not.toContain(text);
  await fire(button("收起聊天与对局记录"));
  await fire(named("social-launch")[0]);
  expect(root.content).toContain("换三张已完成");
  await fire(button("聊天设置"));
  await fire(button("恢复娱乐互动"));
  await fire(button("聊天"));
  expect(root.content).not.toContain(text);
  await expand({ ...feed, scope: "new-room", selfSenderKey: "r".repeat(43) });
  expect(root.content).toContain(text);
  await expand(feed);
  expect(root.content).not.toContain(text);
  await fire(button("聊天设置"));
  await fire(button("取消屏蔽"));
  await fire(button("聊天"));
  expect(root.content).toContain(text);
});

it.each(["fh5", "fh8"] as const)(
  "%s 身份局以权威发言窗为准，救援暂停并恢复，阵亡与观战只剩对局记录",
  async (game) => {
    const active = {
      ...context,
      game,
      phase: "playing",
      identitySpeech: true,
      quick: true,
    } as const;
    const seat = { ...base, context: active, messages: [msg("1", "发言内容")] };
    const pause = { ...seat, context: { ...active, identitySpeech: false } };
    await expand(pause);
    expect(named("social-compose")).toHaveLength(0);
    expect(button("表情")).toBeUndefined();
    await show(seat);
    const input = await type("我猜是你");
    await fire(button("快捷语"));
    await show(pause);
    expect(named("social-picker")).toHaveLength(0);
    expect(button("发送")).toBeUndefined();
    expect(button("快捷语")).toBeUndefined();
    await show(seat);
    expect(all().find((n) => n.tag === "textarea")?.value).toBe(input.value);
    expect(send).not.toHaveBeenCalled();
    await fire(button("发送"));
    expect(send).toHaveBeenCalledWith({ type: "text", text: "我猜是你" }, base.scope);
    await show({ ...seat, context: { ...active, role: "eliminated" } });
    expect(root.content).toContain("换三张已完成");
    expect(root.content).not.toContain("发言内容");
    expect(button("聊天设置")).toBeUndefined();
    expect(named("social-chat")).toHaveLength(0);
    await show({ ...seat, context: { ...active, phase: "finished", role: "eliminated" } });
    await fire(button("聊天"));
    expect(named("social-compose")).toHaveLength(1);
    await expand({ ...seat, self: null, context: { ...active, role: "spectator" } });
    expect(root.content).not.toContain("发言内容");
    expect(root.content).toContain("换三张已完成");
    expect(button("表情")).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it("普通局中只接受获准的固定互动，撤权后不能从遗留按钮再次发送", async () => {
  const playing = { ...context, phase: "playing", quick: true } as const;
  await expand({ ...base, context: playing });
  expect(named("social-compose")).toHaveLength(0);
  await fire(button("表情"));
  const icon = button("开心");
  await fire(icon);
  expect(send).toHaveBeenCalledWith({ type: "emoji", id: "E01" }, base.scope);
  await fire(button("快捷语"));
  const phrase = button("真有你的！");
  expect(button("大家好呀！")).toBeUndefined();
  await fire(phrase);
  expect(send).toHaveBeenLastCalledWith({ type: "phrase", id: "P18" }, base.scope);
  for (const patch of [
    { quick: false },
    { free: false },
    { mode: "public" },
    { mode: "mixed" },
    { role: "eliminated" },
    { role: "spectator" },
  ] as const) {
    await show({ ...base, context: { ...playing, ...patch } });
    expect(named("social-picker")).toHaveLength(0);
    expect(button("快捷语")).toBeUndefined();
    expect(button("表情")).toBeUndefined();
    expect(named("social-compose")).toHaveLength(0);
    await fire(icon);
    await fire(phrase);
  }
  await show({ ...base, canText: false, canInteract: false });
  expect(button("快捷语")).toBeUndefined();
  expect(named("social-compose")).toHaveLength(0);
  expect(send).toHaveBeenCalledTimes(2);
  await show({ ...base, context: { ...playing, game: "x1", mode: "mixed" } });
  expect(named("social-compose")).toHaveLength(1);
  expect(button("表情")).toBeUndefined();
});

it("未读只计新到的可见他人消息，补历史、重连重发和本人回显不计，向上翻阅时不抢滚动", async () => {
  const a = msg("a"),
    b = msg("b"),
    mine = { ...msg("c"), seat: 0, senderKey: selfSenderKey };
  await show({ ...base, messages: [a] });
  const updated = { ...base, messages: [msg("before"), a, b, b, mine] };
  await show(updated);
  await show({ ...updated, messages: [...updated.messages] });
  expect(named("social-badge")[0]?.content).toBe("1");
  await fire(named("social-launch")[0]);
  expect(named("social-bubble")).toHaveLength(4);
  expect(named("social-badge")).toHaveLength(0);
  const list = named("social-chat")[0];
  if (!list) throw Error("缺少消息列表");
  list.scrollTop = 12;
  await fire(list, "onScroll");
  const newer = { ...base, messages: [a, b, mine, msg("d")] };
  await show(newer);
  expect(list.scrollTop).toBe(12);
  await fire(named("social-latest")[0]);
  expect(list.scrollTop).toBe(list.scrollHeight);
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await show({ ...newer, messages: [...newer.messages, msg("e")] });
  expect(named("social-badge")[0]?.content).toBe("1");
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await nextTick();
  expect(named("social-badge")).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});

it("选字回车、连续回车、重复点击和软键盘变化不误发送，超过字数或含链接拒绝", async () => {
  await expand();
  const style = named("social-pane")[0]?.style;
  expect(style?.setProperty).toHaveBeenCalledWith("--social-keyboard", "340px");
  const drawer = named("social-drawer")[0];
  const input = await type("在吗");
  const enter = { key: "Enter", target: input, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  await fire(drawer, "onKeydown", { ...enter, isComposing: true });
  await fire(drawer, "onKeydown", { ...enter, keyCode: 229 });
  await fire(drawer, "onKeydown", { ...enter, repeat: true });
  await fire(drawer, "onKeydown", { ...enter, shiftKey: true });
  expect(enter.stopPropagation).toHaveBeenCalledTimes(4);
  await fire(input, "onCompositionstart");
  await fire(drawer, "onKeydown", enter);
  await fire(input, "onCompositionend");
  await fire(drawer, "onKeydown", enter);
  expect(send).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve, 1));
  for (const bad of ["很".repeat(101), "https://example.invalid", "文字\n", "<b>你好</b>", "  "]) {
    await type(bad);
    expect(button("发送")?.props.disabled).toBe(true);
    await fire(drawer, "onKeydown", enter);
  }
  expect(send).not.toHaveBeenCalled();
  const line = "👨‍👩‍👧".repeat(100);
  await type(line);
  expect(root.content).toContain("100 / 100");
  const response = receipt();
  send.mockReturnValueOnce(response.promise);
  await fire(drawer, "onKeydown", enter);
  await fire(drawer, "onKeydown", enter);
  expect(button("发送中")?.props.disabled).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ type: "text", text: line }, base.scope);
  response.resolve({ ok: false, code: "RATE_LIMITED" });
  await response.promise;
  await nextTick();
  expect(input.value).toBe(line);
  expect(root.content).toContain("发送太频繁");
  expect(named("social-bubble")).toHaveLength(0);
  await fire(button("发送"));
  expect(send).toHaveBeenCalledTimes(2);
  expect(input.value).toBe("");
  expect(named("social-bubble")).toHaveLength(0);
});

it("断线失败保留草稿，急迫操作收起，旧房回执不能污染新房", async () => {
  send.mockRejectedValueOnce(Error("内部错误不外显"));
  await expand();
  await type("手工发送");
  await fire(button("发送"));
  expect(root.content).toContain("未确认送达");
  expect(root.content).not.toContain("内部错误");
  await show(base, true);
  expect(named("social-pane")).toHaveLength(0);
  expect(changed).toHaveBeenLastCalledWith(false);
  await expand();
  expect(all().find((n) => n.tag === "textarea")?.value).toBe("手工发送");
  const delayed = receipt();
  send.mockReturnValueOnce(delayed.promise);
  await fire(button("发送"));
  await expand({ ...base, scope: "new" });
  expect(all().find((n) => n.tag === "textarea")?.value).toBe("");
  const current = await type("新房输入");
  delayed.resolve({ ok: true });
  await delayed.promise;
  await nextTick();
  expect(current.value).toBe("新房输入");
  expect(send).toHaveBeenCalledTimes(2);
});

it("只展示服务端与公共目录交集，撤回单项即使旧控件仍在也拒绝发出", async () => {
  const restricted: SocialFeed = {
    ...base,
    allowedPhrases: ["P01", "P01", "P62", "unknown"],
    allowedEmojis: ["E01"],
  };
  await expand(restricted);
  await fire(button("快捷语"));
  const first = button("大家好呀！");
  expect(first).toBeDefined();
  expect(button("请多指教！")).toBeUndefined();
  expect(button("真有你的！")).toBeUndefined();
  await fire(button("表情"));
  const happy = button("开心");
  expect(happy).toBeDefined();
  expect(button("大笑")).toBeUndefined();
  await show({ ...base, allowedPhrases: ["P02"], allowedEmojis: ["E16"] });
  await fire(happy);
  await fire(first);
  expect(send).not.toHaveBeenCalled();
  await fire(button("拜拜"));
  expect(send).toHaveBeenCalledWith({ type: "emoji", id: "E16" }, base.scope);
  await show({ ...base, allowedPhrases: [], allowedEmojis: [] });
  expect(named("social-picker")).toHaveLength(0);
  expect(button("表情")).toBeUndefined();
  expect(button("快捷语")).toBeUndefined();
  expect(named("social-compose")).toHaveLength(1);
});

it("服务端确认前不插入气泡，收到同号回显只展示一次，互动与文字开关相互独立", async () => {
  await expand();
  await fire(button("快捷语"));
  await fire(button("大家好呀！"));
  expect(named("social-bubble")).toHaveLength(0);
  const own: RoomSocialMessage = {
    ...msg("7"),
    seat: 0,
    senderKey: selfSenderKey,
    input: { type: "phrase", id: "P01" },
  };
  const feed = { ...base, messages: [own, own, msg("8")] };
  await show(feed);
  expect(named("social-bubble")).toHaveLength(2);
  await fire(button("聊天设置"));
  await fire(flag("快捷语"), "onChange");
  expect(flag("玩家表情")?.props.checked).toBe(true);
  await fire(flag("玩家表情"), "onChange");
  await fire(button("聊天"));
  expect(named("social-bubble").map((n) => n.content)).toEqual(["一起玩"]);
  expect(named("social-compose")).toHaveLength(1);
  expect(button("表情")).toBeUndefined();
  await fire(button("聊天设置"));
  for (const name of ["文字聊天", "快捷语", "玩家表情"]) await fire(flag(name), "onChange");
  await fire(button("聊天"));
  expect(named("social-bubble").map((n) => n.content)).toEqual(["大家好呀！"]);
  expect(named("social-compose")).toHaveLength(0);
  expect(button("表情")).toBeDefined();
  await fire(button("对局记录"));
  expect(root.content).toContain("换三张已完成");
});

it("气泡仅对新增消息短暂展示，同人替换，切到后台及限时操作立即清除", async () => {
  vi.useFakeTimers();
  const a = msg("a", "补历史");
  const b = msg("b", "第一条");
  const c = msg("c", "第二条");
  const d = { ...msg("d", "另一位"), senderKey: "other", seat: 2 };
  await show({ ...base, messages: [a] });
  expect(named("social-toast")).toHaveLength(0);
  await show({ ...base, messages: [a, b, b] });
  expect(named("social-toast")).toHaveLength(1);
  expect(named("social-toast")[0]?.content).toContain("第一条");
  await vi.advanceTimersByTimeAsync(1400);
  await show({ ...base, messages: [a, b, c, d] });
  expect(named("social-toast")).toHaveLength(2);
  expect(root.content).not.toContain("第一条");
  expect(root.content).toContain("第二条");
  await vi.advanceTimersByTimeAsync(2499);
  expect(named("social-toast")).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(named("social-toast")).toHaveLength(0);
  const next = { ...base, messages: [a, b, c, d, msg("e")] };
  await show(next);
  expect(named("social-toast")).toHaveLength(1);
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await nextTick();
  expect(named("social-toast")).toHaveLength(0);
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await show({ ...next, messages: [...next.messages, msg("f")] }, true);
  expect(named("social-toast")).toHaveLength(0);
  expect(send).not.toHaveBeenCalled();
});

it("匿名偏好刷新保留、切换账户隔离、总开关不改个别选择，系统表情不凭空启用", async () => {
  await expand();
  await fire(button("聊天设置"));
  for (const label of [
    "全部聊天显示",
    "文字聊天",
    "消息气泡",
    "快捷语",
    "玩家表情",
    "系统表情",
    "消息提示音",
    "表情音效",
    "减少互动动画",
  ])
    expect(flag(label)).toBeDefined();
  expect(flag("系统表情")?.props.disabled).toBe(true);
  for (const name of ["消息气泡", "快捷语", "减少互动动画"]) await fire(flag(name), "onChange");
  await fire(button("关闭娱乐互动"));
  await fire(button("恢复娱乐互动"));
  expect(flag("快捷语")?.props.checked).toBe(false);
  expect(flag("表情音效")?.props.checked).toBe(false);
  render(null, root);
  await expand();
  await fire(button("聊天设置"));
  expect(flag("消息气泡")?.props.checked).toBe(false);
  expect(flag("减少互动动画")?.props.checked).toBe(true);
  await expand({ ...base, preferenceKey: "4d".repeat(32) });
  await fire(button("聊天设置"));
  expect(flag("消息气泡")?.props.checked).toBe(true);
  expect(flag("减少互动动画")?.props.checked).toBe(false);
  await fire(flag("全部聊天显示"), "onChange");
  await fire(button("聊天"));
  expect(named("social-compose")).toHaveLength(0);
  expect(button("表情")).toBeUndefined();
});

it("只显示收到的系统表情，系统和玩家开关分开，不混入聊天记录", async () => {
  const start = { ...base, effects: [] };
  await show(start);
  const step = { ...base, effects: [{ id: "sys-1", at: 900, emoji: "E08" as const }] };
  await show(step);
  expect(named("social-toast")).toHaveLength(1);
  expect(named("social-badge")).toHaveLength(0);
  await fire(named("social-launch")[0]);
  expect(named("social-bubble")).toHaveLength(0);
  await fire(button("聊天设置"));
  await fire(flag("系统表情"), "onChange");
  expect(flag("玩家表情")?.props.checked).toBe(true);
  await fire(button("收起聊天与对局记录"));
  await show({ ...step, effects: [...step.effects, { id: "sys-2", at: 910, emoji: "E10" }] });
  expect(named("social-toast")).toHaveLength(0);
});

it("两类音效分别选择，历史、本人回显、全局静音和核心操作中不响", async () => {
  vi.useFakeTimers();
  const tone = vi.fn();
  const muted = ref(false);
  const urgent = ref(false);
  const feed = shallowRef<SocialFeed>({ ...base, messages: [msg("old")] });
  const probe = {
    setup() {
      provide(tableSoundKey, { tone, muted, saved: ref(true), toggle: vi.fn() });
      return () => h(SocialDrawer, { feed: feed.value, urgent: urgent.value, send });
    },
  };
  render(h(probe), root);
  await nextTick();
  async function receive(line: RoomSocialMessage) {
    await vi.advanceTimersByTimeAsync(1000);
    feed.value = { ...feed.value, messages: [...feed.value.messages, line] };
    await nextTick();
  }
  await receive(msg("first"));
  expect(tone).not.toHaveBeenCalled();
  await fire(named("social-launch")[0]);
  await fire(button("聊天设置"));
  await fire(flag("消息提示音"), "onChange");
  await fire(button("收起聊天与对局记录"));
  const emoticon = { ...msg("happy"), input: { type: "emoji", id: "E01" } } as const;
  await receive(emoticon);
  await receive({ ...msg("mine"), seat: 0, senderKey: selfSenderKey });
  expect(tone).not.toHaveBeenCalled();
  await receive(msg("second"));
  expect(tone).toHaveBeenCalledTimes(1);
  await fire(named("social-launch")[0]);
  await fire(button("聊天设置"));
  await fire(flag("表情音效"), "onChange");
  await fire(button("收起聊天与对局记录"));
  await receive({ ...emoticon, id: "happy-2" });
  expect(tone).toHaveBeenCalledTimes(2);
  expect(tone.mock.calls[0]?.[0]).not.toEqual(tone.mock.calls[1]?.[0]);
  muted.value = true;
  await receive(msg("silent"));
  muted.value = false;
  urgent.value = true;
  await receive({ ...emoticon, id: "urgent" });
  expect(tone).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it("表情按需显示，Escape 先收选择再收抽屉，收起后移除键盘监听", async () => {
  await expand();
  const drawer = named("social-drawer")[0];
  const pane = named("social-pane")[0];
  const press = { key: "Escape", preventDefault: vi.fn(), stopPropagation: vi.fn() };
  expect(named("social-emoji")).toHaveLength(0);
  await fire(button("表情"));
  await vi.waitFor(() => expect(named("social-emoji")).toHaveLength(16));
  expect(named("social-emoji")[0]?.props["aria-label"]).toBe("开心");
  const icons = named("social-emoji");
  expect(icons.every((n) => n.tag === "img" && n.props["data-temporary"] === "true")).toBe(true);
  expect(new Set(icons.map((n) => n.props.src)).size).toBe(16);
  expect(icons.every((n) => !String(n.props.src).startsWith("http"))).toBe(true);
  await fire(drawer, "onKeydown", press);
  expect(named("social-picker")).toHaveLength(0);
  expect(named("social-pane")).toHaveLength(1);
  await fire(drawer, "onKeydown", press);
  expect(named("social-pane")).toHaveLength(0);
  expect(press.stopPropagation).toHaveBeenCalledTimes(2);
  expect(press.preventDefault).toHaveBeenCalledTimes(2);
  expect(named("social-launch")[0]?.focus).toHaveBeenCalledTimes(1);
  pane?.style.setProperty.mockClear();
  keyboard.dispatchEvent(new Event("resize"));
  expect(pane?.style.setProperty).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("跨阶段清草稿，同文短语只显示一次，超长粘贴不被截成可发送文本", async () => {
  await expand();
  await type("好".repeat(10000));
  expect(root.content).toContain("内容过长");
  expect(button("发送")?.props.disabled).toBe(true);
  await show({ ...base, context: { ...context, game: "fog", phase: "playing" } });
  expect(named("social-compose")).toHaveLength(0);
  await show({ ...base, context: { ...context, game: "fog", phase: "finished" } });
  expect(all().find((n) => n.tag === "textarea")?.value).toBe("");
  await fire(button("快捷语"));
  expect(all().filter((n) => n.tag === "button" && n.content === "真有你的！")).toHaveLength(1);
  expect(send).not.toHaveBeenCalled();
});

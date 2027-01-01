import type { RoomSocialMessage } from "@odysseia/core/room-social";
import { afterEach, expect, it, vi } from "vitest";
import { loadSettings, saveSettings, visibleMessages } from "../src/social/settings.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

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
  blocked: [],
};
const firstUser = "ab".repeat(32);
const nextUser = "cd".repeat(32);
const muted = {
  ...defaults,
  chat: false,
  emojiSound: true,
  reduceMotion: true,
  blocked: ["g".repeat(43)],
};

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}

it("旧版缺少本人房内键时屏蔽限本标签当前受众，不向跨房偏好写入屏蔽键", () => {
  const localStorage = memory();
  vi.stubGlobal("window", { localStorage, sessionStorage: memory() });
  expect(saveSettings(firstUser, "first", muted)).toBe(true);
  expect(loadSettings(firstUser, "first")).toEqual(muted);
  expect(loadSettings(firstUser, "second")).toEqual({ ...muted, blocked: [] });
  expect(loadSettings(nextUser, "first")).toEqual(defaults);
  const persisted = JSON.parse([...localStorage.data.values()][0] ?? "{}");
  expect(persisted).toMatchObject({ chat: false, emojiSound: true, reduceMotion: true });
  expect(persisted).not.toHaveProperty("blocked");
  expect(saveSettings(firstUser, "first", defaults)).toBe(true);
  expect(loadSettings(firstUser, "first")).toEqual(defaults);
});

it("旧帧的临时存储也只接受匿名发言键，不把姓名或账号存入浏览器", () => {
  const sessionStorage = memory();
  vi.stubGlobal("window", { localStorage: memory(), sessionStorage });
  const blocked = ["原始账号", "123456789012345678", ...muted.blocked];
  saveSettings(firstUser, "first", { ...defaults, blocked });
  expect(loadSettings(firstUser, "first").blocked).toEqual(muted.blocked);
  expect(JSON.stringify([...sessionStorage.data])).not.toMatch(/原始账号|123456789012345678/);
});

it("同房屏蔽跨标签和登录恢复，不继承他人或异房记录，取消时删除房内键", () => {
  const localStorage = memory();
  vi.stubGlobal("window", { localStorage, sessionStorage: memory() });
  const self = "m".repeat(43);
  const peer = "p".repeat(43);
  const state = { ...defaults, blocked: [peer] };
  expect(saveSettings(firstUser, "旧受众", state, self)).toBe(true);
  vi.stubGlobal("window", { localStorage, sessionStorage: memory() });
  expect(loadSettings(firstUser, "新受众", self)).toEqual(state);
  expect(loadSettings(firstUser, "旧受众", "n".repeat(43))).toEqual(defaults);
  expect(loadSettings(nextUser, "旧受众", self)).toEqual(defaults);
  expect(loadSettings(firstUser, "旧受众")).toEqual(defaults);
  const persisted = () => JSON.stringify([...localStorage.data]);
  expect(persisted()).not.toContain("旧受众");
  expect(saveSettings(firstUser, "新受众", defaults, self)).toBe(true);
  expect(persisted()).not.toContain(self);
  expect(persisted()).not.toContain(peer);
  expect(loadSettings(firstUser, "再登录", self)).toEqual(defaults);
});

it("本机屏蔽仅存匿名键，按最近修改保留 32 个房间及每房 100 名，损坏偏好不影响读取", () => {
  const localStorage = memory();
  vi.stubGlobal("window", { localStorage, sessionStorage: memory() });
  const room = (i: number) => String(i).padStart(43, "x");
  const keys = Array.from({ length: 101 }, (_, i) => String(i).padStart(43, "y"));
  const many = { ...defaults, blocked: [...keys, "原始昵称", "123456789012345678", room(0)] };
  for (let i = 0; i < 32; i++)
    saveSettings(firstUser, "临时", { ...defaults, blocked: keys.slice(0, 1) }, room(i));
  saveSettings(firstUser, "临时", many, room(0));
  saveSettings(firstUser, "临时", { ...defaults, blocked: keys.slice(1, 2) }, room(32));
  localStorage.setItem(`odysseia.social.v2.${firstUser}`, "{");
  expect(loadSettings(firstUser, "登录", room(0)).blocked).toEqual(keys.slice(1));
  expect(loadSettings(firstUser, "登录", room(1)).blocked).toEqual([]);
  expect(loadSettings(firstUser, "登录", room(2)).blocked).toEqual(keys.slice(0, 1));
  expect(loadSettings(firstUser, "登录", room(32)).blocked).toEqual(keys.slice(1, 2));
  expect(JSON.stringify([...localStorage.data])).not.toMatch(/原始昵称|123456789012345678|临时/);
});

it("无命名空间、拒绝本地存储或损坏内容均不阻断牌桌", () => {
  const read = vi.fn(() => "{");
  const store = {
    getItem: read,
    setItem() {
      throw Error("禁用");
    },
  };
  vi.stubGlobal("window", { localStorage: store, sessionStorage: store });
  expect(saveSettings(undefined, "first", muted)).toBe(false);
  expect(loadSettings(undefined, "first")).toEqual(defaults);
  expect(read).not.toHaveBeenCalled();
  for (const key of ["玩家昵称", "244434343434343", "AB".repeat(32)]) {
    expect(loadSettings(key, "first")).toEqual(defaults);
    expect(saveSettings(key, "first", muted)).toBe(false);
  }
  expect(read).not.toHaveBeenCalled();
  expect(loadSettings(firstUser, "first")).toEqual(defaults);
  expect(saveSettings(firstUser, "first", muted)).toBe(false);
});

it("旧版双开关迁移保留关闭选择，拒绝从本机数据导入多余的玩家字段", () => {
  const localStorage = {
    getItem: (k: string) =>
      k === `odysseia.social.v1.${firstUser}`
        ? JSON.stringify({ chat: false, interactions: false, extra: "无关字段" })
        : null,
  };
  vi.stubGlobal("window", { localStorage });
  expect(loadSettings(firstUser, "room")).toEqual({
    ...defaults,
    chat: false,
    phrases: false,
    playerEmoji: false,
    systemEmoji: false,
  });
});

it("同名玩家、席位复用、重复推送按房内键和消息号处理，过滤不改原投影", () => {
  const first: RoomSocialMessage = {
    id: "one",
    nick: "同名",
    at: 20,
    seat: 1,
    owner: false,
    avatar: null,
    senderKey: "one",
    input: { type: "emoji", id: "E03" },
  };
  const second: RoomSocialMessage = {
    ...first,
    id: "two",
    senderKey: "two",
    input: { type: "text", text: "你好" },
  };
  const list = Object.freeze([first, second, first]);
  expect(visibleMessages(list, { ...defaults, blocked: ["one"] })).toEqual([second]);
  expect(visibleMessages(list, { ...defaults, chat: false })).toEqual([first]);
  expect(visibleMessages(list, { ...defaults, playerEmoji: false })).toEqual([second]);
  expect(visibleMessages(list, { ...defaults, display: false })).toEqual([]);
  expect(visibleMessages(list, { ...defaults, quiet: true })).toEqual([]);
  const fixed: RoomSocialMessage = { ...second, id: "three", input: { type: "phrase", id: "P01" } };
  expect(visibleMessages([...list, fixed], { ...defaults, phrases: false })).toEqual([
    first,
    second,
  ]);
  expect(visibleMessages(list, defaults)).toEqual([first, second]);
  expect(list).toEqual([first, second, first]);
});

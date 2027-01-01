import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  chargeCooldown,
  cooldownMinutes,
  cooldownUntil,
  emptyAccess,
  gameOpen,
  isGameAccess,
  mysteryGames,
  setCooldown,
  setGameOpen,
  tableGames,
} from "../src/mystery/access.js";
import { tablePolicy } from "../src/mystery/access-file.js";

const here = { channelId: "10", parentId: "20", excluded: false, tableAllowed: false };
const there = { ...here, channelId: "11" };
const parent = { channelId: "20", excluded: false, tableAllowed: true };
it("全服默认冷却可由本帖覆盖，全服单款禁用优先于本帖及父级", () => {
  const state = emptyAccess();
  const guild = { ...parent, guildId: "30", channelId: "30" };
  const post = { ...here, guildId: "30", tableAllowed: true };
  expect(setCooldown(state, guild, "manager", "mystery", 90)).toBe(true);
  expect(cooldownMinutes(state, post, "duel")).toBe(90);
  expect(setCooldown(state, post, "owner", "duel", 0)).toBe(true);
  expect(cooldownMinutes(state, post, "duel")).toBe(0);
  expect(cooldownMinutes(state, post, "pressure")).toBe(90);
  expect(setGameOpen(state, guild, "manager", "mystery", true)).toBe(true);
  expect(gameOpen(state, post, "devil")).toBe(true);
  expect(setGameOpen(state, post, "owner", "mystery", false)).toBe(true);
  expect(gameOpen(state, post, "devil")).toBe(false);
  expect(gameOpen(state, { ...there, guildId: "30" }, "devil")).toBe(true);
  expect(gameOpen(state, { ...there, guildId: "30" }, "x1")).toBe(false);
  setGameOpen(state, post, "owner", "mystery", true);
  for (const key of ["x1", "duel"] as const) {
    expect(gameOpen(state, post, key)).toBe(true);
    expect(setGameOpen(state, guild, "manager", key, false)).toBe(true);
    expect(setGameOpen(state, post, "owner", key, true)).toBe(false);
    expect(gameOpen(state, post, key)).toBe(false);
    expect(setGameOpen(state, guild, "manager", key, null)).toBe(true);
    expect(gameOpen(state, post, key)).toBe(true);
  }
});
it("两大类初始分离，桌游沿用区域授权且只能收窄，未授权帖不能自行继承", () => {
  const state = emptyAccess();
  for (const game of [...mysteryGames, ...tableGames])
    expect(gameOpen(state, here, game)).toBe(false);
  for (const game of tableGames) expect(gameOpen(state, parent, game)).toBe(true);
  expect(setGameOpen(state, here, "member", "mystery", true)).toBe(false);
  expect(setGameOpen(state, parent, "owner", "mystery", true)).toBe(false);
  expect(setGameOpen(state, here, "owner", "mystery", true)).toBe(true);
  expect(gameOpen(state, here, "duel")).toBe(true);
  expect(gameOpen(state, there, "duel")).toBe(false);
  expect(gameOpen(state, here, "x1")).toBe(false);
  expect(setGameOpen(state, here, "owner", "duel", false)).toBe(true);
  expect(setGameOpen(state, here, "owner", "mystery", false)).toBe(true);
  expect(gameOpen(state, here, "name")).toBe(false);
  expect(setGameOpen(state, here, "owner", "mystery", true)).toBe(true);
  const reload = JSON.parse(JSON.stringify(state));
  expect(isGameAccess(reload)).toBe(true);
  expect(gameOpen(reload, here, "name")).toBe(true);
  expect(gameOpen(reload, here, "duel")).toBe(false);
});
it("父级管理禁止优先，本级单款及整类均不可覆盖，移除禁止后恢复原值", () => {
  const state = emptyAccess();
  setGameOpen(state, here, "owner", "mystery", true);
  for (const target of ["mystery", "pressure"] as const) {
    expect(setGameOpen(state, parent, "manager", target, false)).toBe(true);
    expect(setGameOpen(state, here, "owner", "pressure", true)).toBe(false);
    expect(gameOpen(state, here, "pressure")).toBe(false);
    expect(setGameOpen(state, parent, "manager", target, null)).toBe(true);
    expect(gameOpen(state, here, "pressure")).toBe(true);
  }
  expect(gameOpen(state, { ...here, excluded: true }, "pressure")).toBe(false);
  expect(setGameOpen(state, { ...here, excluded: true }, "owner", "name", true)).toBe(false);
});
it("冷却按发起人及游戏全服计时，跨帖或改下限不追溯，过期后才可重复写", () => {
  const state = emptyAccess();
  expect(cooldownMinutes(state, here, "duel")).toBe(15);
  expect(chargeCooldown(state, here, "30", "duel", 100)).toBe(true);
  expect(setCooldown(state, there, "owner", "mystery", 0)).toBe(true);
  expect(chargeCooldown(state, there, "30", "duel", 101)).toBe(false);
  expect(cooldownUntil(state, "30", "duel", 101)).toBe(900100);
  expect(cooldownUntil(state, "31", "duel", 101)).toBe(0);
  expect(cooldownUntil(state, "30", "devil", 101)).toBe(0);
  expect(isGameAccess(state)).toBe(true);
  expect(chargeCooldown(state, there, "30", "duel", 900100)).toBe(true);
  expect(state.cooldowns).toEqual({});
});
it("分钟只接受零至一天的整数；重置单款后回落本帖，重置本帖后回落父级", () => {
  const state = emptyAccess();
  expect(setCooldown(state, here, "member", "name", 0)).toBe(false);
  for (const minutes of [-1, 0.1, 1441, Number.NaN, Infinity])
    expect(setCooldown(state, here, "owner", "name", minutes)).toBe(false);
  setCooldown(state, parent, "manager", "name", 2);
  setCooldown(state, here, "owner", "mystery", 0);
  setCooldown(state, here, "owner", "name", 1440);
  expect(cooldownMinutes(state, here, "name")).toBe(1440);
  expect(cooldownMinutes(state, here, "mute")).toBe(0);
  setCooldown(state, here, "owner", "name", null);
  expect(cooldownMinutes(state, here, "name")).toBe(0);
  setCooldown(state, here, "owner", "mystery", null);
  expect(cooldownMinutes(state, here, "name")).toBe(2);
});
it("服务端重读单款控制，缺失新文件沿用旧版，故障不越权，原区排除始终生效", async () => {
  const root = await mkdtemp(join(tmpdir(), "bot-access-"));
  const path = join(root, "game-access.json");
  try {
    const allowed = tablePolicy(root, (id) => id === "10");
    expect(allowed("10", "20", "x1")).toBe(true);
    const state = emptyAccess();
    setGameOpen(state, parent, "manager", "x1", false);
    setGameOpen(state, here, "owner", "fh5", false);
    await writeFile(path, JSON.stringify(state));
    expect(allowed("10", "20", "x1")).toBe(false);
    expect(allowed("10", "20", "fh5")).toBe(false);
    expect(allowed("10", "20", "fh8")).toBe(false);
    expect(state.areas["10"]?.owner).toEqual({ fh5: false, fh8: false });
    setGameOpen(state, here, "owner", "fh8", null);
    await writeFile(path, JSON.stringify(state));
    expect(allowed("10", "20", "fh5")).toBe(true);
    expect(allowed("10", "20", "fh8")).toBe(true);
    expect(allowed("11", "20", "fh8")).toBe(false);
    expect(allowed("10", "20", "name")).toBe(false);
    for (const invalid of [
      "{",
      "null",
      "{}",
      JSON.stringify({ ...state, areas: { 10: { owner: { x1: 1 } } } }),
    ]) {
      await writeFile(path, invalid);
      expect(allowed("10", "20", "x1")).toBe(false);
    }
  } finally {
    await unlink(path);
    await rmdir(root);
  }
});

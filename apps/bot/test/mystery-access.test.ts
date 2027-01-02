import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { accessArea, areaAllowed } from "../src/access.js";
import {
  banSource,
  chargeCooldown,
  cooldownMinutes,
  cooldownUntil,
  emptyAccess,
  gameOpen,
  isGameAccess,
  localBan,
  mysteryGames,
  ordinaryOpen,
  setBan,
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
  expect(gameOpen(state, post, "devil")).toBe(false);
  expect(setGameOpen(state, post, "owner", "mystery", false)).toBe(true);
  expect(gameOpen(state, post, "devil")).toBe(false);
  expect(gameOpen(state, { ...there, guildId: "30" }, "devil")).toBe(false);
  expect(gameOpen(state, { ...there, guildId: "30" }, "x1")).toBe(false);
  setGameOpen(state, post, "owner", "mystery", true);
  for (const key of ["x1", "duel"] as const) {
    expect(gameOpen(state, post, key)).toBe(true);
    expect(setBan(state, guild, key, true)).toBe(true);
    expect(setGameOpen(state, post, "owner", key, true)).toBe(false);
    expect(gameOpen(state, post, key)).toBe(false);
    expect(setBan(state, guild, key, false)).toBe(true);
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
    expect(setBan(state, parent, target, true)).toBe(true);
    expect(setGameOpen(state, here, "owner", "pressure", true)).toBe(false);
    expect(gameOpen(state, here, "pressure")).toBe(false);
    expect(setBan(state, parent, target, false)).toBe(true);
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
it("分钟只接受零至一天的整数；重置单款后回落本帖，重置本帖后回落全服默认值，父级分钟不下传", () => {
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
  expect(cooldownMinutes(state, here, "name")).toBe(15);
});
it("服务端重读单款控制，缺失新文件沿用旧版，故障不越权，原区排除始终生效", async () => {
  const root = await mkdtemp(join(tmpdir(), "bot-access-"));
  const path = join(root, "game-access.json");
  try {
    const allowed = tablePolicy(root, (id) => id === "10");
    expect(allowed("10", "20", "x1")).toBe(true);
    const state = emptyAccess();
    setBan(state, parent, "x1", true);
    setGameOpen(state, here, "owner", "fh5", false);
    await writeFile(path, JSON.stringify(state));
    expect(allowed("10", "20", "x1")).toBe(false);
    expect(allowed("10", "20", "fh5")).toBe(false);
    expect(allowed("10", "20", "fh8")).toBe(false);
    expect(state.areas["10"]?.owner).toMatchObject({ fh5: false, fh8: false });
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

it("同服各区域独立，父区普通开关不阻碍本帖开启，开启单款无额外开关", () => {
  const state = emptyAccess();
  for (const game of mysteryGames)
    expect(setGameOpen(state, parent, "manager", game, game === "name" || game === "mute")).toBe(
      true,
    );
  expect(mysteryGames.filter((k) => gameOpen(state, parent, k))).toEqual(["mute", "name"]);
  expect(mysteryGames.filter((k) => gameOpen(state, here, k))).toEqual([]);
  expect(setGameOpen(state, here, "owner", "duel", true)).toBe(true);
  expect(mysteryGames.filter((k) => gameOpen(state, here, k))).toEqual(["duel"]);
  expect(setGameOpen(state, parent, "manager", "mystery", false)).toBe(true);
  expect(gameOpen(state, here, "duel")).toBe(true);
  expect(gameOpen(state, there, "duel")).toBe(false);
  expect(setGameOpen(state, here, "owner", "duel", false)).toBe(true);
  expect(gameOpen(state, here, "mystery")).toBe(false);
});

it("禁止仅增加限制，按级别解除，整组禁用存档可单项解禁", () => {
  const state = emptyAccess();
  const post = { ...here, guildId: "30", tableAllowed: true };
  const guild = { ...parent, guildId: "30", channelId: "30" };
  setGameOpen(state, post, "owner", "duel", true);
  setBan(state, parent, "mystery", true);
  setBan(state, guild, "duel", true);
  setBan(state, post, "duel", true);
  expect(banSource(state, post, "duel")).toBe("30");
  expect(ordinaryOpen(state, post, "duel")).toBe(true);
  expect(gameOpen(state, post, "duel")).toBe(false);
  const saved = JSON.parse(JSON.stringify(state));
  expect(isGameAccess(saved)).toBe(true);
  setBan(saved, guild, "duel", false);
  expect(banSource(saved, post, "duel")).toBe("20");
  setBan(saved, parent, "duel", false);
  expect(localBan(saved, parent.channelId, "duel")).toBe(false);
  expect(localBan(saved, parent.channelId, "name")).toBe(true);
  expect(banSource(saved, post, "duel")).toBe("10");
  setBan(saved, post, "duel", false);
  expect(gameOpen(saved, post, "duel")).toBe(true);
  expect(gameOpen(saved, there, "duel")).toBe(false);
  for (const game of tableGames) setBan(saved, parent, game, true);
  expect(localBan(JSON.parse(JSON.stringify(saved)), parent.channelId, "fh8")).toBe(true);
  setBan(saved, parent, "fh5", false);
  expect(gameOpen(saved, post, "fh8")).toBe(true);
  expect(gameOpen(saved, post, "m2")).toBe(false);
});

it("旧管理员整组多选反选不是下级禁令，首次编辑保留普通选择和稀疏限制", () => {
  const state = emptyAccess();
  state.areas["20"] = {
    manager: {
      mystery: true,
      mute: true,
      name: true,
      duel: false,
      devil: false,
      pressure: false,
      x1: false,
    },
  };
  expect(mysteryGames.filter((k) => gameOpen(state, parent, k))).toEqual(["mute", "name"]);
  expect(banSource(state, here, "devil")).toBeUndefined();
  expect(setGameOpen(state, here, "owner", "devil", true)).toBe(true);
  expect(gameOpen(state, here, "devil")).toBe(true);
  expect(gameOpen(state, here, "name")).toBe(false);
  expect(banSource(state, here, "x1")).toBe("20");
  setBan(state, parent, "pressure", true);
  expect(mysteryGames.filter((k) => gameOpen(state, parent, k))).toEqual(["mute", "name"]);
  expect(localBan(state, "20", "pressure")).toBe(true);
  setBan(state, parent, "pressure", false);
  expect(gameOpen(state, parent, "pressure")).toBe(false);
  expect(gameOpen(state, here, "devil")).toBe(true);
  expect(localBan(state, "20", "x1")).toBe(true);
});

it("两服独立保存开关、强禁、默认分钟及发起人冷却", () => {
  const a = emptyAccess(),
    b = emptyAccess();
  const main = { ...here, guildId: "30" },
    card = { ...here, guildId: "31" };
  setGameOpen(a, main, "owner", "duel", true);
  setBan(b, card, "duel", true);
  setCooldown(a, { ...parent, channelId: "30" }, "manager", "mystery", 30);
  chargeCooldown(a, main, "41", "duel", 100);
  expect(cooldownUntil(a, "41", "duel", 100)).toBe(1800100);
  expect(cooldownUntil(b, "41", "duel", 100)).toBe(0);
  expect(cooldownMinutes(b, card, "duel")).toBe(15);
  expect(gameOpen(a, main, "duel")).toBe(true);
  expect(gameOpen(b, card, "duel")).toBe(false);
  expect(ordinaryOpen(b, card, "duel")).toBe(false);
});

it("旧全服多选仅勾选前两项时，不产生全服禁令也不默认开启任何区域", () => {
  const state = emptyAccess();
  state.areas["30"] = {
    manager: { devil: false, duel: false, mute: true, name: true, pressure: false },
  };
  state.areas["20"] = { manager: { table: false } };
  const post = { ...here, guildId: "30", tableAllowed: true };
  const guild = { ...parent, guildId: "30", channelId: "30" };
  for (const key of mysteryGames) {
    expect(banSource(state, post, key)).toBeUndefined();
    expect(gameOpen(state, post, key)).toBe(false);
  }
  expect(setGameOpen(state, post, "owner", "duel", true)).toBe(true);
  expect(gameOpen(state, post, "duel")).toBe(true);
  expect(gameOpen(state, post, "x1")).toBe(false);
  setBan(state, guild, "duel", true);
  expect(gameOpen(state, post, "duel")).toBe(false);
  setBan(state, guild, "duel", false);
  expect(gameOpen(state, post, "duel")).toBe(true);
  expect(gameOpen(state, post, "pressure")).toBe(false);
});

it("Discord 与网页区域快照一致，普通授权不向子级传递，父级强禁、全服强禁分开解除", async () => {
  const root = await mkdtemp(join(tmpdir(), "bot-policy-"));
  const file = join(root, "game-access.json");
  const state = emptyAccess();
  const rules = {
    guildId: "30",
    allowedIds: [],
    excludedIds: [],
    forumIds: ["20"],
    textIds: ["21"],
    ownerIds: ["10", "11"],
  };
  const web = tablePolicy(
    root,
    (id, parent) => areaAllowed(rules, parent ? [id, parent] : [id]),
    rules.guildId,
  );
  const post = accessArea(rules, "10", "20");
  const thread = accessArea(rules, "11", "21");
  const forum = accessArea(rules, "20"),
    guild = accessArea(rules, "30");
  const check = async () => {
    await writeFile(file, JSON.stringify(state));
    for (const area of [
      forum,
      post,
      thread,
      accessArea(rules, "12", "20"),
      accessArea(rules, "13", "21"),
    ]) {
      expect(web.gamesFor(area.channelId, area.parentId)).toEqual(
        tableGames.filter((key) => gameOpen(state, area, key)),
      );
    }
  };
  try {
    setGameOpen(state, forum, "manager", "table", false);
    setGameOpen(state, post, "owner", "m1", false);
    await check();
    expect(web.gamesFor("20")).toEqual([]);
    expect(web("10", "20", "x1")).toBe(true);
    expect(web("10", "20", "m1")).toBe(false);
    expect(web.gamesFor("11", "21")).toEqual(tableGames);
    expect(web.gamesFor("12", "20")).toEqual([]);
    expect(web.gamesFor("13", "21")).toEqual([]);
    setBan(state, forum, "x1", true);
    setBan(state, guild, "fh5", true);
    await check();
    expect(web("10", "20", "x1")).toBe(false);
    expect(web("11", "21", "x1")).toBe(true);
    expect(web("11", "21", "fh8")).toBe(false);
    setBan(state, forum, "x1", false);
    await check();
    expect(web("10", "20", "fh5")).toBe(false);
    expect(web("10", "20", "x1")).toBe(true);
    setBan(state, guild, "fh8", false);
    await check();
    expect(web("10", "20", "fh5")).toBe(true);
    expect(web("10", "20", "m1")).toBe(false);
    expect(web("12", "20", "fh8")).toBe(false);
  } finally {
    await unlink(file);
    await rmdir(root);
  }
});
it("从未开桌的帖子首次仅勾选一款，其他被隐藏的桌游解禁时不得自动打开", () => {
  const state = emptyAccess();
  setBan(state, parent, "x1", true);
  setGameOpen(state, here, "owner", "d1", true);
  const authorized = { ...here, tableAllowed: true };
  expect(tableGames.filter((k) => gameOpen(state, authorized, k))).toEqual(["d1"]);
  setBan(state, parent, "x1", false);
  expect(tableGames.filter((k) => gameOpen(state, authorized, k))).toEqual(["d1"]);
  setBan(state, parent, "d1", true);
  for (const game of tableGames)
    if (!banSource(state, authorized, game)) setGameOpen(state, authorized, "owner", game, false);
  setBan(state, parent, "d1", false);
  expect(tableGames.filter((k) => gameOpen(state, authorized, k))).toEqual(["d1"]);
});

it("旧六款完整多选只影响论坛，未选项不成为帖子禁令", () => {
  const state = emptyAccess();
  const post = { ...here, tableAllowed: true };
  for (const chosen of [true, false]) {
    state.areas["20"] = {
      manager: { x1: chosen, d1: chosen, m1: false, m2: false, fuse: false, fog: false },
    };
    expect(gameOpen(state, parent, "x1")).toBe(chosen);
    expect(gameOpen(state, parent, "m1")).toBe(false);
    expect(banSource(state, post, "m1")).toBeUndefined();
    expect(gameOpen(state, post, "m1")).toBe(true);
    setBan(state, parent, "m1", true);
    expect(gameOpen(state, post, "m1")).toBe(false);
    setBan(state, parent, "m1", false);
    expect(gameOpen(state, post, "m1")).toBe(true);
    expect(gameOpen(state, parent, "m1")).toBe(false);
  }
});
it("新配置仅强禁前六款时，重读及逐项解禁均不误判为旧多选，保留三国原选择", () => {
  const state = emptyAccess();
  const post = { ...here, tableAllowed: true };
  setGameOpen(state, parent, "manager", "fh5", false);
  setBan(state, parent, "table", true);
  setBan(state, parent, "fh5", false);
  const saved = JSON.parse(JSON.stringify(state));
  expect(isGameAccess(saved)).toBe(true);
  expect(tableGames.filter((k) => gameOpen(saved, post, k))).toEqual(["fh5", "fh8"]);
  expect(gameOpen(saved, parent, "fh5")).toBe(false);
  setBan(saved, parent, "x1", false);
  expect(tableGames.filter((k) => gameOpen(saved, post, k))).toEqual(["x1", "fh5", "fh8"]);
  expect(gameOpen(saved, parent, "fh8")).toBe(false);
});

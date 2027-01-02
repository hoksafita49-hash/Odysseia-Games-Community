import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { areaStore } from "../src/area-store.js";
import { Declined, MessageNotFound, type Rest, record } from "../src/discord-rest.js";
import { mystery } from "../src/mystery/runtime.js";
import { openStore } from "../src/mystery/store.js";

import { managementAction } from "./management-action.js";

const clean: (() => void)[] = [];
afterEach(() => {
  for (const f of clean.splice(0)) f();
  vi.useRealTimers();
});
function setup() {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "og-mini-"));
  const auth = { developerId: "19", guildId: "20", managerRoleIds: ["22"], playerRoleIds: ["23"] };
  let seq = 100;
  const publicCards = new Map<string, Record<string, unknown>>();
  const effects: Record<string, unknown>[] = [];
  const members: Record<string, Record<string, unknown>> = {};
  const alerts: string[][] = [];
  const callbacks: unknown[] = [];
  let last: Record<string, unknown> = {};
  let blocked = false;
  let fault = "";
  const rest: Rest = async (method, path, body) => {
    const b = record(body) ? body : {};
    if (path.startsWith("/interactions/")) {
      callbacks.push(b);
      if (b.type === 5) expect(b.data).toEqual({ flags: 64 });
      last = b;
      return;
    }
    if (path.startsWith("/webhooks/")) {
      last = b;
      return;
    }
    const u = path.split("/").at(-1) ?? "";
    if (path.includes("/permissions/member/")) return { permissions: "1024" };
    if (path.includes("/members/")) {
      members[u] ??= { nick: "原名", user: { id: u }, roles: ["23"] };
      const row = members[u];
      if (method === "PATCH") {
        if (fault === "before") throw Error();
        if (blocked) throw new Declined();
        effects.push({ ...b, userId: u });
        Object.assign(row, b);
        if (fault === "lost") {
          fault = "lostGet";
          throw Error();
        }
        if (fault === "after") throw Error();
      }
      if (fault === "lostGet") {
        fault = "";
        throw Error();
      }
      return row;
    }
    if (method === "GET" && path.includes("/messages/")) return publicCards.get(u);
    if (method === "GET" && path === "/guilds/20") return { id: "20", name: "主服" };
    if (method === "GET" && path.startsWith("/channels/"))
      return {
        id: u,
        name: "讨论",
        guild_id: "20",
        ...(u === "31" ? { type: 0 } : { type: 11, owner_id: "41", parent_id: "31" }),
      };
    if (path.includes("/messages")) {
      const id = method === "POST" ? String(++seq) : u;
      if (method !== "POST" && !publicCards.has(id)) throw new MessageNotFound();
      if (method === "DELETE") {
        expect(publicCards.get(id)?.author).toEqual({ id: "10" });
        publicCards.delete(id);
        return;
      }
      if (record(b.allowed_mentions) && Array.isArray(b.allowed_mentions.users))
        alerts.push(b.allowed_mentions.users);
      const card = {
        ...publicCards.get(id),
        ...b,
        id,
        channel_id: path.split("/")[2],
        author: { id: "10" },
      };
      publicCards.set(id, card);
      return card;
    }
    throw Error("非预期请求");
  };
  const areas = {
    read: async () => ({ guildId: "20", allowedIds: [], excludedIds: [] }),
  } as unknown as ReturnType<typeof areaStore>;
  let stop = new AbortController();
  const boot = () =>
    mystery(dir, "10", auth, areas, rest, stop.signal, undefined, async () => "未触发", ["x1"]);
  let route = boot();
  clean.push(() => {
    stop.abort();
    rmSync(dir, { recursive: true, force: true });
  });
  function restart() {
    stop.abort();
    stop = new AbortController();
    route = boot();
  }
  const state = () => openStore(dir, "10", "20");
  async function fire(
    actor: string,
    type: number,
    data: Record<string, unknown>,
    channel = "30",
    message?: unknown,
    id = String(++seq),
  ) {
    const member = {
      permissions: "1024",
      roles: actor === "45" ? [] : actor === "42" ? ["22", "23"] : ["23"],
    };
    await route({
      id,
      token: "synthetic",
      channel,
      actor,
      member,
      event: {
        type,
        channel: { id: channel, type: 11, parent_id: "31" },
        message,
        app_permissions: "1099645845504",
      },
      data,
    });
    return String(last.content);
  }
  function slash(
    actor: string,
    name: string,
    values: Record<string, string | number> = {},
    parent = "神秘小游戏",
    channel = "30",
    id?: string,
  ) {
    return fire(
      actor,
      2,
      {
        name: parent,
        type: 1,
        options: [
          {
            type: 1,
            name,
            options: Object.entries(values).map(([k, value]) => ({
              name: k,
              value,
              type: typeof value === "number" ? 4 : k === "成员" || k === "对手" ? 6 : 3,
            })),
          },
        ],
      },
      channel,
      undefined,
      id,
    );
  }

  function menu(actor: string, channel = "30") {
    return managementAction(
      () => last,
      (type, data, message, id) => fire(actor, type, data, channel, message, id),
      channel,
    );
  }
  async function set(
    name: "开启" | "关闭" | "改名零冷却" | "仅关恶魔轮盘",
    actor = "41",
    channel = "30",
  ) {
    await fire(actor, 2, { type: 1, name: "游戏设置" }, channel);
    if (actor !== "41") return JSON.stringify(last);
    const choose = menu(actor, channel);
    if (name === "改名零冷却") {
      await choose("minutes", ["split"]);
      await choose("chooseCool", ["name"]);
      return choose("minutes", ["0"]);
    }
    const games = ["mute", "name", "duel", "devil", "pressure"];
    return choose(
      "mini",
      name === "关闭" ? [] : name === "仅关恶魔轮盘" ? games.filter((k) => k !== "devil") : games,
    );
  }
  async function addNames(actor: string, text: string) {
    await fire(actor, 2, { type: 1, name: "全服游戏管理" });
    if (actor !== "42") return JSON.stringify(last);
    const choose = menu(actor);
    await choose("nick");
    return choose("addNick", undefined, text);
  }
  function click(actor: string, action: string, c = "30") {
    const room = state().state.rooms[c];
    if (!room) throw Error("没有房间");
    return fire(
      actor,
      3,
      { component_type: 2, custom_id: "ms:" + room.id + ":" + room.revision + ":" + action },
      c,
      publicCards.get(room.messages.at(-1) ?? ""),
    );
  }
  return {
    slash,
    addNames,
    last: () => last,
    set,
    click,
    fire,
    state,
    publicCards,
    alerts,
    callbacks,
    effects,
    members,
    restart,
    fault: (v: string) => {
      fault = v;
    },
    block: (value: boolean) => {
      blocked = value;
    },
  };
}
it("查他人战绩仅原查询者能在私密消息内切换收藏、榜单及下拉选项", async () => {
  const f = setup();
  await f.set("开启");
  const subject = "43";
  const avatar = "a".repeat(32);
  await f.fire("41", 2, {
    name: "神秘小游戏",
    type: 1,
    options: [{ type: 1, name: "战绩", options: [{ type: 6, name: "成员", value: subject }] }],
    resolved: {
      users: { 43: { id: "43", username: "昵称之外" } },
      members: { 43: { nick: "懒大王", avatar } },
    },
  });
  const author = {
    name: "懒大王",
    icon_url: `https://cdn.discordapp.com/guilds/20/users/${subject}/avatars/${avatar}.png`,
  };
  expect(f.callbacks.at(-1)).toEqual({ type: 5, data: { flags: 64 } });
  expect(f.last()).toMatchObject({
    embeds: [{ author, title: "🏆 小游戏档案" }],
    allowed_mentions: { parse: [] },
  });
  const current = () => ({
    ...f.last(),
    id: "65",
    author: { id: "10" },
    channel_id: "30",
    flags: 64,
  });
  const album = { component_type: 2, custom_id: "mr:41:43:all:achievements:1" };
  const initial = current();
  await f.fire("41", 3, album, "30", initial);
  expect(f.callbacks.at(-1)).toEqual({ type: 6 });
  expect(f.last()).toMatchObject({
    embeds: [{ author, title: expect.stringContaining("收藏册") }],
  });
  for (const key of ["all:profile:1", "all:board:1", "pressure:board:1"]) {
    await f.fire("41", 3, { component_type: 2, custom_id: `mr:41:43:${key}` }, "30", current());
    expect(f.callbacks.at(-1)).toEqual({ type: 6 });
  }
  await f.fire(
    "41",
    3,
    { component_type: 3, custom_id: "mr:41:43:pressure:board:0", values: ["2"] },
    "30",
    current(),
  );
  expect(f.last()).toMatchObject({
    embeds: [{ author, title: expect.stringContaining("运气值榜") }],
    allowed_mentions: { parse: [] },
  });
  expect(await f.fire("43", 3, album, "30", initial)).toBe("此查询不可用。");
  expect(f.last()).toMatchObject({ embeds: [], components: [] });
  expect(await f.fire("41", 3, album, "30", { ...initial, flags: 0 })).toBe("此查询不可用。");
  await f.set("关闭");
  expect(await f.fire("41", 3, album, "30", initial)).toBe("此查询不可用。");
  expect(f.publicCards.size).toBe(0);
  expect(f.alerts).toEqual([]);
  expect(f.state().state.book.players).toEqual({});
});
it("单人自愿禁言只允许本人、5 至 60 分钟，回执成功后才扣冷却，单人结果保留", async () => {
  const f = setup();
  expect(await f.slash("41", "自刎归天")).toContain("未开放");
  expect(await f.set("开启", "43")).toContain("仅查看");
  expect(f.last().components).toEqual([]);
  expect(await f.set("开启")).toContain("已开放自刎归天");
  for (const n of [4, 5.5, 61]) await f.slash("41", "自刎归天", { 时间: n });
  expect(f.effects).toHaveLength(0);
  f.block(true);
  expect(await f.slash("41", "自刎归天")).toContain("未扣冷却");
  f.block(false);
  for (const [id, n] of [
    ["41", 5],
    ["42", 60],
    ["43", 13],
  ] as const) {
    const now = Date.now();
    expect(await f.slash(id, "自刎归天", n === 5 ? {} : { 时间: n })).toContain("成功");
    expect(f.effects.at(-1)).toEqual({
      userId: id,
      communication_disabled_until: new Date(now + n * 60000).toISOString(),
    });
    expect(JSON.stringify([...f.publicCards.values()].at(-1))).toContain(n + " 分钟");
  }
  await f.set("开启", "41", "32");
  f.restart();
  expect(await f.slash("42", "自刎归天", {}, "神秘小游戏", "32")).toContain("900 秒");
  expect(f.state().state.book.players).toEqual({});
  expect(f.publicCards.size).toBe(3);
});
it("共享昵称库批量去重、权限、跨频道冷却、重复回执及原名规避", async () => {
  const f = setup();
  await f.set("开启");
  const add = " 甲，乙，乙";
  expect(await f.addNames("41", add)).toContain("仅管理");
  expect(await f.addNames("42", add)).toContain("添加2");
  await f.set("改名零冷却");
  for (let i = 0; i < 2; i++) await f.slash("41", "取名字好麻烦", {}, "神秘小游戏", "30", "404");
  expect(f.effects).toHaveLength(1);
  await f.slash("41", "取名字好麻烦");
  expect(f.effects[0]?.nick).not.toBe(f.effects[1]?.nick);
  expect(f.state().state.locks).toEqual({});
});
it("定向死斗、私密第一拳及重启、旧消息、消息滚动、裁决只执行一次", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "死斗", { 对手: "43" });
  expect(await f.click("44", "join")).toContain("无法加入");
  expect(await f.click("43", "join")).toContain("开始");
  expect(f.alerts).toEqual([["41", "43"]]);
  expect(f.publicCards.size).toBe(1);
  const original = JSON.stringify([...f.publicCards.values()]);
  await f.click("41", "rock");
  f.restart();
  await f.click("41", "paper");
  expect(JSON.stringify([...f.publicCards.values()])).toBe(original);
  await f.click("43", "rock");
  for (const gesture of ["scissors", "scissors", "rock", "rock"]) {
    await f.click("41", gesture);
    await f.click("43", gesture === "rock" ? "scissors" : gesture);
    expect(f.publicCards.size).toBeLessThanOrEqual(3);
  }
  expect(f.publicCards.size).toBe(1);
  const r = f.state().state.rooms["30"];
  expect(r?.match?.winner).toBe("41");
  expect(await f.click("43", "silence")).toContain("仅本局胜者");
  f.restart();
  await f.click("41", "rename");
  expect(f.callbacks.at(-1)).toMatchObject({ type: 9 });
  const submit = {
    custom_id: "mn:" + r?.id + ":" + r?.revision,
    components: [{ components: [{ type: 4, custom_id: "nick", value: "新昵称" }] }],
  };
  await f.fire("41", 5, {
    ...submit,
    components: [{ components: [{ type: 4, custom_id: "nick", value: "原名" }] }],
  });
  expect(f.state().state.rooms["30"]?.renaming).toBe(true);
  await f.fire("41", 5, submit);
  await f.fire("41", 5, submit);
  expect(f.effects).toEqual([{ userId: "43", nick: "新昵称" }]);
  expect(f.publicCards.size).toBe(1);
  expect([...f.publicCards.values()][0]?.components).toEqual([]);
  expect(f.state().state.rooms).toEqual({});
  expect(f.alerts).toHaveLength(1);
  f.restart();
  const m = f.members["43"];
  if (!m) throw Error();
  m.nick = "手改";
  await vi.advanceTimersByTimeAsync(60010);
  expect(m.nick).toBe("新昵称");
  await vi.advanceTimersByTimeAsync(240010);
  expect(m.nick).toBe("原名");
  expect(f.state().state.book.players["41"]?.duel.renames).toBe(1);
  expect(Object.keys(f.state().access.cooldowns)).toEqual(["41:duel"]);
  expect(await f.slash("41", "战绩", { 成员: "43" })).toContain("43");
  expect(await f.slash("41", "排行榜")).toBeTruthy();
  expect(await f.slash("41", "统计")).toBeTruthy();
  expect(f.publicCards.size).toBe(1);
});
it("仅发起人本人能取消招募，开发者、管理组、帖主和其他参与者均不能代办", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("43", "加压轮盘");
  await f.click("44", "join");
  const initial = f.state().state.rooms["30"];
  for (const actor of ["19", "42", "41", "44"]) {
    expect(await f.click(actor, "cancel")).toContain("发起人");
    await f.slash(
      actor,
      "解散招募",
      { 类别: "神秘小游戏" },
      actor === "19" || actor === "42" ? "游戏管理" : "游戏设置",
    );
    expect(f.state().state.rooms["30"]).toEqual(initial);
  }
  expect(f.publicCards.size).toBe(1);
  await f.set("关闭");
  expect(await f.click("43", "cancel")).toContain("未计算冷却");
  expect(f.publicCards.size).toBe(0);
  expect(f.state().state.rooms).toEqual({});
  expect(f.state().access.cooldowns).toEqual({});
  expect(await f.slash("43", "加压轮盘")).toContain("未开放");
});

it("关闭单款后定向邀请仍可由受邀者拒绝，无关人员不得代拒绝或加入", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("43", "恶魔轮盘", { 对手: "44" });
  await f.set("仅关恶魔轮盘");
  expect(await f.slash("42", "恶魔轮盘")).toContain("未开放");
  f.restart();
  await f.click("41", "decline");
  await f.click("42", "join");
  expect(f.state().state.rooms["30"]?.players).toEqual(["43"]);
  expect(await f.click("44", "decline")).toContain("未计算冷却");
  expect(f.publicCards.size).toBe(0);
  expect(f.state().access.cooldowns).toEqual({});
});

it("关闭后原招募可继续报名、退出和到时开局，正式开局后发起人也不能取消", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("43", "加压轮盘");
  await f.click("44", "join");
  await f.set("关闭");
  f.restart();
  expect(await f.click("44", "leave")).toContain("退出招募");
  for (const id of ["41", "42"]) expect(await f.click(id, "join")).toContain("已加入");
  await vi.advanceTimersByTimeAsync(180020);
  const started = f.state().state.rooms["30"];
  expect(started?.match?.players).toHaveLength(3);
  expect(f.alerts).toEqual([["43", "41", "42"]]);
  expect(f.state().access.cooldowns["43:pressure"]).toBeGreaterThan(Date.now());
  await f.click("43", "cancel");
  expect(f.state().state.rooms["30"]).toEqual(started);
});

it("加压招募释放、资格、满六人开局、关闭不强制终止", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "加压轮盘");
  await f.click("43", "join");
  await vi.advanceTimersByTimeAsync(180020);
  expect(f.publicCards.size).toBe(0);
  expect(f.state().access.cooldowns).toEqual({});
  await f.slash("43", "加压轮盘");
  await f.set("关闭");
  expect(f.publicCards.size).toBe(1);
  expect(await f.click("45", "join")).toContain("玩家身份组");
  for (const id of ["41", "42", "44", "46", "47"]) await f.click(id, "join");
  expect(f.state().state.rooms["30"]?.match?.players).toHaveLength(6);
  expect(f.alerts).toHaveLength(1);
  await f.click("43", "cancel");
  expect(f.state().state.rooms["30"]?.match?.done).toBe(false);
  expect(await f.slash("47", "死斗")).toContain("尚未开放");
});
it("恶魔轮盘公开招募120秒，认输超时默认五分钟，权限失败不改变赛果", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "恶魔轮盘");
  await vi.advanceTimersByTimeAsync(61000);
  await f.click("43", "join");
  f.restart();
  await f.click("41", "surrender");
  await vi.advanceTimersByTimeAsync(60020);
  expect(f.effects[0]?.communication_disabled_until).toBe(
    new Date(Date.now() - 20 + 300000).toISOString(),
  );
  expect(f.state().state.book.players["43"]?.devil.wins).toBe(1);
  await f.slash("43", "恶魔轮盘");
  await f.click("44", "join");
  await f.click("44", "surrender");
  f.block(true);
  await f.click("43", "silence");
  expect(f.state().state.book.players["43"]?.devil.wins).toBe(2);
  expect(f.state().state.book.players["44"]?.devil.muted).toBe(0);
  expect(f.publicCards.size).toBe(2);
});

it("已删除的行动卡不会因超时自动产生处罚，有限恢复失败后释放", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "死斗");
  await f.click("43", "join");
  await f.click("41", "rock");
  await f.click("43", "scissors");
  await f.click("41", "rock");
  const id = f.state().state.rooms["30"]?.messages.at(-1);
  if (!id) throw Error();
  f.publicCards.delete(id);
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.state().state.rooms).toEqual({});
  expect(f.effects).toEqual([]);
  expect(f.state().state.book.players).toEqual({});
});

it("开局卡已确认但冷却写盘前重启，按开局快照补写一次", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "死斗");
  await f.click("43", "join");
  const { state, access, flush, policy } = f.state();
  const r = state.rooms["30"];
  if (!r) throw Error();
  const until = Date.now() + 420000;
  Object.assign(r, { openCharge: until });
  access.cooldowns = {};
  flush();
  policy();
  f.restart();
  f.restart();
  expect(f.state().access.cooldowns).toEqual({ "41:duel": until });
});

it("终局卡丢失时仍执行一次默认裁决并仅补一张结算卡", async () => {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "恶魔轮盘");
  await f.click("43", "join");
  await f.click("41", "surrender");
  f.publicCards.clear();
  f.restart();
  await vi.advanceTimersByTimeAsync(118000);
  expect(f.effects).toHaveLength(1);
  expect(f.publicCards.size).toBe(1);
  expect(f.state().state.rooms).toEqual({});
  expect(f.state().state.book.players["43"]?.devil.wins).toBe(1);
});

it("胜者裁决前保留双方占用，临时失败可在原期限重试，回执丢失先核实", async () => {
  const f = setup();
  await f.set("开启");
  await f.set("开启", "41", "32");
  await f.slash("41", "恶魔轮盘");
  await f.click("43", "join");
  await f.click("41", "surrender");
  const before = f.state().state.rooms["30"]?.until;
  expect(await f.slash("43", "死斗", {}, "神秘小游戏", "32")).toContain("已经参加");
  f.fault("before");
  await f.click("43", "silence");
  expect(f.state().state.rooms["30"]?.until).toBe(before);
  f.fault("after");
  await f.click("43", "silence");
  expect(f.effects).toHaveLength(1);
  expect(f.state().state.rooms).toEqual({});
  expect(f.state().state.book.players["41"]?.devil.muteCount).toBe(1);
  expect(f.publicCards.size).toBe(1);
});

async function duelRename(lost = false) {
  const f = setup();
  await f.set("开启");
  await f.slash("41", "死斗");
  await f.click("43", "join");
  for (let i = 0; i < 2; i++) {
    await f.click("41", "rock");
    await f.click("43", "scissors");
  }
  await f.click("41", "rename");
  const r = f.state().state.rooms["30"];
  if (lost) f.fault("lost");
  await f.fire("41", 5, {
    custom_id: "mn:" + r?.id + ":" + r?.revision,
    components: [{ components: [{ type: 4, custom_id: "nick", value: "临时名字" }] }],
  });
  return f;
}

it("改名已写入但写回执及随后的读取丢失，重启后先核对，恢复原昵称", async () => {
  const f = await duelRename(true);
  expect(f.members["43"]?.nick).toBe("临时名字");
  f.restart();
  await vi.advanceTimersByTimeAsync(301000);
  expect(f.members["43"]?.nick).toBe("原名");
  expect(f.effects.map((e) => e.nick)).toEqual(["临时名字", "原名"]);
  expect(f.state().state.book.players["41"]?.duel.renames).toBe(1);
});

it.each(["到期后改名", null])("离线期间昵称锁到期，保留外部设置的昵称 %s", async (nick) => {
  const f = await duelRename();
  const member = f.members["43"];
  const lock = f.state().state.locks["43"];
  if (!member || !lock) throw Error();
  expect(member.nick).toBe("临时名字");
  vi.setSystemTime(lock.until + 1000);
  member.nick = nick;
  f.restart();
  await vi.advanceTimersByTimeAsync(61000);
  expect(member.nick).toBe(nick);
  expect(f.effects.map((e) => e.nick)).toEqual(["临时名字"]);
  expect(f.state().state.locks).toEqual({});
  expect(f.state().state.book.players["41"]?.duel.renames).toBe(1);
});

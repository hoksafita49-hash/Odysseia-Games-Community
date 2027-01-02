import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Rest, record } from "../src/discord-rest.js";
import { parseMystery } from "../src/mystery/commands.js";
import { gameRules } from "../src/mystery/flavor.js";
import { type Match, startMatch, stepMatch } from "../src/mystery/match.js";
import {
  defaultParameters,
  isParameters,
  parameterChoices,
  parseParameters,
  punishmentSeconds,
  showParameters,
} from "../src/mystery/parameters.js";
import { mystery } from "../src/mystery/runtime.js";
import { type AreaStore, settings as configureDesk } from "../src/mystery/settings.js";
import type { Room } from "../src/mystery/store.js";
import { openStore } from "../src/mystery/store.js";

import { managementAction } from "./management-action.js";

const last = (n: number) => n - 1;

function adminCommand(key?: string, n?: number, parent = "游戏管理") {
  const options = [];
  if (key !== undefined) options.push({ name: "项目", type: 3, value: key });
  if (n !== undefined) options.push({ name: "数值", type: 4, value: n });
  return { name: parent, type: 1, options: [{ type: 1, name: "参数", options }] };
}

it("参数通过全服面板设置，旧指令及其他入口均无效", () => {
  expect(parseMystery(adminCommand("duelTurn", 33))).toBeUndefined();
  expect(parseMystery(adminCommand("duelTurn", 33, "全服游戏管理"))).toBeUndefined();
  expect(parseMystery(adminCommand("duelTurn", 33, "游戏设置"))).toBeUndefined();
  expect(parseMystery(adminCommand("duelTurn", 33, "神秘小游戏"))).toBeUndefined();
  expect(parseMystery(adminCommand("other", 12))).toBeUndefined();
  expect(parseMystery(adminCommand("duelTurn", 5.5))).toBeUndefined();
});

it("参数入口只接受开发者身份，修改保留审计和持久化，重启后可读且重复交互只处理一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "og-parameters-"));
  const auth = { guildId: "20", developerId: "19", managerRoleIds: ["22"], playerRoleIds: ["23"] };
  let stop = new AbortController();
  let response: Record<string, unknown> = {};
  let seq = 100;
  const rest: Rest = async (method, path, body) => {
    if (method === "GET" && path === "/guilds/20") return { id: "20", name: "主服" };
    if (method === "POST" && path.startsWith("/interactions/") && record(body)) {
      if (body.type === 5) expect(body.data).toEqual({ flags: 64 });
      else expect([6, 9]).toContain(body.type);
      response = body;
      return;
    }
    if (method === "PATCH" && path.startsWith("/webhooks/") && record(body)) {
      response = body;
      return;
    }
    throw Error("参数不应触发其他 Discord 操作");
  };
  const areas = {
    read: async () => ({ guildId: "20", allowedIds: [], excludedIds: [] }),
  } as unknown as AreaStore;
  const boot = () =>
    mystery(dir, "10", auth, areas, rest, stop.signal, undefined, async () => "未触发", []);
  try {
    let route = boot();
    async function call(id: string, actor: string, key?: string, n?: number) {
      response = {};
      const member = {
        permissions: "1024",
        roles: actor === "42" ? ["22"] : actor === "41" ? ["23"] : [],
      };
      const dispatch = (
        type: number,
        data: Record<string, unknown>,
        message?: unknown,
        eventId = String(++seq),
      ) =>
        route({
          id: eventId,
          token: "synthetic",
          actor,
          channel: "30",
          member,
          event: { type, channel: { id: "30", type: 0 }, message },
          data,
        });
      await dispatch(2, { type: 1, name: "全服游戏管理" });
      if (actor !== "19") return JSON.stringify(response);
      const click = managementAction(() => response, dispatch);
      await click("developer");
      await click("params");
      if (key) await click("parameter", [key]);
      if (n !== undefined) await click("value", undefined, String(n), id);
      return JSON.stringify(response);
    }
    const read = () => openStore(dir, "10", "20").state;
    const manager = await call("1", "42");
    expect(manager).toContain("全服游戏管理");
    expect(manager).not.toContain("开发者设置");
    const configure = configureDesk(
      openStore(dir, "10", "20"),
      areas,
      rest,
      stop.signal,
      async () => "未触发",
      [],
    );
    expect(
      await configure(
        {
          guildId: "20",
          channelId: "30",
          actorId: "42",
          channelType: 0,
          op: "areas",
          roleIds: ["22"],
        },
        "1",
        true,
        true,
        false,
        "参数",
        { 项目: "duelTurn", 数值: "31" },
      ),
    ).toContain("仅开发者");
    expect(read().parameters).toBeUndefined();
    expect(await call("2", "41")).toContain("仅管理组");
    expect(await call("3", "19", "duelTurn")).toContain("修改数值");
    expect(await call("4", "19", "duelNick", 61)).toContain("未修改");
    expect(read().parameters).toBeUndefined();
    expect(await call("5", "19", "duelTurn", 37)).toContain("已保存");
    expect(read().parameters?.duelTurn).toBe(37);
    stop.abort();
    stop = new AbortController();
    route = boot();
    expect(await call("6", "19")).toContain("死斗出拳　37 秒");
    expect(await call("5", "19", "duelTurn", 40)).toContain("重复");
    expect(read().parameters?.duelTurn).toBe(37);
    expect(read().audit).toHaveLength(1);
    expect(read().audit[0]).toContain("参数 duelTurn 37");
  } finally {
    stop.abort();
    rmSync(dir, { recursive: true, force: true });
  }
});
const settings = {
  duelTurn: 43,
  duelMute: 4,
  duelNick: 7,
  devilTurn: 53,
  devilMute: 8,
  devilNick: 11,
  surrenderMute: 2,
  surrenderNick: 6,
  pressureTurn: 48,
  pressureShort: 27,
  pressureFast: 11,
  pressureVote: 37,
  pressureMute: 6,
  pressureStep: 18,
  pressureClown: 8,
};
function start(game: Match["game"]) {
  return startMatch(
    game,
    game === "pressure" ? ["1", "2", "3"] : ["1", "2"],
    0,
    {},
    last,
    settings,
  );
}
function room(game: Match["game"], match?: Match): Room {
  return {
    game,
    id: "1",
    players: ["1"],
    channelType: 0,
    until: 10,
    revision: 0,
    messages: [],
    info: "",
    ...(match ? { match } : {}),
  };
}
function step(m: Match, user: string, action: string) {
  const result = stepMatch(
    JSON.parse(JSON.stringify(m)),
    user,
    action,
    m.deadline - (user ? 1 : 0),
    last,
  );
  expect(result.ok).toBe(true);
  return result.state;
}

describe("多人游戏规则计时及惩罚参数", () => {
  it("默认参数和原版一致，未加入单人游戏参数", () => {
    expect(defaultParameters).toEqual({
      duelTurn: 30,
      duelMute: 3,
      duelNick: 5,
      devilTurn: 60,
      devilMute: 5,
      devilNick: 10,
      surrenderMute: 3,
      surrenderNick: 7,
      pressureTurn: 45,
      pressureShort: 25,
      pressureFast: 10,
      pressureVote: 35,
      pressureMute: 3,
      pressureStep: 30,
      pressureClown: 5,
    });
    expect(parameterChoices).toHaveLength(15);
    expect(Object.isFrozen(defaultParameters)).toBe(true);
    expect(isParameters(defaultParameters)).toBe(true);
    expect(parseParameters(undefined, "自刎归天", 5)).toBeNull();
    expect(showParameters()).toContain("死斗禁言");
    expect(showParameters(settings)).toContain("53 秒");
  });
  it("每个选项接受中文显示名和英文键，仅替换该字段", () => {
    for (const { value, name } of parameterChoices) {
      const expected = { ...defaultParameters, [value]: settings[value] };
      expect(parseParameters(undefined, value, settings[value])).toEqual(expected);
      expect(parseParameters(defaultParameters, name, settings[value])).toEqual(expected);
    }
    expect(parseParameters(defaultParameters, "死斗出拳", 3600)?.duelTurn).toBe(3600);
    expect(parseParameters(undefined, "死斗禁言", 60)?.duelMute).toBe(60);
    expect(parseParameters(undefined, "加压轮盘每发追加禁言", 1)?.pressureStep).toBe(1);
  });
  it("拒绝未知键、非整数、超限、三档冲突以及损坏的存档", () => {
    for (const value of [NaN, Infinity, 1.1, 0, -1, 3601])
      expect(parseParameters(undefined, "duelTurn", value)).toBeNull();
    for (const key of ["__proto__", "toString", "x"])
      expect(parseParameters(undefined, key, 1)).toBeNull();
    expect(parseParameters(settings, "duelNick", 61)).toBeNull();
    expect(parseParameters(settings, "pressureTurn", 27)).toBeNull();
    expect(parseParameters(settings, "pressureShort", 49)).toBeNull();
    expect(parseParameters(settings, "pressureFast", 27)).toBeNull();
    for (const v of [
      null,
      [],
      0,
      {},
      settings.duelMute,
      { ...settings, test: 1 },
      { ...settings, duelMute: "3" },
    ])
      expect(isParameters(v)).toBe(false);
    expect(() =>
      startMatch("pressure", ["1", "2", "3"], 0, {}, last, { ...settings, pressureStep: 0 }),
    ).toThrow();
  });
  it("新局锁定参数，后续修改不影响本局及其重启恢复", () => {
    const changed = { ...settings };
    const m = startMatch("duel", ["1", "2"], 0, {}, last, changed);
    changed.duelTurn = 52;
    changed.duelMute = 12;
    expect(m.deadline).toBe(43000);
    const n = step(step(m, "1", "rock"), "2", "scissors");
    expect(n.deadline).toBe(85999);
    expect(punishmentSeconds(n, false)).toBe(240);
    expect(punishmentSeconds(n, true)).toBe(420);
    expect(gameRules(room("duel", n), changed)).toContain("每轮 43 秒");
    expect(gameRules(room("duel"), changed)).toContain("每轮 52 秒");
    delete m.parameters;
    expect(gameRules(room("duel", m), changed)).toContain("每轮 30 秒");
    expect(punishmentSeconds(m, true)).toBe(300);
  });
  it("恶魔轮盘分开计算正常裁决、主动认输与自动禁言", () => {
    const m = start("devil");
    expect(m.deadline).toBe(53000);
    expect(step(m, "", "timeout").deadline).toBe(106000);
    expect(punishmentSeconds(m, false)).toBe(480);
    expect(punishmentSeconds(m, true)).toBe(660);
    const n = step(m, "1", "surrender");
    expect(punishmentSeconds(n, false)).toBe(120);
    expect(punishmentSeconds(n, true)).toBe(360);
    expect(punishmentSeconds(n, false, true)).toBe(480);
    expect(gameRules(room("devil", n))).toContain("主动认输为 2 或 6 分钟");
  });
  it("加压轮盘三档时限、和局投票均跟随开局参数", () => {
    let m = start("pressure");
    if (!m.pressure) throw new Error();
    expect(m.deadline).toBe(48000);
    m.pressure.gun = ["blank", "blank", "blank", "blank", "blank", "live"];
    m = step(m, "", "timeout");
    expect(m.deadline).toBe(75000);
    for (let i = 0; i < 5; i++) m = step(m, "", "timeout");
    expect(m.deadline).toBe(75000 + 2 * (48000 + 27000) + 11000);
    if (!m.pressure) throw new Error();
    m.pressure.pool = [];
    m.pressure.gun = ["dud"];
    const ballot = step(m, "", "timeout");
    expect(ballot.pressure?.phase).toBe("vote");
    expect(ballot.deadline - m.deadline).toBe(37000);
    expect(gameRules(room("pressure", ballot))).toContain("投票 37 秒");
  });
  it("加压按实际装填数增加禁言，显示过程，退出锁保留单独下限", () => {
    const m = start("pressure");
    if (!m.pressure) throw new Error();
    m.pressure.gun = ["blank", "live"];
    m.pressure.pool = ["live"];
    const loaded = step(step(m, "1", "fire"), "1", "load");
    expect(loaded.pressure?.stake).toBe(378);
    const hit = step(loaded, "2", "fire");
    expect(hit.effects).toEqual([{ user: "2", kind: "mute", seconds: 378 }]);
    expect(hit.text).toContain("基础 360 秒 + 加压 1 发 × 18 秒");
    expect(step(hit, "3", "quit").effects).toEqual([{ user: "3", kind: "clown", seconds: 480 }]);
    expect(() => punishmentSeconds(m, false)).toThrow();
  });
});

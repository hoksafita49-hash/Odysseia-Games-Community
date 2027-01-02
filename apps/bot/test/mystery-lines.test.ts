import { afterEach, expect, it, vi } from "vitest";
import { type LineMemory, line, linePools, pickLine, privateLine } from "../src/mystery/flavor.js";

const { dice } = vi.hoisted(() => ({ dice: vi.fn((max: number) => max - 1) }));
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomInt: dice,
}));
afterEach(() => {
  vi.restoreAllMocks();
  dice.mockReset();
});

it("分游戏、事件计数，忽略数字、标点和表情后仍不重复", () => {
  const unique = new Set<string>();
  const floors = { mute: 40, name: 40, duel: 100, devil: 150, pressure: 180, extra: 50 };
  for (const [game, n] of Object.entries(floors)) {
    const pools = linePools[game as keyof typeof linePools];
    let count = 0;
    for (const options of Object.values(pools)) {
      expect(options.length).toBeGreaterThan(1);
      for (const text of options) {
        const folded = text.replace(/[^\p{Script=Han}]/gu, "");
        expect(unique.has(folded), text).toBe(false);
        unique.add(folded);
        expect(text.length).toBeLessThanOrEqual(50);
        expect(text).not.toMatch(/@|https?:|[<>]|\n|\d{16}/);
        count++;
      }
    }
    expect(count).toBeGreaterThanOrEqual(n);
  }
  expect(unique.size).toBeGreaterThanOrEqual(560);
});

it("单人按真实分钟选档，数字只取本次选择，失败不套成功语", () => {
  for (let minutes = 5; minutes <= 60; minutes++) {
    const data = pickLine("mute", "success", String(minutes), "分钟", minutes);
    const expected =
      minutes === 60
        ? "max"
        : minutes % 11 === 0
          ? "special"
          : minutes === 5
            ? "short"
            : minutes <= 15
              ? "medium"
              : minutes <= 30
                ? "long"
                : "longer";
    const possible = linePools.mute[expected].map((x) => x.replaceAll("{m}", String(minutes)));
    expect(possible).toContain(data.text);
    expect(data.egg).toBe(["special", "max"].includes(expected));
    expect(data.text).not.toMatch(/[{}]/);
  }
  expect(linePools.mute.failed).toContain(line("mute", "failed", "failure", "分钟", 60));
  expect(linePools.name.empty).toContain(line("name", "empty", "failure", "名字"));
});

it("短期不重，池耗尽优先回收最久以前选中的句子，刷新不消耗文案或玩法随机数", () => {
  const rng = vi.spyOn(Math, "random");
  for (const game of ["duel", "devil", "pressure"] as const) {
    const scope = `房间-${game}`;
    const used = new Set<string>();
    for (let i = 0; i < linePools[game].invite.length; i++) {
      const quip = pickLine(game, "invite", String(i), scope);
      const calls = dice.mock.calls.length;
      expect(pickLine(game, "invite", String(i), scope)).toEqual(quip);
      expect(dice).toHaveBeenCalledTimes(calls);
      expect(used.has(quip.text)).toBe(false);
      used.add(quip.text);
    }
    expect(line(game, "invite", "next", scope)).toBe([...used][0]);
  }
  expect(rng).not.toHaveBeenCalled();
});

it("触发低概率彩蛋不改变基础事件，重启读取同一条快照，延续本局防重", async () => {
  dice.mockReturnValue(0);
  const memory: LineMemory = {};
  const chosen = pickLine("duel", "draw", "消息甲", "牌桌", undefined, memory);
  expect(chosen.text).toContain(linePools.duel.draw[0]);
  expect(chosen.text).toContain(linePools.extra.notice[0]);
  expect(chosen.egg).toBe(true);
  vi.resetModules();
  const fresh = await import("../src/mystery/flavor.js");
  const restored = JSON.parse(JSON.stringify(memory));
  dice.mockClear();
  expect(fresh.pickLine("duel", "draw", "消息甲", "牌桌", undefined, restored)).toEqual(chosen);
  expect(dice).not.toHaveBeenCalled();
  const next = fresh.pickLine("duel", "draw", "消息乙", "牌桌", undefined, restored);
  expect(next.text).toContain(linePools.duel.draw[1]);
  expect(next.text).toContain(linePools.extra.notice[1]);
});

it("已公开特殊事件优先，极端手气彩蛋不取代事件原文", () => {
  dice.mockReturnValue(0);
  for (const event of ["draw3", "draw5", "comeback", "seventh", "cancelled", "mono"] as const) {
    const result = pickLine("duel", event, `特殊-${event}`, "擂台");
    expect(result.egg).toBe(true);
    expect(linePools.duel[event]).toContain(result.text);
  }
  for (const event of ["fullDud", "ejectHit", "firstHit"] as const) {
    const result = pickLine("pressure", event, `特殊-${event}`, "转盘");
    expect(result.egg).toBe(true);
    expect(result.text).toContain(linePools.pressure[event][0]);
    expect(
      linePools.extra[event === "fullDud" ? "lucky" : "unlucky"].some((v) =>
        result.text.includes(v),
      ),
    ).toBe(true);
  }
});

it("本人情报复盘不经过公屏选择器，不共享公屏缓存或读到隐藏结果", () => {
  const key = "同一动作",
    scope = "复盘";
  const own = privateLine(key, scope);
  expect(linePools.devil.intelMistake).toContain(own);
  const out = pickLine("devil", "intelMistake", key, scope);
  expect(linePools.devil.turn).toContain(out.text);
  expect(privateLine(key, scope)).toBe(own);
  for (const pool of [
    linePools.devil.lens,
    linePools.devil.phone,
    linePools.devil.invert,
    linePools.devil.intelMistake,
  ]) {
    for (const text of pool) expect(text).not.toMatch(/实弹|空弹|第.发|命中|打空/);
  }
});

import { sichuanEngine, standardEngine } from "@odysseia/mahjong";
import { expect, it } from "vitest";

it("包根可独立启动大众与四川麻将，并投影各自的首个阶段", () => {
  const ctx = { now: 0, random: (limit: number) => limit - 1 };
  const config = { mode: "free", timing: "standard" } as const;
  const standard = standardEngine.init({ ...config, gameId: "大众", ruleVersion: "M1-R0.3" }, ctx);
  const sichuan = sichuanEngine.init({ ...config, gameId: "四川", ruleVersion: "M2-R0.3" }, ctx);

  expect(standardEngine.project(standard.state, null)).toMatchObject({
    phase: { kind: "turn" },
    wallCount: 83,
    mine: null,
  });
  expect(sichuanEngine.project(sichuan.state, null)).toMatchObject({
    phase: "exchange",
    remaining: 55,
    mine: null,
  });
});

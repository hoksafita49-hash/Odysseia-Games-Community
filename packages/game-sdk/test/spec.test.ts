import { expect, expectTypeOf, it } from "vitest";
import { type GameEngine, type GameInput, isSeat } from "../src/index.js";

it("按实际人数拒绝越界席位，保留四人默认接口和独立多响应玩法的类型", () => {
  expect(isSeat(4, 5)).toBe(true);
  for (const invalid of [4, -1, 1.5, "1", NaN]) expect(isSeat(invalid, 4)).toBe(false);
  expect(isSeat(0, 0)).toBe(false);
  type Other = {
    seat: 0 | 1;
    action: { pass: true };
    event: "pass";
    input: { gameId: string; ruleVersion: "example" };
    view: boolean;
    snapshot: number;
    result: { winners: number[] };
  };
  type Engine = GameEngine<string, Other>;
  expectTypeOf<Parameters<GameEngine<string>["init"]>[0]>().toEqualTypeOf<GameInput>();
  expectTypeOf<Parameters<Engine["reduce"]>[1]["action"]>().toEqualTypeOf<Other["action"]>();
  expectTypeOf<ReturnType<Engine["finish"]>>().toEqualTypeOf<Other["result"] | null>();
  expectTypeOf<ReturnType<Engine["snapshot"]>>().toEqualTypeOf<number>();
});

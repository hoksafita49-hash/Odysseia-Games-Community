// 用原引擎的分席投影构造同手牌、不同私有窗口的停点。只在离线测试按需加载。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const games = new URL("../../games/bomb-party/src/", import.meta.url);
const sdk = new URL("../../packages/game-sdk/src/", import.meta.url);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL === import.meta.url && name === "@odysseia/bomb-party")
      return { shortCircuit: true, url: new URL("index.ts", games).href };
    if (ctx.parentURL?.startsWith(games.href) && name === "@odysseia/game-sdk")
      return { shortCircuit: true, url: new URL("index.ts", sdk).href };
    if (
      (ctx.parentURL?.startsWith(games.href) || ctx.parentURL?.startsWith(sdk.href)) &&
      /^\.\/(?:round|round-board|round-play|deck|bluff|resolve|model|snapshot|view)\.js$/.test(name)
    )
      return { shortCircuit: true, url: new URL(name.replace(".js", ".ts"), ctx.parentURL).href };
    return next(name, ctx);
  },
});
const { fuseRound, roundVersion } = await import("@odysseia/bomb-party").finally(() =>
  hooks.deregister(),
);

export function privateGive() {
  let seed = 19;
  const random = (n) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed % n;
  };
  const gameId = "fuse";
  let now = 1;
  let state = fuseRound.init(
    { gameId, seats: 5, ruleVersion: roundVersion },
    { now, random },
  ).state;
  const owner = fuseRound.project(state, null).actor;
  assert.equal(owner, 4);
  for (const type of ["peek", "predict", "request", "request-target"]) {
    const view = fuseRound.project(state, owner);
    const action = view.self.actions.find((a) => a.type === type && (a.target ?? 0) === 0);
    assert.ok(action);
    state = fuseRound.reduce(
      state,
      { gameId, seat: owner, actionId: type, expectedVersion: view.baseVersion, action },
      { now: ++now, random },
    ).state;
  }
  const frames = (s, epoch) =>
    Array.from({ length: 5 }, (_, seat) => {
      const view = fuseRound.project(s, seat);
      return { frame: { game: "fuse", epoch, view }, stateVersion: view.baseVersion };
    });
  const before = frames(state, 1);
  assert.equal(before[owner].frame.view.self.peek.length, 3);
  assert.ok(before[owner].frame.view.self.prediction.depth > 0);
  for (const seat of [0, owner])
    assert.deepEqual(before[seat].frame.view.self.request, { from: owner, target: 0 });
  for (const seat of [1, 2, 3]) {
    const view = before[seat].frame.view;
    assert.equal(view.stage, "turn");
    assert.equal(Object.hasOwn(view.self, "request"), false);
    assert.equal(view.self.peek, null);
    assert.equal(view.self.prediction, null);
  }
  const restored = fuseRound.restore(JSON.parse(JSON.stringify(fuseRound.snapshot(state))));
  return [before, frames(restored, 2)];
}

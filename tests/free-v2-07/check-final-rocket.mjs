// Node 24，仅真实引擎及内存房间。末手前从合法轨迹恢复，不改手牌或时钟。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { d1, harness } from "../free-v2-15/check-support.mjs";

const { doudizhuEngine: engine, doudizhuFreeRoom: room } = d1;
function prepare(mode) {
  const gameId = randomUUID();
  const actor = mode === "farmer" || mode === "farmerBomb" ? 1 : 0;
  const quad = ["bomb", "farmerBomb", "triple", "bombLeave"].includes(mode);
  // 只指定抽取位置。取四张 2 的样本保留双王在明底。
  const random = (n) => {
    const round = (54 - actor - n) / 3;
    if (!Number.isInteger(round) || round < 0 || round >= (quad ? 4 : 2)) return 0;
    return n - (quad ? 3 : 1);
  };
  let now = 0;
  let state = room.init({ gameId, turnMs: 20000, seats: [0, 1, 2] }, { now, random }).state;
  function act(seat, action) {
    const expectedVersion = engine.project(state, null).version;
    const command = { gameId, seat, action, actionId: randomUUID(), expectedVersion };
    const next = engine.reduce(state, command, { now: ++now, random });
    assert.ok(next);
    state = next.state;
  }
  if (mode === "call") return { state, now };
  act(0, { type: "call", yes: true });
  act(1, { type: "rob", yes: false });
  act(2, { type: "rob", yes: false });
  const timer = engine.timer(state);
  now = timer.deadline;
  state = engine.timeout(state, timer, { now, random }).state;
  if (mode === "leave" || mode === "bombLeave") {
    act(0, { type: "play", cards: quad ? [48, 49, 50, 51] : [53, 52] });
    return { state, now };
  }
  if (actor === 1) act(0, { type: "play", cards: [0] });
  const hand = room.project(state, actor, now).self.hand;
  const ordinary = hand.filter((card) => card < 52);
  if (!quad) assert.equal(ordinary.length, actor === 0 ? 18 : 15);
  const cards = quad
    ? [50, 48, 49, mode === "triple" ? ordinary.find((c) => c < 48) : 51]
    : mode === "single"
      ? [ordinary[0]]
      : actor === 0
        ? [52, 53]
        : [53, 52];
  const lead =
    mode === "single"
      ? [[53, 52], ...ordinary.slice(1).map((c) => [c])]
      : hand.filter((c) => !cards.includes(c)).map((c) => [c]);
  for (const cards of lead) {
    act(actor, { type: "play", cards });
    act((actor + 1) % 3, { type: "pass" });
    act((actor + 2) % 3, { type: "pass" });
  }
  return { state, now, cards, actor };
}

for (const [mode, label] of [
  ["rocket", "末手王炸三席只收公开出牌席和终版，重读和恢复一致"],
  ["farmer", "农民反序王炸出完，两位农民同胜"],
  ["bomb", "地主末手普通炸弹，三席只收出牌席和终版"],
  ["farmerBomb", "农民末手普通炸弹，两农民均获胜"],
  ["triple", "末手三带一也余四张，不能标炸弹"],
  ["bombLeave", "普通炸弹留桌后旁席弃权，不给末手提示"],
  ["single", "曾打王炸、最终单张出完不带王炸提示"],
  ["leave", "王炸仍在桌上但旁席弃权不带提示"],
  ["call", "未亮底离席不附带牌面或动效"],
]) {
  test(label, async () => {
    const { state, now, cards, actor } = prepare(mode);
    const rocket = mode === "rocket" || mode === "farmer";
    const bomb = mode === "bomb" || mode === "farmerBomb";
    const h = harness({ game: "d1", count: 3 }, d1);
    const r = h.seed(state, now);
    const service = await h.open();
    for (const m of r.members) await service.presence(m.id, true);
    const owner = r.members[cards ? actor : 1];
    const before = service.view(owner.id);
    assert.equal(before.phase, "playing");
    assert.equal("doudizhuRocket" in before, false);
    assert.equal("doudizhuBomb" in before, false);
    if (bomb || mode === "triple") assert.equal(before.frame.view.counts[actor], 4);
    if (mode === "call") assert.equal(before.frame.view.bottom, null);
    if (rocket) {
      assert.equal(before.frame.view.actor, actor);
      assert.equal(before.frame.view.counts[actor], 2);
    }
    if (mode === "leave") assert.deepEqual(before.frame.view.table.cards, [53, 52]);
    const base = { roomId: r.id, gameId: r.gameId, actionId: randomUUID() };
    const command = cards
      ? {
          ...base,
          type: "act",
          expectedVersion: before.stateVersion,
          action: { type: "play", cards },
        }
      : { ...base, type: "leave" };
    const submit = () => service.command(owner, command, () => true);
    const reply = await submit();
    assert.ok(reply.ok);
    const check = (api) => {
      for (const m of r.members) {
        if (!cards && m.id === owner.id) continue;
        const end = api.view(m.id);
        assert.equal(end.phase, "finished");
        const extra = rocket ? ["doudizhuRocket"] : bomb ? ["doudizhuBomb"] : [];
        const fields =
          "mode game roomId self epoch version readyEpoch host timing members gameId phase summary";
        assert.deepEqual(Object.keys(end).sort(), [...fields.split(" "), ...extra].sort());
        if (rocket || bomb) {
          assert.deepEqual(rocket ? end.doudizhuRocket : end.doudizhuBomb, {
            seat: actor,
            version: before.stateVersion + 1,
          });
          assert.equal(end.summary, (m.seat === 0) === (actor === 0) ? "本局获胜" : "本局落败");
        }
      }
    };
    check(service);
    if (cards) {
      assert.equal(reply.room.version, before.version + 1);
      assert.deepEqual(await submit(), reply);
    }
    await service.pause();
    const resumed = await h.open();
    check(resumed);
    await resumed.pause();
  });
}

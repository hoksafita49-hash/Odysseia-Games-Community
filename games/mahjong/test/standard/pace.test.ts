import { standardEngine as engine, seats } from "@odysseia/mahjong";
import { expect, it } from "vitest";
import { clock, discard, double, fixture, respond, restore, send, tick } from "./fixture.js";

it("免费桌无人能接字牌，只有服务端提前醒来，重连不补过", () => {
  const t = discard(fixture([[33]], {}, { mode: "free" }), 0, 33);
  for (const seat of seats) {
    expect(engine.project(t, seat).mine?.actions).toEqual([]);
    expect(send(t, seat, { kind: "respond", choice: { kind: "pass" } })).toBeNull();
  }
  expect(engine.project(t, null).deadline).toBe(t.now + 6000);
  const timer = engine.timer(t);
  if (!timer) throw Error("缺少裁决时钟");
  expect(timer.deadline).toBe(t.now + 600);
  expect(engine.timeout(t, timer, clock(timer.deadline - 1))).toBeNull();
  expect(restore(t)).toEqual(t);
  const next = tick(t);
  expect(next.table.phase).toMatchObject({ kind: "turn", seat: 1 });
  expect(engine.timeout(next, timer, clock(timer.deadline))).toBeNull();
});
it("免费桌不抢先裁掉双响、碰或吃，私锁对旁观无差异", () => {
  const t = double("free");
  const a = respond(t, 1, "win", 1000);
  const b = respond(a, 3, "pong", 1500);
  expect(engine.timer(b)).toEqual(engine.timer(t));
  const c = respond(b, 2, "win", 2010);
  expect(engine.project(c, null)).toEqual(engine.project(t, null));
  expect(engine.timer(c)?.deadline).toBe(t.now + 2100);
  expect(engine.finish(tick(restore(c)))?.winners).toEqual([1, 2]);
});

it("旧免费局仍可重演纯过记录，截止不变", () => {
  const t = discard(fixture([[33]], {}, { mode: "free" }), 0, 33);
  const old = engine.snapshot(t);
  delete old.data.seed.paced;
  const legacy = engine.restore(old);
  expect(engine.timer(legacy)?.deadline).toBe(t.now + 6000);
  const locked = respond(legacy, 1, "pass");
  expect(restore(locked)).toEqual(locked);
  expect(tick(locked).table.phase).toMatchObject({ kind: "turn", seat: 1 });
});

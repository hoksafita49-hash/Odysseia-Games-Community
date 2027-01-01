import { expect, test } from "vitest";
import { replay, type State, xiangqi as x } from "../src/index.js";
import { requestOptions } from "../src/turn.js";
import { act, command, ctx, move, playLine, start, timer } from "./match.js";

function reconnect(s: State) {
  return x.restore(JSON.parse(JSON.stringify(x.snapshot(s))));
}

const reply = { type: "reply", requestId: 3, accept: true } as const;

test("悔棋待答中恢复，答方落子或认输均可，无申请的公开分支逐帧一致", () => {
  const a = playLine(start(1), "b2e2");
  const pending = reconnect(act(a, 1, { type: "requestUndo" }, 2000));
  const before = structuredClone(pending);
  expect(x.project(pending, null)).toStrictEqual(x.project(a, null));
  expect(x.project(pending, 0).pending).toMatchObject({ id: 3, by: "red", expires: 12000 });
  expect(x.project(pending, 0).legal).toContainEqual({ from: "h9", to: "g7" });
  expect(x.reduce(pending, command(pending, 0, move("h9h8")), ctx(3000))).toBeNull();
  expect(pending).toStrictEqual(before);
  for (const action of [move("h9g7"), { type: "resign" }] as const) {
    const direct = act(a, 0, action, 11999);
    const next = reconnect(act(pending, 0, action, 11999));
    expect(x.project(next, null)).toStrictEqual(x.project(direct, null));
    expect(x.project(next, 0).pending).toBeNull();
    expect(x.reduce(next, command(next, 0, reply), ctx(11999))).toBeNull();
    expect(x.timeout(next, timer(pending), ctx(12000))).toBeNull();
    if (action.type === "resign") {
      expect(x.finish(next)).toMatchObject({ reason: "resign", winner: 1, plies: 1 });
    } else {
      expect(next.line).toHaveLength(2);
      expect(next.clocks.black).toBe(594001);
      expect(x.finish(next)).toBeNull();
    }
  }
});

test("答复先到期，恢复后拒绝迟到同意，计时事件只清一次请求，旧答复不能命中新申请", () => {
  const a = playLine(start(), "b2e2");
  const pending = reconnect(act(a, 0, { type: "requestUndo" }, 2000));
  const wake = timer(pending);
  expect(wake.deadline).toBe(12000);
  expect(x.project(pending, 1).deadline).toBe(601000);
  const late = command(pending, 1, reply);
  const copy = structuredClone(pending);
  expect(x.reduce(pending, late, ctx(12000))).toBeNull();
  expect(pending).toStrictEqual(copy);
  const tick = x.timeout(pending, wake, ctx(12001));
  if (!tick) throw new Error("待答应到期");
  const expired = reconnect(tick.state);
  expect(timer(expired).deadline).toBe(601000);
  expect(x.finish(expired)).toBeNull();
  expect(x.project(expired, null)).toStrictEqual(x.project(a, null));
  for (const seat of [0, 1] as const) expect(x.project(expired, seat).pending).toBeNull();
  expect(x.timeout(expired, wake, ctx(12002))).toBeNull();
  expect(x.reduce(expired, late, ctx(12002))).toBeNull();
  expect(x.reduce(expired, command(expired, 1, reply), ctx(12002))).toBeNull();
  const b = act(expired, 1, move("h9g7"), 13000);
  const next = reconnect(act(b, 1, { type: "requestUndo" }, 14000));
  expect(x.reduce(next, command(next, 0, reply), ctx(14001))).toBeNull();
  expect(act(next, 0, { ...reply, requestId: 6 }, 14001).board).toEqual(a.board);
});

test.each([590999, 591000, 591001])("申请于 %i 毫秒，跨双截止恢复后先判棋钟到点", (at) => {
  const a = playLine(start(), "b2e2");
  const pending = reconnect(act(a, 0, { type: "requestUndo" }, at));
  const wake = timer(pending);
  expect(wake.deadline).toBe(Math.min(at + 10000, 601000));
  expect(x.project(pending, 1).pending?.expires).toBe(at + 10000);
  expect(requestOptions(pending, 1, wake.deadline - 1).replyId).toBe(3);
  expect(requestOptions(pending, 1, 601000)).toEqual({ allowed: [], replyId: null });
  expect(act(pending, 1, reply, wake.deadline - 1).board).toEqual(start().board);
  const direct = act(a, 1, move("h9g7"), 601000);
  const end = act(pending, 1, reply, 601000);
  expect(x.finish(end)).toMatchObject({
    reason: "timeout",
    winner: 0,
    plies: 1,
    clocks: { red: 604000, black: 0 },
  });
  const late = x.timeout(pending, wake, ctx(601001));
  if (!late) throw new Error("延迟唤醒应结算棋钟");
  for (const s of [reconnect(end), reconnect(late.state)]) {
    expect(x.project(s, null)).toStrictEqual(x.project(direct, null));
    expect(x.project(s, 1).pending).toBeNull();
    expect(x.timer(s)).toBeNull();
    expect(x.timeout(s, wake, ctx(601002))).toBeNull();
  }
});

test("悔棋改线与直接成局的有效棋谱逐手相同，撤销分支不进入复盘", () => {
  const a = playLine(start(), "h2e2");
  const b = playLine(a, "h9g7");
  const pending = act(b, 1, { type: "requestUndo" }, 2100);
  const undone = act(pending, 0, { ...reply, requestId: 4 }, 2200);
  const finish = (s: State) => {
    const line = playLine(s, "b9c7 b0c2");
    return reconnect(act(line, 1, { type: "resign" }, line.opened + 1000));
  };
  const direct = finish(a);
  const amended = finish(undone);
  expect(amended.log.length).toBeGreaterThan(direct.log.length);
  expect(x.project(amended, null).line).toStrictEqual(x.project(direct, null).line);
  for (let ply = 0; ply <= 3; ply++) {
    const frame = replay(amended, ply);
    expect(frame).toStrictEqual(replay(direct, ply));
    expect(Object.keys(frame).sort()).toEqual(["board", "clocks", "ruling", "turn"]);
  }
});

test("按权威时刻只读判定，旧时间不开权限，申请与行棋钟分别截止", () => {
  const a = playLine(start(1), "b2e2");
  const pending = reconnect(act(a, 1, { type: "requestUndo" }, 2000));
  const copy = structuredClone(pending);
  const off = { allowed: [], replyId: null };
  const resign = { allowed: ["resign"], replyId: null };
  expect(requestOptions(a, 1, 2000)).toEqual({ allowed: ["resign", "requestUndo"], replyId: null });
  expect(requestOptions(pending, 1, 2000)).toEqual(resign);
  expect(requestOptions(pending, 0, 11999)).toEqual({ allowed: ["resign"], replyId: 3 });
  expect(requestOptions(pending, 0, 12000)).toEqual(resign);
  expect(requestOptions(pending, 1, 12000)).toEqual(resign);
  expect(requestOptions(pending, 0, 601000)).toEqual(off);
  expect(requestOptions(pending, null, 2000)).toEqual(off);
  for (const now of [1999, NaN, 2000.5]) expect(requestOptions(pending, 0, now)).toEqual(off);
  expect(pending).toStrictEqual(copy);
  const end = act(pending, 0, { type: "resign" }, 3000);
  expect(requestOptions(end, 1, 3000)).toEqual(off);
});

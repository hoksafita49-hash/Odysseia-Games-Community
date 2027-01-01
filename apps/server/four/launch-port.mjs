// 固定开局计划、各玩法的真实适配。所有字段由装配者传入。

import { mahjongPort } from "./mahjong-port.mjs";
import { freeSummary } from "./summary.mjs";

export function launchPort(plan, api) {
  const { game } = plan;
  if (game === "x1") {
    const { xiangqi: e, projectXiangqiFrame, reduceXiangqiAct } = api;
    return {
      game,
      ...e,
      id: (s) => s.input.gameId,
      version: (s) => s.version,
      review: (s) => e.project(s, null).ruling?.type === "review",
      mainDeadline: (s) => e.project(s, null).deadline,
      init: (id, ctx) => e.init(plan.input(id), ctx),
      project(s, audience, at) {
        const frame = projectXiangqiFrame(s, { ...audience, game }, at);
        return frame && { frame, stateVersion: s.version };
      },
      act: (s, binding, c, ctx) => reduceXiangqiAct(s, { ...binding, game, mode: "free" }, c, ctx),
      summary: (r, seat) =>
        r.kind === "void"
          ? "本局作废"
          : r.winner === null
            ? "和棋"
            : r.winner === seat
              ? "本局获胜"
              : "本局落败",
    };
  }
  if (game === "d1") {
    const { doudizhuEngine: e, doudizhuFreeRoom: d } = api;
    return {
      ...e,
      game,
      id: (s) => s.journal.input.gameId,
      version: (s) => e.project(s, null).version,
      review: (s) => s.board.phase === "review",
      concealDeparture: (s) => s.board.phase === "double",
      init: (gameId, ctx) => d.init({ gameId, turnMs: 20000, seats: [0, 1, 2] }, ctx),
      restore: (snapshot) => d.restore(snapshot.data.input.gameId, snapshot),
      act: (s, { roomId, seat }, command, ctx) => d.reduce(s, roomId, seat, command, ctx),
      project(s, { gameId, epoch, seat }, now) {
        const view = d.project(s, seat, now);
        return view.gameId === gameId
          ? { frame: { game, epoch, view }, stateVersion: view.version }
          : null;
      },
      summary: (result, seat) => freeSummary(game, result, seat),
    };
  }
  if (game === "m1" || game === "m2") {
    const e = game === "m1" ? api.standardEngine : api.sichuanEngine;
    return {
      ...mahjongPort(plan, api),
      mainDeadline: (s) => e.project(s, null).deadline,
      game,
      id: (s) => e.project(s, null).gameId,
      concealDeparture: (s) =>
        game === "m1"
          ? s.table.phase.kind === "response"
          : ["exchange", "declare", "response"].includes(e.project(s, null).phase),
      wonSeat: (s, seat) =>
        game === "m2" &&
        e
          .project(s, null)
          .batches.some((batch) => batch.wins.some((winner) => winner.seat === seat)),
      version: (s) => e.project(s, null).version,
      review: () => false,
      summary: (result, seat) => freeSummary(game, result, seat),
    };
  }
  throw Error("该玩法尚未接入隔离房间");
}

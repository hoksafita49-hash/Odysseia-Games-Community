import { playerActions } from "../fenghuo/frame.js";
import type { FreeRoom } from "../free-room.js";

// 只向抽屉传本人可操作的阶段。同一阶段同步、走钟或有人上线都不打断玩家重开的聊天。
// 短时应答仍由宿主 urgent 单独处理。
export function turnWindow(room: FreeRoom): string | null {
  if (room.phase !== "playing") return null;
  const { frame, self } = room;
  switch (frame.game) {
    case "d1": {
      const { actor, phase, self: player } = frame.view;
      return actor === self &&
        player?.seat === self &&
        (phase === "call" || phase === "rob" || phase === "play")
        ? phase
        : null;
    }
    case "x1": {
      const { seat, red, turn, legal, ruling, result } = frame.view;
      return seat === self &&
        turn === (self === red ? "red" : "black") &&
        legal?.length &&
        ruling?.type !== "review" &&
        !result
        ? "move"
        : null;
    }
    case "m1":
    case "m2": {
      const { stage, mine, actor } = frame.view;
      if (!mine || mine.locked != null) return null;
      if (stage === "exchange") return stage;
      if (stage === "declare" && mine.suits?.length) return stage;
      return stage === "turn" && actor === self && mine.actions?.length ? stage : null;
    }
    case "fh5":
    case "fh8":
      return frame.view.self?.seat === self && playerActions(frame.view).length
        ? frame.view.stage
        : null;
    case "fog": {
      const { game } = frame.view;
      return game.phase === "play" && game.actor === self && game.legal.length ? game.phase : null;
    }
    case "fuse": {
      const { stage, actor, self: player } = frame.view;
      return stage === "turn" && actor === self && player?.seat === self && player.actions.length
        ? stage
        : null;
    }
  }
}

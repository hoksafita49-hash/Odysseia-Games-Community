import type { FreeRoom } from "./free-room.js";
import type { SocialRecord } from "./social/contract.js";
import { tileName } from "./table-views.js";

const limit = 100;
function seat(value: unknown, size: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < size;
}
const position = (index: number) => `${index + 1} 号位`;

// 只取六桌观战视图中也会公开的事实。键仅用于比较相邻投影，不交给抽屉。
function facts(room: FreeRoom) {
  const visible = new Map<string, string>();
  const add = (text: string, key = text) => visible.set(key, text);
  if (room.phase === "finished") {
    if (typeof room.summary === "string" && room.summary.trim()) add(room.summary);
    return visible;
  }
  if (room.phase !== "playing") return visible;
  const f = room.frame;
  if (f.game !== room.game || f.epoch !== room.epoch || f.view.gameId !== room.gameId)
    return visible;
  switch (f.game) {
    case "x1": {
      const moves = f.view.line;
      const square = (s: string) => typeof s === "string" && /^[a-i][0-9]$/.test(s);
      for (let i = Math.max(0, moves.length - limit); i < moves.length; i++) {
        const move = moves[i];
        if (move && square(move.from) && square(move.to) && move.from !== move.to)
          add(`第 ${i + 1} 手 · ${move.from} → ${move.to}`);
      }
      break;
    }
    case "d1": {
      const { phase, landlord, seatActions, table } = f.view;
      if (phase === "call" || phase === "rob" || phase === "double") {
        const labels = { call: "叫地主", noCall: "不叫", rob: "抢地主", noRob: "不抢" };
        seatActions?.forEach((op, i) => {
          if (i < 3 && (op === "call" || op === "noCall" || op === "rob" || op === "noRob"))
            add(position(i) + labels[op]);
        });
      }
      if ((phase === "double" || phase === "play") && seat(landlord, 3))
        add(`${position(landlord)}成为地主`);
      if (phase === "play" && table && seat(table.seat, 3)) {
        const size = table.cards.length;
        if (Number.isInteger(size) && size > 0 && size <= 20)
          add(`${position(table.seat)}出牌 ${size} 张`);
        // 两过清桌也可能伴随补帧。没有明示过牌的席位就不补记。
        seatActions?.forEach((op, i) => {
          if (i < 3 && i !== table.seat && op === "pass") add(`${position(i)}过牌`);
        });
      }
      break;
    }
    case "m1":
    case "m2": {
      f.view.river.forEach(({ seat: player, face }, i) => {
        if (seat(player, 4) && seat(face, f.game === "m1" ? 34 : 27))
          add(`${position(player)}打出${tileName(face)}`, `弃牌${i}`);
      });
      if (f.game === "m2")
        f.view.batches?.forEach(({ wins }, i) => {
          if (wins.length && wins.length <= 3 && wins.every((w) => seat(w.seat, 4)))
            add(`${wins.map((w) => w.seat + 1).join("、")} 号位胡牌`, `胡牌${i}`);
        });
      break;
    }
    case "fog": {
      const { round, phase, last, reveal } = f.view.game;
      if (
        phase === "play" &&
        last &&
        seat(last.seat, 4) &&
        Number.isInteger(last.count) &&
        last.count >= 1 &&
        last.count <= 3 &&
        Number.isSafeInteger(round) &&
        round > 0
      )
        add(`第 ${round} 轮 · ${position(last.seat)}暗出 ${last.count} 张`);
      if (
        reveal &&
        Number.isSafeInteger(reveal.round) &&
        reveal.round > 0 &&
        seat(reveal.challenger, 4) &&
        seat(reveal.seat, 4) &&
        reveal.challenger !== reveal.seat &&
        (reveal.penalized === reveal.seat || reveal.penalized === reveal.challenger)
      )
        add(
          `第 ${reveal.round} 轮 · ${position(reveal.challenger)}质疑 ${position(reveal.seat)}，${position(reveal.penalized)}受罚`,
        );
      break;
    }
    case "fuse": {
      const reasons = { blast: "因爆炸出局", timeout: "因超时出局", exit: "已退出" };
      for (const { seat: player, out } of f.view.players)
        if (seat(player, 5) && (out === "blast" || out === "timeout" || out === "exit"))
          add(position(player) + reasons[out]);
      break;
    }
  }
  return visible;
}

export interface ClubRecords {
  visible: ReadonlyMap<string, string>;
  rows: readonly SocialRecord[];
}
export const emptyRecords: ClubRecords = { visible: new Map(), rows: [] };

// 时间表示本机收到公开信息的时刻。恢复只列当前能确认的内容，不推算漏掉的动作。
export function collectRecords(previous: ClubRecords, room: FreeRoom): ClubRecords {
  const visible = facts(room);
  const changed = [...visible].filter(([key, text]) => previous.visible.get(key) !== text);
  if (!changed.length && visible.size === previous.visible.size) return previous;
  const at = Date.now();
  const row = (text: string) => ({ id: crypto.randomUUID(), at, text });
  if (room.phase === "playing" && room.game === "x1") {
    // 悔棋会缩短主线，重同步时也可能出现同长度的另一条主线。
    const kept = new Map(previous.rows.map((item) => [item.text, item]));
    return { visible, rows: Array.from(visible.values(), (text) => kept.get(text) ?? row(text)) };
  }
  const rows = changed.length
    ? [...previous.rows, ...changed.map(([, text]) => row(text))].slice(-limit)
    : previous.rows;
  return { visible, rows };
}

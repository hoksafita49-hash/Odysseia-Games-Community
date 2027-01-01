import { expect, it } from "vitest";
import { bombParty as game, replay, type Seat } from "../src/index.js";
import { command, fixture, glyph, show, Table, tape } from "./table.js";

// 按多席离场场景复建，字母为固定席，数字为按初始堆序标记的炸弹。
const A = 0,
  B = 1,
  C = 2,
  D = 3,
  E = 4;
const block = { type: "counter" } as const;
const put = { type: "return", depth: 2 } as const;
class Trace extends Table {
  exit(at: number, ...seats: Seat[]) {
    this.apply(game.leave(this.s, seats, this.context(at)));
  }
}
type Case = {
  n: number;
  safe?: boolean;
  kit?: boolean;
  rolls: number[];
  run: (t: Trace) => void;
  draw: Seat;
  removed: string;
  deck: string;
  sealed: string[];
  next: Seat | null;
  blast?: Seat;
};
const cases: Record<string, Case> = {
  E01: {
    n: 3,
    safe: true,
    rolls: [1],
    run: (t) => {
      t.exit(1000, B);
      t.reject(B, block, 2000);
      expect(game.leave(t.s, [B], t.context(3000))).toBeNull();
      t.tick();
    },
    draw: B,
    removed: "2",
    deck: "1洗跳取",
    sealed: ["挡看"],
    next: C,
  },
  E02: {
    n: 3,
    safe: true,
    rolls: [0],
    run: (t) => {
      const old = game.timer(t.s);
      t.move(B, block, 1000);
      t.exit(2000, B);
      t.tick();
      if (!old) throw new Error("缺少首窗");
      expect(game.timeout(t.s, old, t.context(5000))).toBeNull();
      t.tick();
    },
    draw: A,
    removed: "1",
    deck: "洗2跳取",
    sealed: [""],
    next: C,
  },
  E03: {
    n: 4,
    rolls: [],
    run: (t) => {
      t.move(B, block, 1000, [B]);
      t.tick();
      t.move(A, block, 5000);
      t.tick();
      t.tick();
      t.tick();
    },
    draw: B,
    removed: "",
    deck: "看洗2跳3取",
    sealed: [""],
    next: C,
    blast: B,
  },
  E04: {
    n: 3,
    rolls: [],
    run: (t) => {
      t.tick();
      t.tick([B]);
    },
    draw: B,
    removed: "",
    deck: "看洗2跳取",
    sealed: ["挡"],
    next: C,
    blast: B,
  },
  E05: {
    n: 4,
    rolls: [1, 0],
    run: (t) => {
      t.tick();
      t.tick([C, B, D]);
    },
    draw: B,
    removed: "32",
    deck: "看洗跳取",
    sealed: ["挡", "看", "看"],
    next: A,
    blast: B,
  },
  E06: {
    n: 5,
    safe: true,
    rolls: [2, 0, 1],
    run: (t) => {
      t.exit(2000, D, B, C);
      t.tick();
    },
    draw: B,
    removed: "314",
    deck: "洗2跳取",
    sealed: ["挡看", "看", "看"],
    next: E,
  },
  E07: {
    n: 3,
    kit: true,
    rolls: [2, 1],
    run: (t) => {
      t.tick();
      t.tick();
      t.exit(10000, B);
      t.reject(B, put, 12000);
      t.tick();
    },
    draw: B,
    removed: "2",
    deck: "看洗1跳取",
    sealed: ["挡"],
    next: C,
  },
  E08: {
    n: 3,
    kit: true,
    rolls: [0],
    run: (t) => {
      t.tick();
      t.tick();
      t.move(B, put, 10000);
      t.exit(11000, B);
      t.tick();
    },
    draw: B,
    removed: "1",
    deck: "看洗2跳取",
    sealed: ["挡"],
    next: C,
  },
  E09: {
    n: 2,
    rolls: [],
    run: (t) => {
      t.move(B, block, 1000);
      t.exit(2000, B);
      t.tick();
      t.tick();
      t.tick();
    },
    draw: A,
    removed: "",
    deck: "看洗跳取",
    sealed: ["挡", ""],
    next: null,
    blast: A,
  },
  E10: {
    n: 3,
    safe: true,
    rolls: [],
    run: (t) => {
      t.tick([B, C, A]);
      expect(game.leave(t.s, [B], t.context(5000))).toBeNull();
    },
    draw: B,
    removed: "",
    deck: "1洗2跳取",
    sealed: ["挡", "挡看", "看"],
    next: null,
  },
  E11: {
    n: 3,
    safe: true,
    rolls: [0],
    run: (t) => {
      t.exit(1000, A);
      t.reject(B, block, 4000);
      t.tick();
    },
    draw: B,
    removed: "1",
    deck: "洗2跳取",
    sealed: ["挡"],
    next: B,
  },
  E12: {
    n: 3,
    kit: true,
    rolls: [0, 0],
    run: (t) => {
      t.exit(2000, B);
      t.tick();
      t.tick();
      t.tick();
    },
    draw: B,
    removed: "1",
    deck: "看洗2跳取",
    sealed: ["挡"],
    next: C,
  },
  E13: {
    n: 3,
    safe: true,
    rolls: [1],
    run: (t) => {
      t.move(B, block, 1000);
      t.reject(B, block, 2000);
      t.tick();
      t.move(A, block, 5000);
      t.exit(6000, C);
      t.tick();
      t.tick();
      expect(show(t.s.players[B]?.hand ?? [])).toBe("看");
    },
    draw: B,
    removed: "2",
    deck: "1洗跳取",
    sealed: ["看"],
    next: B,
  },
};

for (const [id, c] of Object.entries(cases)) {
  it(`${id} 只抽一次、先结强制后果再合批`, () => {
    const hands = ["转挡", c.kit ? "挡拆" : "挡", "看", "看", "看"].slice(0, c.n);
    const deck =
      (c.safe ? "看爆" : "爆看") +
      "洗" +
      (c.n > 2 ? "爆" : "") +
      "跳" +
      (c.n > 3 ? "爆" : "") +
      "取" +
      (c.n > 4 ? "爆" : "");
    const start = fixture(hands, deck);
    const bombs = start.deck.filter((card) => card.kind === "bomb").map((card) => card.id);
    const rolls = c.rolls.slice();
    const t = new Trace(start, tape(rolls));
    const move = command(t.s, A, { type: "transfer", target: B });
    t.apply(game.reduce(t.s, move, t.context(0)));
    c.run(t);
    const effects = t.events.flatMap((e) => e.effects);
    expect(effects.filter((e) => e.type === "draw").map((e) => e.seat)).toEqual([c.draw]);
    expect(
      effects
        .filter((e) => e.type === "remove")
        .map((e) => bombs.indexOf(e.card.id) + 1)
        .join(""),
    ).toBe(c.removed);
    expect(
      t.s.deck
        .map((card) => (card.kind === "bomb" ? bombs.indexOf(card.id) + 1 : glyph(card)))
        .join(""),
    ).toBe(c.deck);
    expect(t.s.players.filter((p) => p.out).map((p) => show(p.sealed))).toEqual(c.sealed);
    expect(t.s.players.find((p) => p.out === "blast")?.seat).toBe(c.blast);
    expect(t.s.eliminated).toHaveLength(1);
    expect(rolls).toEqual([]);
    if (t.s.phase.type === "end") {
      expect(game.finish(t.s)?.winner).toBe(c.next);
    } else {
      expect(t.s.phase.type).toBe("act");
      expect(t.s.turn).toBe(c.next);
    }
    const base = game.snapshot(start);
    expect(replay(base, t.events)).toEqual(t.s);
    const rebuilt = t.events.toReversed().sort((a, b) => a.seq - b.seq);
    expect(replay(base, rebuilt)).toEqual(t.s);
    for (const e of t.events) {
      if (e.op.type === "move")
        expect(game.reduce(t.s, e.op.command, t.context(t.s.now))).toBeNull();
      if (e.op.type === "timeout")
        expect(game.timeout(t.s, e.op.timer, t.context(t.s.now))).toBeNull();
      if (e.op.type === "leave") expect(game.leave(t.s, e.op.seats, t.context(t.s.now))).toBeNull();
    }
  });
}

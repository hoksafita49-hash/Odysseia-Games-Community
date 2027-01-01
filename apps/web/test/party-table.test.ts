import { expect, test } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FogTable from "../src/fog-harbor/FogTable.vue";
import { receiver } from "../src/fog-harbor/projection.js";
import { type FogDelivery, fogTable } from "../src/fog-harbor/table.js";
import { type FreeRoom, matchesRoom } from "../src/free-room.js";
import { fogCue, fuseTone } from "../src/party/cues.js";
import { type PartyFrame, validPartyFrame } from "../src/party/frame.js";
import PartyOutcome from "../src/party/PartyOutcome.vue";
import PartyTable from "../src/party/PartyTable.vue";

const roomId = "合成房";
const gameId = "合成局";
const epoch = 2;
const clock = { now: 1000, deadline: 31000, version: 3 };
const seats = Array.from({ length: 4 }, (_, seat) => ({ name: `合成席${seat}`, offline: false }));
const fog = {
  game: "fog",
  epoch,
  seats,
  clock,
  view: {
    roomId,
    gameId,
    self: 0,
    ruleVersion: "fog-harbor-draft-2",
    stateVersion: 3,
    clock: { now: 1000, deadline: 31000 },
    result: null,
    game: {
      phase: "play",
      round: 1,
      target: "moon",
      actor: 0,
      last: null,
      reveal: null,
      players: ([0, 1, 2, 3] as const).map((seat) => ({
        seat,
        active: true,
        count: seat === 0 ? 1 : 5,
        remainingFuses: 3,
      })),
      hand: [{ id: "本人实体", rank: "moon" }],
      legal: ["play"],
      ownFuses: [1, 2, 3],
    },
  },
} satisfies PartyFrame;
const fuse = {
  game: "fuse",
  epoch,
  seats: seats.slice(0, 3),
  clock,
  view: {
    gameId,
    ruleVersion: "fuse-round-1",
    baseVersion: 3,
    phase: "act",
    stage: "turn",
    direction: 1,
    remaining: 4,
    bombs: 2,
    actor: 0,
    deadline: 31000,
    turn: { seat: 0, kind: "normal", extraBySeat: [0, 0, 0] },
    players: [0, 1, 2].map((seat) => ({ seat, count: 1, out: null, offline: false })),
    self: {
      seat: 0,
      hand: [{ kind: "peek", id: 5 }],
      actions: [{ type: "draw" }, { type: "peek", id: 5 }],
      peek: null,
      prediction: null,
    },
  },
} satisfies PartyFrame;
function accepts(frame: unknown, self: number | null = 0) {
  return validPartyFrame(frame, roomId, gameId, self, epoch, 3);
}
function html(frame: PartyFrame, self: number | null = 0) {
  return renderToString(
    createSSRApp({ render: () => h(PartyTable, { frame, roomId, gameId, self, blocked: false }) }),
  );
}

test("派对旁观只渲染公开牌桌，不能把旁观当成零号席或复用本人帧", async () => {
  const { ownFuses, ...visible } = fog.view.game;
  const game = { ...visible, hand: [], legal: [] };
  const tavern = { ...fog, view: { ...fog.view, self: null, game } } satisfies PartyFrame;
  const cat = { ...fuse, view: { ...fuse.view, self: null } } satisfies PartyFrame;
  for (const f of [tavern, cat]) {
    expect(accepts(f, null)).toBe(true);
    expect(accepts(f, 0)).toBe(false);
    expect(accepts(f, -1)).toBe(false);
    expect(accepts({ ...f, clock: { ...clock, deadline: 16000 } }, null)).toBe(false);
  }
  for (const f of [fog, fuse]) {
    expect(accepts(f, null)).toBe(false);
    expect(await html(f, null)).toContain("等待牌桌同步");
  }
  const page = await html(tavern, null);
  const controls = page.match(/<section class="fh-controls"[^>]*>[\s\S]*?<\/section>/)?.[0];
  expect(controls).toContain('aria-label="公开观战"');
  expect(controls).not.toContain("<button");
  expect(page).toContain("合成席0行动中");
  expect(page).not.toMatch(/我的手牌|本手操作|本人实体|fh-options|fh-red/);
  for (const field of [{ ownFuses }, { hand: fog.view.game.hand }, { legal: ["play"] }]) {
    expect(
      accepts({ ...tavern, view: { ...tavern.view, game: { ...game, ...field } } }, null),
    ).toBe(false);
  }
  const workshop = await html(cat, null);
  expect(workshop).toContain("仅查看公开牌桌");
  expect(workshop).not.toMatch(/我的手牌|fw-actions|fw-note|fw-insertion|fw-targets/);
});

test("派对旁观拒绝炸弹猫私有选人、给牌和侦查信息，公开拆除与回插只读", async () => {
  const view = { ...fuse.view, self: null };
  for (const stage of ["delegate-target", "request-target", "swap-target", "give"]) {
    expect(accepts({ ...fuse, view: { ...view, stage } }, null)).toBe(false);
  }
  for (const field of [{ peek: ["bomb"] }, { prediction: { depth: 1 } }, { actions: [] }]) {
    expect(accepts({ ...fuse, view: { ...view, ...field } }, null)).toBe(false);
  }
  for (const stage of ["defuse", "reinsert"] as const) {
    const f = { ...fuse, view: { ...view, stage, bombs: 1 } };
    expect(accepts(f, null)).toBe(true);
    const page = await html(f, null);
    expect(page).toContain("仅查看公开牌桌");
    expect(page).not.toMatch(/请选择拆除|秘密放回位置|fw-actions/);
  }
});

test("雾港只放行同一行动窗一次正式宽限，不重置补帧时钟", () => {
  const a = { epoch, roomId, gameId, seat: 0 } as const;
  const frame = fogTable().sync(a, { epoch, room: fog.view });
  if (!frame) throw Error("合成帧无效");
  const accept = receiver();
  expect(accept(a, frame, 0)?.end).toBe(30000);
  const grace = { ...frame, clock: { now: 2000, deadline: 91000 } };
  expect(accept(a, grace, 1000)?.end).toBe(90000);
  expect(accept(a, grace, 2000)?.end).toBe(90000);
  expect(accept(a, { ...grace, clock: { now: 3000, deadline: 151000 } }, 2000)).toBeNull();
  expect(accept(a, frame, 2000)).toBeNull();
});

test("统一房接收端核对本席、代次、局号、本人版和公开字段", async () => {
  for (const f of [fog, fuse]) {
    expect(accepts(f)).toBe(true);
    expect(await html(f)).toContain('aria-label="我的手牌"');
    expect(accepts(f, 1)).toBe(false);
    expect(accepts({ ...f, epoch: 1 })).toBe(false);
    expect(accepts({ ...f, view: { ...f.view, gameId: "旧局" } })).toBe(false);
    expect(accepts({ ...f, clock: { ...clock, version: 4 } })).toBe(false);
    expect(accepts({ ...f, view: { ...f.view, journal: [] } })).toBe(false);
    expect(accepts({ ...f, seats: f.seats.map((s) => ({ ...s, hand: [] })) })).toBe(false);
    expect(accepts({ ...f, clock: { ...clock, deadline: null } })).toBe(true);
  }
  expect(validPartyFrame(fog, "另一房", gameId, 0, epoch, 3)).toBe(false);
});

test("雾港本人和工坊同版宽限按各自投影校时，淘汰席不能接收旧手牌", async () => {
  const grace = { ...clock, deadline: 91000 };
  const updated = {
    ...fog,
    clock: grace,
    view: { ...fog.view, clock: { now: 1000, deadline: 91000 } },
  };
  expect(accepts(updated)).toBe(true);
  expect(accepts({ ...fog, clock: grace })).toBe(false);
  expect(accepts({ ...fuse, clock: grace, view: { ...fuse.view, deadline: 91000 } })).toBe(true);
  expect(accepts({ ...fuse, clock: grace })).toBe(false);
  const { ownFuses, ...visible } = fog.view.game;
  const game = {
    ...visible,
    actor: 1 as const,
    hand: [],
    legal: [],
    players: visible.players.map((p) => (p.seat ? p : { ...p, count: 0, active: false })),
  };
  const out = { ...fog, view: { ...fog.view, game } };
  expect(accepts(out)).toBe(true);
  expect(await html(out)).not.toContain('aria-label="我的手牌"');
  expect(accepts({ ...out, view: { ...out.view, game: { ...game, ownFuses } } })).toBe(false);
  expect(
    accepts({ ...out, view: { ...out.view, game: { ...game, hand: fog.view.game.hand } } }),
  ).toBe(false);
});

test("工坊仅认当前授权的实体、目标和全部回插间隙，出局后不留私有面板", async () => {
  const withSelf = (extra: object) => ({
    ...fuse,
    view: { ...fuse.view, self: { ...fuse.view.self, ...extra } },
  });
  expect(accepts(withSelf({ actions: [{ type: "peek", id: 6 }] }))).toBe(false);
  expect(accepts(withSelf({ actions: [{ type: "give-random" }] }))).toBe(false);
  const out = {
    ...fuse,
    view: {
      ...fuse.view,
      actor: 1,
      turn: { ...fuse.view.turn, seat: 1 },
      players: fuse.view.players.map((p) =>
        p.seat ? p : { ...p, count: 0, out: "exit" as const },
      ),
      self: null,
    },
  };
  expect(accepts(out)).toBe(true);
  expect(accepts({ ...out, view: { ...out.view, self: fuse.view.self } })).toBe(false);
  const publicTable = await html(out);
  expect(publicTable).not.toContain('aria-label="我的手牌"');
  expect(publicTable).not.toContain('class="fw-actions"');
  const back = {
    ...fuse,
    view: {
      ...fuse.view,
      stage: "reinsert" as const,
      bombs: 1,
      self: {
        ...fuse.view.self,
        actions: [1, 2, 3, 4, 5].map((position) => ({ type: "reinsert" as const, position })),
      },
    },
  };
  expect(accepts(back)).toBe(true);
  expect(await html(back)).toContain("秘密放回位置");
  expect(
    accepts({
      ...back,
      view: {
        ...back.view,
        self: { ...back.view.self, actions: [{ type: "reinsert", position: 6 }] },
      },
    }),
  ).toBe(false);
  const targets = {
    ...fuse,
    view: {
      ...fuse.view,
      stage: "request-target",
      self: {
        ...fuse.view.self,
        hand: [{ kind: "request", id: 5 }],
        actions: [{ type: "request-target", id: 5, target: 2 }],
      },
    },
  };
  expect(accepts(targets)).toBe(true);
  expect(
    accepts({
      ...targets,
      view: {
        ...targets.view,
        self: { ...targets.view.self, actions: [{ type: "request-target", id: 5, target: 0 }] },
      },
    }),
  ).toBe(false);
});

test("雾港仅新公开动作触发反馈，重连、跨版和未剪线的离席静默", () => {
  const first = fogTable().sync({ epoch, roomId, gameId, seat: 0 }, { epoch, room: fog.view });
  if (!first) throw Error("合成帧无效");
  const played = { ...first, actor: 3, stateVersion: 4, last: { seat: 0, count: 1 } } as const;
  expect(fogCue(first, played)?.effect).toBe("fh-deal");
  expect(fogCue(played, structuredClone(played))).toBeNull();
  expect(fogCue(first, { ...played, epoch: epoch + 1 })).toBeNull();
  expect(fogCue(first, { ...played, stateVersion: 6 })).toBeNull();
  const reveal = {
    id: "本轮",
    round: 1,
    target: "moon",
    seat: 0,
    challenger: 3,
    cards: ["star"],
    penalized: 0,
    outcome: null,
  } as const;
  const cut = { ...played, phase: "cut", actor: 0, stateVersion: 5, last: null, reveal } as const;
  expect(fogCue(played, cut)?.effect).toBe("fh-turnover");
  const resolved = {
    ...cut,
    phase: "play",
    round: 2,
    stateVersion: 6,
    actor: 3,
    reveal: { ...reveal, outcome: { wire: null, eliminated: true } },
  } as const;
  const players = (remainingFuses: number) =>
    cut.players.map((p) =>
      p.seat !== 0
        ? p
        : {
            seat: p.seat,
            displayName: p.displayName,
            online: true,
            count: 0,
            active: false,
            remainingFuses,
          },
    );
  expect(fogCue(cut, { ...resolved, players: players(3) })).toBeNull();
  expect(fogCue(cut, { ...resolved, players: players(2) })?.effect).toBe("fh-splashed");
  const safeExit = { ...reveal, outcome: { wire: null, eliminated: false } } as const;
  expect(fogCue(cut, { ...resolved, reveal: safeExit, players: players(2) })?.effect).toBe("");
});

test("雾港待剪超时离席，重发牌后保留公开裁决，不在座位上显示彩漆", async () => {
  const game = {
    ...fog.view.game,
    round: 2,
    players: fog.view.game.players.map((p) =>
      p.seat === 3 ? { ...p, count: 0, active: false } : p,
    ),
    reveal: {
      round: 1,
      target: "sun",
      seat: 3,
      challenger: 2,
      cards: ["star"],
      penalized: 3,
      eliminated: true,
    },
  } as const;
  const frame = { ...fog, view: { ...fog.view, game } };
  expect(accepts(frame)).toBe(true);
  const table = await html(frame);
  expect(table).toContain("质疑");
  expect(table).not.toContain('class="fh-paint"');
  const safe = {
    ...game,
    players: game.players.map((p) => (p.seat === 3 ? { ...p, remainingFuses: 2 } : p)),
    reveal: { ...game.reveal, eliminated: false },
  };
  const resumed = { ...fog, view: { ...fog.view, game: safe } };
  expect(accepts(resumed)).toBe(true);
  expect(await html(resumed)).not.toContain('class="fh-paint"');
});

test("雾港离席直接终局只展示被质疑的公开牌和裁决，不能借结果帧带入私牌", async () => {
  const reveal = {
    target: "moon",
    seat: 0,
    challenger: 3,
    cards: ["moon", "wild", "star"],
    penalized: 0,
  } as const;
  const room = {
    epoch,
    game: "fog",
    gameId,
    roomId,
    mode: "free",
    version: 6,
    readyEpoch: 1,
    phase: "finished",
    self: 3,
    host: 3,
    summary: "本局获胜",
    timing: "标准",
    members: [{ seat: 3, displayName: "本席", ready: false, online: true, reconnectUntil: null }],
    partyResult: { winner: 3, paint: null, reveal },
  } as const satisfies FreeRoom;
  expect(matchesRoom(room, epoch)).toBe(true);
  const wrong = { ...reveal, hand: ["moon"] };
  expect(matchesRoom({ ...room, partyResult: { ...room.partyResult, reveal: wrong } }, epoch)).toBe(
    false,
  );
  expect(matchesRoom({ ...room, game: "fuse" }, epoch)).toBe(false);
  const page = await renderToString(
    createSSRApp({
      render: () =>
        h(PartyOutcome, {
          game: "fog",
          winner: 3,
          self: 3,
          paint: null,
          animate: false,
          winnerName: "本席",
          reveal,
        }),
    }),
  );
  expect(page).toContain("魔术师");
  expect(page).toContain("1 号位受罚");
  expect(page).not.toContain("剪中");
});

test("雾港公开终帧只证实翻牌，实际剪中时由服务端结算标识触发彩漆", async () => {
  const room: FogDelivery["room"] = {
    roomId,
    gameId,
    self: null,
    ruleVersion: "fog-harbor-draft-2",
    stateVersion: 12,
    clock: null,
    result: { reason: "last", winner: 3 },
    game: {
      phase: "finished",
      target: "moon",
      round: 3,
      actor: null,
      last: null,
      hand: [],
      legal: [],
      players: fog.view.game.players.map((p) => ({
        ...p,
        active: p.seat === 3,
        count: 0,
        remainingFuses: p.seat === 0 ? 2 : 3,
      })),
      reveal: {
        round: 3,
        target: "moon",
        seat: 0,
        challenger: 3,
        cards: ["star", "wild"],
        penalized: 0,
        eliminated: true,
      },
    },
  };
  const page = await renderToString(
    createSSRApp({
      render: () =>
        h(FogTable, {
          audience: { roomId, gameId, seat: null, epoch },
          delivery: { epoch, room },
          blocked: true,
        }),
    }),
  );
  for (const marker of ["4 号位 获胜", 'class="fh-flip"', "fh-still"])
    expect(page).toContain(marker);
  expect(page).toContain('<span class="fh-sr">魔术师</span>');
  expect(page).not.toMatch(/<button|fh-paint|fh-splashed|fh-turnover|我的手牌|万能/);
  const confirmed = await renderToString(
    createSSRApp({
      render: () =>
        h(PartyOutcome, {
          game: "fog",
          winner: 3,
          self: 3,
          paint: 0,
          animate: true,
          winnerName: "本席",
        }),
    }),
  );
  expect(confirmed).toContain("1 号位剪中触发线");
  expect(confirmed).toContain('class="splash"');
});

test("工坊本人获得操作权只响一次，重复、缺帧、离线和改牌面不发声", () => {
  const current = fuse.view;
  const before = {
    ...current,
    baseVersion: 2,
    actor: 1,
    turn: { ...current.turn, seat: 1 },
    self: { ...current.self, actions: [] },
  };
  expect(fuseTone(before, current, 0)).toBeDefined();
  expect(fuseTone(current, structuredClone(current), 0)).toBeUndefined();
  expect(fuseTone(before, { ...current, baseVersion: 4 }, 0)).toBeUndefined();
  expect(
    fuseTone(
      { ...before, players: before.players.map((p) => ({ ...p, offline: p.seat === 0 })) },
      current,
      0,
    ),
  ).toBeUndefined();
  expect(
    fuseTone(current, { ...current, baseVersion: 4, self: { ...current.self, peek: ["bomb"] } }, 0),
  ).toBeUndefined();
});

test("雾港魔术礼帽保留原图，手牌可访问名使用定稿牌名", async () => {
  const game = { ...fog.view.game, hand: [{ id: "本人实体", rank: "wild" as const }] };
  const page = await html({ ...fog, view: { ...fog.view, game } });
  expect(page).toContain('class="fh-card wild"');
  expect(page).toContain('aria-label="第1张，魔术师"');
  expect(page).not.toContain("万能");
});

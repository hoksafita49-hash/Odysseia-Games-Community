// 仅一次六款混合档。所有桌共用一个实例和同一时钟，每席独立登录和持有连接。
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { socialLoad, webLoad } from "./club.mjs";
import { pickSeat } from "./play.mjs";
import { openingBroadcast, spectators } from "./spectators.mjs";

export const playerTiers = Object.freeze([50, 100, 200, 300, 500, 1000]);
// 主入口、观战装配和性能采样共用同一参数白名单。新档仅限原合成身份宿主。
export function capacityArgs([count, ...rest]) {
  if (!playerTiers.some((n) => String(n) === count)) return null;
  const soak = rest[0] === "--soak=300";
  if (soak) rest.shift();
  const watching = rest[0] === "--watch",
    lobby = rest[0] === "--lobby",
    recycle = rest[0] === "--recycle";
  const isolated = watching || lobby;
  if (isolated || recycle) rest.shift();
  const talk = isolated && rest[0] === "--talk";
  if (talk) rest.shift();
  return rest.length ? null : { soak, watching, lobby, recycle, isolated, talk };
}
const width = 12;
const sizes = { d1: 3, x1: 2, m1: 4, m2: 4, fuse: 5, fog: 4 };
const games = Object.keys(sizes);
const offers = games.map((game) => ({ game, mode: "free", preset: "standard", label: "标准" }));
function check(value) {
  if (!value) throw Error("六款容量校验未通过");
}

export function planSix(total) {
  check(playerTiers.includes(total));
  const identities = [],
    tables = [];
  for (let index = 0; identities.length < total; index++) {
    const game = games[index % games.length];
    const count = sizes[game],
      offset = identities.length;
    // 最后一组仍需整桌，不能剩下一位观众来凑在线数。
    if (count > total - offset || total - offset - count === 1) continue;
    const group = Array.from({ length: count }, (_, i) => ({
      id: String(8200000000000200n + BigInt(offset + i)),
      username: `合成席${offset + i}`,
    }));
    identities.push(...group);
    tables.push({ game, count, offset, identities: group, clients: [] });
  }
  check(new Set(identities.map((u) => u.id)).size === total);
  return { identities, tables };
}

export function distribution(samples) {
  const ordered = [...samples].sort((a, b) => a - b);
  const at = (q) =>
    ordered.length ? Math.ceil(100 * ordered[Math.ceil(ordered.length * q) - 1]) / 100 : null;
  const sum = samples.reduce((a, b) => a + b, 0);
  return {
    n: ordered.length,
    sum,
    mean: ordered.length ? sum / ordered.length : null,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: at(1),
  };
}

// 恢复期间可能正常跨过响应截止。仅在同一命令版核对原席内容，绝不将样本写入报告。
function personal({ game, self, frame: { view: v } }) {
  if (game === "x1") return [v.board, v.line];
  if (game === "m1" || game === "m2") return [v.mine?.hand, v.mine?.locked];
  if (game === "fog") return [v.game.hand, v.game.ownFuses];
  if (game === "fuse") {
    // 只比较稳定的当事席投影。离线宽限、时钟与其他席在线状态可以变化。
    check(
      v.self === null ||
        (v.self?.seat === self &&
          Array.isArray(v.self.hand) &&
          Array.isArray(v.self.actions) &&
          Object.hasOwn(v.self, "peek") &&
          Object.hasOwn(v.self, "prediction")),
    );
    return [v.stage, v.actor, v.self];
  }
  return [v.self?.hand, v.self?.choice];
}

function activePlayer({ game, self, frame: { view: v } }) {
  if (game === "fog") return v.game.players.some((p) => p.seat === self && p.active);
  if (game === "m1" || game === "m2") return Boolean(v.mine);
  return game === "x1" || Boolean(v.self);
}

// 首发四款复用原首步；另外两款仅选择本人视角的合法首步。
function first(game, rooms, { opening, mahjong }) {
  const views = rooms.map((r) => r.frame.view);
  if (game === "fuse") {
    const i = views[0].actor;
    const actions = views[i].self.actions;
    return [i, actions.find((a) => a.type === "draw") ?? actions[0]];
  }
  if (game === "fog") {
    const i = views[0].game.actor;
    const { hand, legal } = views[i].game;
    check(legal.includes("play"));
    return [i, { type: "play", cardIds: [hand[0].id] }];
  }
  return opening(game, views, mahjong);
}

function until(socket, event, match, start) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer);
      socket.off(event, received);
      socket.off("connect_error", fail);
      if (error) reject(error);
      else resolve();
    }
    const fail = () => finish(Error("连接未恢复"));
    const received = (data) => {
      try {
        if (match(data)) finish();
      } catch {
        fail();
      }
    };
    const timer = setTimeout(fail, 5000);
    socket.on(event, received);
    socket.on("connect_error", fail);
    try {
      start();
    } catch {
      fail();
    }
  });
}

export function workload(
  { identities, tables, viewers },
  {
    soak = false,
    recycle = false,
    lobby = false,
    talk = false,
    now = () => performance.now(),
    sleep = wait,
  } = {},
) {
  const samples = new Map();
  const recent = [],
    watchRecent = [];
  const sockets = new Set(),
    loggedIn = new Set(),
    online = new Set(),
    connected = new Set(),
    pending = new Set();
  const stats = {
    profile: soak ? "300s" : "20s",
    target: identities.length,
    uniqueAccounts: 0,
    waveLimit: width,
    mix: {},
    peakOnline: 0,
    peakConnected: 0,
    peakTotalConnected: 0,
    broadcast: { expected: 0, received: 0, tables: 0 },
    connections: 0,
    unexpectedDisconnects: 0,
    commands: 0,
    acks: 0,
    pushes: 0,
    actions: 0,
    actionsByGame: {},
    sameVersionChecks: 0,
    fuseChecks: { sameVersion: 0, request: 0, peek: 0, prediction: 0 },
    recycle: { enabled: recycle, vacated: 0, rejoined: 0, refilled: 0 },
    advanced: 0,
    rematches: 0,
    rematchesByGame: Object.fromEntries(games.map((game) => [game, 0])),
    restoreAttempts: 0,
    restored: 0,
    windows: {},
    joined: 0,
    reconnects: 0,
    recovered: 0,
    validTables: 0,
    playing: 0,
    errors: {},
    denials: {},
    peakInFlight: {},
    elapsedMs: {},
    latencyMs: {},
  };
  check([viewers, lobby, recycle].filter(Boolean).length <= 1 && (!talk || viewers || lobby));
  const web = lobby ? webLoad(ask, tables, identities.length) : null;
  const social = talk ? socialLoad(ask, sample) : null;
  if (web) stats.lobby = web.metrics;
  if (social) stats.social = social.metrics;
  function whileConnected() {
    stats.peakTotalConnected = Math.max(
      stats.peakTotalConnected,
      connected.size + (watch?.connected() ?? 0),
    );
  }
  const watch = viewers
    ? spectators({ tables, viewers, offers, measure, recent: watchRecent, whileConnected })
    : null;
  if (watch) stats.watch = watch.stats;
  for (const game of games) stats.mix[game] = tables.filter((t) => t.game === game).length;
  let accepted = 0,
    attemptedActions = 0,
    tasksStarted = 0;
  const record = (key) => {
    stats.errors[key] = (stats.errors[key] ?? 0) + 1;
  };
  const markOnline = (socket) => {
    check(socket.connected && connected.has(socket));
    online.add(socket);
    stats.peakOnline = Math.max(stats.peakOnline, online.size);
  };
  let closing = false,
    phase = "assembly",
    protect = () => {};
  function healthy() {
    protect();
    watch?.healthy();
    check(!stats.unexpectedDisconnects && !social?.metrics.invalid);
  }
  const sink = {
    push(socket) {
      sockets.add(socket);
      socket.on("connect", () => {
        connected.add(socket);
        whileConnected();
        stats.connections++;
        stats.peakConnected = Math.max(stats.peakConnected, connected.size);
      });
      socket.on("disconnect", () => {
        connected.delete(socket);
        online.delete(socket);
        if (!pending.delete(socket) && !closing) stats.unexpectedDisconnects++;
      });
      socket.onAnyOutgoing((event, command) => {
        if (closing) return;
        stats.commands++;
        if (event === "room:command" && command?.type === "act") attemptedActions++;
      });
      socket.onAny(() => {
        if (!closing) stats.pushes++;
      });
    },
  };
  const inFlight = {};
  function sample(key, ms) {
    if (!samples.has(key)) samples.set(key, []);
    samples.get(key).push(ms);
  }
  async function measure(key, fn) {
    const start = performance.now();
    inFlight[key] = (inFlight[key] ?? 0) + 1;
    stats.peakInFlight[key] = Math.max(stats.peakInFlight[key] ?? 0, inFlight[key]);
    try {
      const result = await fn();
      sample(key, performance.now() - start);
      return result;
    } finally {
      inFlight[key]--;
    }
  }
  async function waves(key, tasks, run) {
    phase = key;
    const start = performance.now();
    try {
      // 每笔定向邀请同时写入冷却与最近邀请。为 16 条本机缓存队列保留原上限。
      const batchSize = (watch || web) && key === "join" ? 8 : width;
      for (let i = 0; i < tasks.length; i += batchSize) {
        healthy();
        const batch = tasks.slice(i, i + batchSize);
        tasksStarted += batch.length;
        const results = await Promise.allSettled(batch.map(run));
        for (const result of results) if (result.status === "rejected") record(key);
        // 同批必须收齐。出现一次失败即停止后续批次，不能以成功子集报告过档。
        check(!Object.hasOwn(stats.errors, key));
        healthy();
      }
    } finally {
      stats.elapsedMs[key] = (stats.elapsedMs[key] ?? 0) + Math.ceil(performance.now() - start);
    }
  }
  async function ask(metric, p, event, key, command, valid) {
    healthy();
    return measure(key, async () => {
      const start = performance.now();
      metric.commands++;
      const reply = await p.socket.timeout(5000).emitWithAck(event, command);
      recent.push(performance.now() - start);
      stats.acks++;
      metric.acks++;
      check(valid(reply));
      accepted++;
      metric.accepted++;
      return reply;
    });
  }
  async function send(p, command, empty = false) {
    healthy();
    const { type } = command;
    return measure(type, async () => {
      const start = performance.now();
      const reply = await p.socket.timeout(5000).emitWithAck("room:command", command);
      recent.push(performance.now() - start);
      stats.acks++;
      if (reply?.ok === false) {
        const code = [
          "STALE",
          "RATE_LIMITED",
          "UNAUTHORIZED",
          "ROOM_UNAVAILABLE",
          "AUTH_UNAVAILABLE",
          "UNAVAILABLE",
          "BAD_COMMAND",
        ].includes(reply.code)
          ? reply.code
          : "OTHER";
        stats.denials[code] = (stats.denials[code] ?? 0) + 1;
      }
      check(reply?.ok === true && (empty ? reply.room === null : reply.room));
      if (type === "sync")
        check(
          reply.scope === "full" &&
            isDeepStrictEqual(reply.offers, offers) &&
            (!web || reply.webLobby === true) &&
            (!(watch || web) ||
              (reply.viaDiscord === true &&
                reply.roomSocial === true &&
                !Object.hasOwn(reply, "watch"))),
        );
      accepted++;
      remember(p, reply.room);
      return reply.room;
    });
  }
  function remember(p, r) {
    p.latest = r;
    p.observed = now();
    p.pushes.length = 0;
    p.replies.length = 0;
  }
  function attach(p) {
    social?.attach(p.socket);
    p.socket.on("room:state", (r) => remember(p, r));
  }
  function seat(t, r, i, playing) {
    check(
      r.game === t.game &&
        r.roomId === t.id &&
        r.self === i &&
        r.members.length === t.count &&
        r.members.every(
          (m, j) => m.online && m.seat === j && m.displayName === t.identities[j].username,
        ) &&
        (playing
          ? r.phase === "playing" &&
            r.gameId === t.gameId &&
            r.frame.game === t.game &&
            r.frame.view.gameId === t.gameId &&
            r.epoch === t.epoch &&
            r.frame.epoch === r.epoch &&
            Number.isSafeInteger(r.stateVersion)
          : r.phase === "waiting" && r.gameId === null),
    );
  }
  async function read(t, i, playing = true) {
    const p = t.clients[i];
    const room = await send(p, { type: "sync" });
    seat(t, room, i, playing);
    markOnline(p.socket);
    return room;
  }
  async function act(t, i, action, room) {
    const actionId = randomUUID();
    const reply = await send(t.clients[i], {
      type: "act",
      gameId: t.gameId,
      roomId: t.id,
      expectedVersion: room.stateVersion,
      actionId,
      action,
    });
    check(
      reply.gameId === t.gameId &&
        reply.roomId === t.id &&
        reply.self === i &&
        reply.epoch === t.epoch,
    );
    t.actions.push({
      actor: t.identities[i].id,
      action: actionId,
      room: t.id,
      game: t.game,
      round: t.gameId,
    });
    stats.actions++;
    stats.actionsByGame[t.game] = (stats.actionsByGame[t.game] ?? 0) + 1;
  }
  async function open(t, lab, again = false) {
    const old = t.gameId;
    const reference = again ? t.clients[0].latest : null;
    for (const [i, p] of t.clients.entries()) {
      const submit = () =>
        send(p, {
          ...(again ? { type: "again" } : { type: "ready", ready: true }),
          actionId: randomUUID(),
          roomId: t.id,
          gameId: old ?? null,
          readyEpoch: again ? reference.readyEpoch : t.readyEpoch,
        });
      const room =
        i === t.count - 1
          ? await openingBroadcast(t, submit, seat, stats.broadcast, sample)
          : await submit();
      if (i === t.count - 1) {
        check(room.gameId && room.gameId !== old);
        t.gameId = room.gameId;
        t.epoch = room.epoch;
        seat(t, room, i, true);
      } else if (again) {
        check(
          room.phase === "finished" &&
            room.self === i &&
            room.roomId === t.id &&
            room.gameId === old,
        );
      } else seat(t, room, i, false);
    }
    if (again) {
      stats.rematches++;
      stats.rematchesByGame[t.game]++;
    }
    const before = [];
    for (let i = 0; i < t.count; i++) before.push(await read(t, i));
    const [actor, action] = first(t.game, before, lab);
    check(action);
    await act(t, actor, action, before[actor]);
  }
  async function turn(t, lab) {
    const peers = t.clients;
    if (peers.every((p) => p.latest?.phase === "finished")) return open(t, lab, true);
    for (const [i, p] of peers.entries()) {
      const r = p.latest;
      if (r?.phase !== "playing" || r.gameId !== t.gameId || r.epoch !== t.epoch) continue;
      seat(t, r, i, true);
      // 响应接近结束时等待权威推送。已提交的私锁不重复提交。
      const c = r.frame.clock;
      if (c?.deadline != null && c.deadline - c.now - (now() - p.observed) < 500) continue;
      const action = pickSeat(r, lab.mahjong);
      if (action) return act(t, i, action, r);
    }
  }
  async function sustain(key, seconds, lab) {
    const prior = tables.map((t) => t.actions.length);
    const pushes = tables.map((t) => watch?.count(t) ?? 0);
    const watched = () => tables.filter((t, i) => watch.count(t) > pushes[i]).length;
    const spectatorStart = watch?.stats.broadcasts ?? 0;
    const start = now(),
      count = stats.actions,
      messages = counters().messages;
    const summary = { seconds, cycles: 0 };
    stats.windows[key] = summary;
    try {
      while (now() - start < seconds * 1000) {
        const tick = now();
        await waves(key, tables, (t) => turn(t, lab));
        summary.cycles++;
        const remaining = Math.min(tick + 1500, start + seconds * 1000) - now();
        if (remaining > 0) await sleep(remaining);
      }
    } finally {
      summary.ms = Math.ceil(now() - start);
      summary.actions = stats.actions - count;
      summary.messages = counters().messages - messages;
      if (watch) {
        summary.watchBroadcasts = watch.stats.broadcasts - spectatorStart;
        summary.watchedInWindow = watched();
      }
      summary.activeTables = tables.filter((t, i) => t.actions.length > prior[i]).length;
    }
    // 四川换三张全员私锁后仍须等满 20 秒，不能提前决议或把空闲窗误计成已续手。
    // 私锁、透视等不应导致公开推送。观战档为首个可见变化保留独立等待，绝不催开私窗。
    const waiting = () =>
      tables.filter(
        (t, i) => t.actions.length === prior[i] || (watch && watch.count(t) === pushes[i]),
      );
    const tail = now();
    while (waiting().length && now() - tail < 22000) {
      await waves(`${key}Tail`, waiting(), (t) => turn(t, lab));
      if (waiting().length) await sleep(500);
    }
    summary.tailMs = Math.ceil(now() - tail);
    if (watch) {
      summary.watchedTables = watched();
      stats.watch.missing += tables.length - summary.watchedTables;
      summary.watchTailBroadcasts =
        watch.stats.broadcasts - spectatorStart - summary.watchBroadcasts;
      check(summary.watchedTables === tables.length);
    }
    summary.continued = tables.length - waiting().length;
    check(summary.continued === tables.length);
    // 终局后按已有协议同桌再开，停点及终检只接收完整局中桌。
    await waves("boundary", tables, async (t) => {
      const room = await send(t.clients[0], { type: "sync" });
      check(room.roomId === t.id && room.gameId === t.gameId && room.epoch === t.epoch);
      if (room.phase === "finished") await open(t, lab, true);
      else seat(t, room, 0, true);
    });
  }
  function counters() {
    let playing = 0,
      activePlayers = 0,
      active = 0;
    for (const t of tables) {
      let seated = 0;
      for (const p of t.clients)
        if (p && online.has(p.socket) && p.latest?.phase === "playing") {
          seated++;
          if (activePlayer(p.latest)) activePlayers++;
        }
      if (seated === t.count) active++;
      playing += seated;
    }
    return {
      phase,
      online: online.size,
      connected: connected.size,
      watchOnline: watch?.online() ?? 0,
      watchConnected: watch?.connected() ?? 0,
      watchBroadcasts: watch?.stats.broadcasts ?? 0,
      watchMessages: watch?.messages() ?? 0,
      watchInvalid: watch?.stats.invalid ?? 0,
      watchDisconnects: watch?.stats.unexpectedDisconnects ?? 0,
      playing,
      activePlayers,
      tables: active,
      actions: stats.actions,
      messages: stats.commands + stats.acks + stats.pushes,
      failures: Object.values(stats.errors).reduce((a, b) => a + b, 0),
      unexpectedDisconnects: stats.unexpectedDisconnects,
    };
  }
  async function run(lab) {
    protect = lab.protect ?? protect;
    const all = tables.flatMap((t) => t.identities.map((_, i) => ({ t, i })));
    check(Boolean(watch) === Boolean(lab.watch));
    const common = {
      app: lab.app,
      origin: lab.origin,
      front: lab.front,
      offers,
      plans: offers,
      viaDiscord: !!watch,
      roomSocial: !!watch,
      webLobby: lobby,
    };
    await waves("login", all, async ({ t, i }) => {
      const p = await measure("login", () =>
        lab.peer(
          {
            ...common,
            plan: t,
            issue: (game, seat, url) => {
              check(game === t.game && seat === i);
              return lab.issue(t.offset + i, url);
            },
          },
          i,
          sink,
        ),
      );
      // 原 peer 已用首个 sync 核实完整目录、本人身份和空座。
      stats.acks++;
      accepted++;
      loggedIn.add(t.identities[i].id);
      stats.uniqueAccounts = loggedIn.size;
      markOnline(p.socket);
      attach(p);
      t.clients[i] = p;
    });
    if (watch) await waves("watchLogin", tables, (t) => watch.login(t, lab, common));
    if (web) {
      await waves("areas", all, ({ t, i }) => web.areas(t.clients[i]));
      await waves("idle", all, ({ t, i }) => web.idle(t.clients[i]));
    }
    await waves("create", tables, async (t) => {
      if (web) return web.enter(t, 0);
      if (watch) {
        t.id = await measure("teamCreate", () => lab.watch.create(t));
        return;
      }
      const room = await send(t.clients[0], {
        type: "create",
        game: t.game,
        mode: "free",
        preset: "standard",
        actionId: randomUUID(),
      });
      check(room.self === 0 && room.locator && room.game === t.game && room.phase === "waiting");
      t.id = room.roomId;
      t.locator = room.locator;
    });
    check(tables.every((t) => t.id) && new Set(tables.map((t) => t.id)).size === tables.length);
    if (web)
      await waves(
        "browse",
        all.filter((p) => p.i > 0),
        ({ t, i }) => web.browse(t.clients[i]),
      );
    // 跨桌同时加入，同桌按固定顺序入席，预期席号无需按实测结果倒推。
    for (let seat = 1; seat < Math.max(...Object.values(sizes)); seat++) {
      await waves(
        "join",
        all.filter((p) => p.i === seat),
        async ({ t, i }) => {
          if (web) await web.enter(t, i);
          else
            await measure("join", async () =>
              t.clients[i].join(watch ? await lab.watch.invite(t, i) : t.locator),
            );
          stats.joined++;
        },
      );
    }
    await waves("waiting", all, async ({ t, i }) => {
      const room = await read(t, i, false);
      check(!room.locator && room.members.every((m) => !m.ready));
      if (i === 0) t.readyEpoch = room.readyEpoch;
      if (social) t.clients[i].waitingVersion = room.version;
    });
    if (social) {
      await waves("socialWaiting", tables, social.waiting);
      await waves("socialCheck", all, async ({ t, i }) => {
        const room = await read(t, i, false);
        check(
          Number.isSafeInteger(room.version) &&
            room.version === t.clients[i].waitingVersion &&
            room.readyEpoch === t.readyEpoch &&
            room.members.every((m) => !m.ready),
        );
      });
      social.verify();
    }
    if (recycle) {
      // 独立附加阶段。所有连接仍在线，同桌只退末席；先让全部空位同时存在，再补回原席。
      await waves("vacate", tables, async (t) => {
        const guest = t.clients.at(-1);
        t.leaveId = randomUUID();
        await send(guest, { type: "leave", roomId: t.id, gameId: null, actionId: t.leaveId }, true);
        await send(guest, { type: "sync" }, true);
        const vacancy = await send(t.clients[0], { type: "sync" });
        check(
          vacancy.roomId === t.id &&
            vacancy.game === t.game &&
            vacancy.gameId === null &&
            vacancy.phase === "waiting" &&
            vacancy.self === 0 &&
            vacancy.locator &&
            vacancy.locator !== t.locator &&
            vacancy.readyEpoch > t.readyEpoch &&
            vacancy.members.length === t.count - 1 &&
            vacancy.members.every(
              (m, i) =>
                m.seat === i && m.online && !m.ready && m.displayName === t.identities[i].username,
            ),
        );
        t.vacancyEpoch = vacancy.readyEpoch;
        t.locator = vacancy.locator;
        stats.recycle.vacated++;
      });
      check(connected.size === identities.length && online.size === identities.length);
      await waves("vacancy", [null], async () => lab.vacant());
      await waves("rejoin", tables, async (t) => {
        await measure("rejoin", () => t.clients.at(-1).join(t.locator));
        stats.recycle.rejoined++;
      });
      await waves("refilled", all, async ({ t, i }) => {
        const room = await read(t, i, false);
        check(
          !room.locator && room.readyEpoch > t.vacancyEpoch && room.members.every((m) => !m.ready),
        );
        t.refillEpoch ??= room.readyEpoch;
        check(room.readyEpoch === t.refillEpoch);
        if (i === 0) {
          t.readyEpoch = room.readyEpoch;
          stats.recycle.refilled++;
        }
      });
      check(stats.recycle.refilled === tables.length);
    }
    await waves("start", tables, async (t) => {
      t.actions = [];
      await open(t, lab);
    });
    check(new Set(tables.map((t) => t.gameId)).size === tables.length);
    if (watch) {
      await waves("watchJoin", tables, (t) => watch.join(t, lab));
      watch.assertActive(false);
    }
    if (social) await waves("socialPlaying", tables, social.playing);
    // 旁席确认服务端已落离线，再使用同一客户端重连。无接管、重登或自动重投。
    await waves("recover", tables, async (t) => {
      const i = t.count - 1,
        socket = t.clients[i].socket;
      stats.reconnects++;
      pending.add(socket);
      await measure("recover", async () => {
        await until(
          t.clients[0].socket,
          "room:state",
          (r) =>
            r?.roomId === t.id &&
            r.gameId === t.gameId &&
            r.members.some((m) => m.seat === i && !m.online),
          () => socket.disconnect(),
        );
        await until(
          socket,
          "connect",
          () => true,
          () => socket.connect(),
        );
        check((await read(t, i)).epoch === t.epoch);
      });
      stats.recovered++;
    });
    await waves("audit", all, async ({ t, i }) => {
      check((await read(t, i)).epoch === t.epoch);
    });
    social?.verify();
    check(
      stats.actions === tables.length &&
        stats.joined + tables.length === identities.length &&
        stats.recovered === tables.length &&
        stats.connections === identities.length + tables.length &&
        stats.uniqueAccounts === identities.length &&
        stats.commands === stats.acks &&
        pending.size === 0 &&
        online.size === identities.length &&
        connected.size === identities.length &&
        sockets.size === identities.length,
    );
    await sustain("sustain", soak ? 180 : 12, lab);
    await waves("checkpoint", all, async ({ t, i }) => {
      const room = await read(t, i);
      check(room.epoch === t.epoch);
      t.clients[i].before = room;
    });
    if (watch) {
      await waves("watchCheckpoint", tables, (t) => watch.verify(t, lab));
      watch.assertActive(false);
      watch.beginClose();
    }
    phase = "restart";
    check(connected.size === identities.length);
    for (const s of sockets) pending.add(s);
    const restartStart = performance.now();
    let target;
    try {
      target = await measure("restart", () => lab.restart());
    } finally {
      stats.elapsedMs.restart = Math.ceil(performance.now() - restartStart);
    }
    check(!connected.size && !pending.size && !online.size);
    sockets.clear();
    watch?.afterClose();
    for (const t of tables) t.epoch++;
    await waves("restore", all, async ({ t, i }) => {
      stats.restoreAttempts++;
      await measure("restore", async () => {
        const old = t.clients[i];
        const p = await old.resume(target);
        t.clients[i] = p;
        sink.push(p.socket);
        attach(p);
        await until(
          p.socket,
          "connect",
          () => true,
          () => p.socket.connect(),
        );
        const room = await send(p, { type: "sync" });
        // 同桌其余席可能还在重连。此处先核本席，整桌到齐后再核所有人。
        check(
          room.game === t.game &&
            room.roomId === t.id &&
            room.gameId === t.gameId &&
            room.epoch === t.epoch &&
            room.self === i &&
            room.phase === "playing" &&
            room.members.some((m) => m.seat === i && m.online) &&
            Number.isSafeInteger(room.stateVersion) &&
            room.stateVersion >= old.before.stateVersion,
        );
        if (room.stateVersion === old.before.stateVersion) {
          check(isDeepStrictEqual(personal(room), personal(old.before)));
          stats.sameVersionChecks++;
          if (t.game === "fuse") {
            const { self } = room.frame.view;
            stats.fuseChecks.sameVersion++;
            for (const key of ["request", "peek", "prediction"])
              if (self?.[key] != null) stats.fuseChecks[key]++;
          }
        } else stats.advanced++;
        markOnline(p.socket);
        stats.restored++;
      });
    });
    await waves("resumed", all, async ({ t, i }) => {
      check((await read(t, i)).epoch === t.epoch);
    });
    if (watch) {
      await waves("watchRestore", tables, (t) => watch.restore(t, lab, target, until));
      watch.assertActive(true);
    }
    await sustain("continued", soak ? 120 : 8, lab);
    await waves("final", all, async ({ t, i }) => {
      check((await read(t, i)).epoch === t.epoch);
    });
    if (watch) {
      await waves("watchFinal", tables, (t) => watch.verify(t, lab));
      watch.assertActive(true);
      check(
        stats.watch.verified === 2 * tables.length &&
          stats.peakTotalConnected === tables.length + identities.length,
      );
    }
    check(
      stats.broadcast.expected === stats.broadcast.received &&
        stats.broadcast.tables === tables.length + stats.rematches &&
        stats.connections === 2 * identities.length + tables.length &&
        stats.restored === identities.length &&
        stats.commands === stats.acks &&
        accepted === stats.commands &&
        attemptedActions === stats.actions &&
        stats.actions === tables.reduce((n, t) => n + t.actions.length, 0) &&
        online.size === identities.length &&
        connected.size === identities.length &&
        counters().tables === tables.length &&
        !pending.size &&
        !stats.unexpectedDisconnects,
    );
    stats.validTables = tables.length;
    stats.playing = online.size;
    stats.activePlayers = counters().activePlayers;
  }
  function finish() {
    for (const [key, values] of samples) stats.latencyMs[key] = distribution(values);
    stats.messages = stats.commands + stats.acks + stats.pushes;
    if (watch) stats.watch.messages = watch.messages();
    stats.totalMessages = stats.messages + (watch?.messages() ?? 0);
    stats.failures = counters().failures;
    const rate = (attempts, failed) => ({
      attempts,
      failed,
      rate: attempts ? failed / attempts : null,
    });
    // 使用已发出的实际条数。游戏动作是 Socket 命令的子集，分批任务含等待，三者不可相加。
    stats.operations = {
      socket: rate(stats.commands, stats.commands - accepted),
      actions: rate(attemptedActions, attemptedActions - stats.actions),
      tasks: rate(tasksStarted, stats.failures),
      recover: rate(stats.reconnects, stats.reconnects - stats.recovered),
      restore: rate(stats.restoreAttempts, stats.restoreAttempts - stats.restored),
    };
    for (const kind of ["lobby", "social"]) {
      const metric = stats[kind];
      if (metric) stats.operations[kind] = rate(metric.commands, metric.commands - metric.accepted);
    }
    if (watch)
      stats.operations.watchSocket = rate(
        stats.watch.commands,
        stats.watch.commands - stats.watch.accepted,
      );
    return stats;
  }
  return {
    run,
    finish,
    counters,
    takeTimings: () => recent.splice(0),
    takeWatchTimings: () => watchRecent.splice(0),
    beginClose() {
      if (!stats.validTables) stats.stoppedPhase = phase;
      closing = true;
      watch?.beginClose();
      phase = "close";
    },
    disconnect() {
      watch?.disconnect();
      for (const s of sockets) s.disconnect();
      check(!connected.size && !online.size);
    },
  };
}

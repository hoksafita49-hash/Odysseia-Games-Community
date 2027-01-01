// 仅离线替身，不启动服务或数据库。炸弹猫专项按需载入离线引擎。六桌各一桌检查统计与失败回收。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { distribution, planSix, workload } from "./mixed.mjs";
import { audit, checkpoint, inputs, vacancies } from "./six.mjs";

test("只接收一档数字、隔离标记和两行不同的合成输入", () => {
  const env = {
    NODE_ENV: "development",
    ODYSSEIA_PARTY_QA: "temporary",
    ODYSSEIA_CAPACITY_QA: "isolated",
  };
  const line = (c) => `${c.repeat(48)}\n`;
  const got = Buffer.from(line("a") + line("b"));
  let reads = 0;
  const read = () => {
    reads++;
    return got;
  };
  for (const args of [
    [],
    ["51"],
    ["0300"],
    ["301"],
    ["50", "100"],
    ["050"],
    ["50", "--soak=301"],
    ["50", "--recycle", "--recycle"],
    ["50", "--recycle", "--soak=300"],
    ["50", "--other"],
  ])
    assert.throws(() => inputs(args, env, false, read));
  assert.throws(() => inputs(["50"], env, true, read));
  assert.throws(() => inputs(["50"], { NODE_ENV: "development" }, false, read));
  assert.equal(reads, 0);
  for (const bad of [
    line("a"),
    line("b") + line("b"),
    line("A") + line("c"),
    `${line("a")}${line("b")}\n`,
  ])
    assert.throws(() => inputs(["50"], env, false, () => Buffer.from(bad)));
  for (const extras of [["--recycle"], ["--soak=300", "--recycle"]])
    assert.equal(
      inputs(["50", ...extras], env, false, () => Buffer.from(line("a") + line("b"))).AUTH_MODE,
      "discord-test",
    );
  for (const extras of [[], ["--soak=300"], ["--recycle"], ["--soak=300", "--recycle"]])
    assert.equal(
      inputs(["300", ...extras], env, false, () => Buffer.from(line("a") + line("b"))).AUTH_MODE,
      "discord-test",
    );
  const config = inputs(["50"], env, false, read);
  assert.equal(config.AUTH_MODE, "discord-test");
  assert.equal(
    inputs(["100", "--soak=300"], env, false, () => Buffer.from(line("d") + line("b"))).AUTH_MODE,
    "discord-test",
  );
  assert(got.every((b) => b === 0));
});

test("六档仅计算排桌，无剩余游客，P95/P99 取最近秩，空样本不报零", () => {
  for (const n of [50, 100, 200, 300, 500, 1000]) {
    const { identities, tables } = planSix(n);
    assert.equal(identities.length, n);
    assert.equal(new Set(identities.map((u) => u.id)).size, n);
    assert.equal(new Set(tables.map((t) => t.game)).size, 6);
    assert.deepEqual(
      tables.flatMap((t) => t.identities),
      identities,
    );
  }
  assert.deepEqual(distribution(Array.from({ length: 100 }, (_, i) => 100 - i)), {
    n: 100,
    sum: 5050,
    mean: 50.5,
    p50: 50,
    p95: 95,
    p99: 99,
    max: 100,
  });
  assert.equal(distribution([]).p99, null);
  assert.equal(distribution([]).sum, 0);
  assert.equal(distribution([]).mean, null);
  assert.equal(distribution([1.125, 2.25]).mean, 1.6875);
});

test("300 人按原顺序排满 82 桌，每席在本人所属桌内恰好出现一次", () => {
  const plan = planSix(300);
  assert.equal(plan.tables.length, 82);
  assert.deepEqual(workload(plan).finish().mix, {
    d1: 14,
    x1: 14,
    m1: 14,
    m2: 13,
    fuse: 14,
    fog: 13,
  });
  for (const table of plan.tables)
    assert.deepEqual(
      table.identities,
      plan.identities.slice(table.offset, table.offset + table.count),
    );
});

async function exercise(fault, scenario) {
  const tables = planSix(50).tables.slice(0, 6);
  const plan = { tables, identities: tables.flatMap((t) => t.identities) };
  let clock = 0,
    epoch = 1;
  const talking = scenario === "talk";
  const watching = scenario === "watch" || talking;
  const lobby = scenario === "lobby";
  if (watching) {
    const { addSpectators } = await import("./spectators.mjs");
    addSpectators(plan);
  }
  const run = workload(plan, {
    now: () => clock,
    talk: talking,
    lobby,
    recycle: scenario === "recycle",
    soak: scenario === "long",
    sleep: async (ms) => {
      clock += ms;
      if (scenario === "lock" && clock >= 12500) {
        for (const p of tables.find((t) => t.game === "m2").clients)
          p.latest.frame.view.mine.locked = null;
      }
    },
  });
  const privateFrames =
    scenario === "private" ? (await import("./fuse-recovery.mjs")).privateGive() : null;
  const offline = new Set();
  const viewers = new Map();
  const adapter = {
    ...(watching
      ? {
          watch: {
            create: async (t) => {
              await t.clients[0].join(t.game);
              return t.game;
            },
            invite: async (t) => t.game,
            ticket: async (t) => t.game,
            validate: (p) => p.self === null && p.secret === undefined,
          },
        }
      : {}),
    async vacant() {
      assert(
        tables.every((t) => t.vacant && t.leaveId && t.clients.every((p) => p.socket.connected)),
      );
      if (fault === "vacant") throw Error("未释放");
    },
    issue: (index) => index,
    opening: (game) => [0, { type: game }],
    async restart() {
      for (const t of tables) for (const p of t.clients) p.socket.disconnect();
      for (const viewer of viewers.values()) viewer.socket.disconnect();
      epoch++;
      return "restarted";
    },
    async peer({ plan: t, offers, issue, viaDiscord }, i, sink) {
      if (watching && sink) assert.equal(viaDiscord, true);
      if (t.viewerOnly) {
        assert.equal(issue(t.game, i), t.offset);
        const viewer = fakeViewer(t, offers, fault, epoch, sink);
        viewers.set(t.game, viewer);
        return viewer;
      }
      assert.equal(issue(t.game, i), t.offset + i);
      const state = () => ({
        roomId: t.game,
        gameId: t.started ? (t.reopened ? "second" : t.game) : null,
        epoch: epoch + Number(!!t.reopened),
        readyEpoch: t.refill ? 3 : t.vacant ? 2 : 1,
        locator: t.vacant && i === 0 ? (fault === "locator" ? t.game : `new${t.game}`) : null,
        stateVersion: 1,
        version: t.version ?? 1,
        phase: t.finished ? "finished" : t.started ? "playing" : "waiting",
        game: t.game,
        self: i,
        members: t.clients.slice(0, t.count - Number(!!t.vacant)).map((_, seat) => ({
          seat,
          online: true,
          ready: false,
          displayName: t.identities[seat].username,
        })),
        frame: {
          game: t.game,
          epoch: epoch + Number(!!t.reopened),
          view: {
            gameId: t.reopened ? "second" : t.game,
            actor: 0,
            phase: "rob",
            legal: i === 0 ? [{ from: "b0", to: "c2" }] : [],
            stage: "turn",
            mine: {
              actions: i === 0 ? [{ kind: "discard", tile: 12 }] : [],
              locked: scenario === "lock" && t.game === "m2" && clock < 12500 ? [1, 2, 3] : null,
            },
            self: { seat: i, hand: [], peek: null, prediction: null, actions: [{ type: "draw" }] },
            game: {
              actor: 0,
              legal: ["play"],
              hand: [{ id: 1 }],
              players: t.clients.map((_, seat) => ({ seat, active: true })),
            },
          },
        },
      });
      const socket = new EventEmitter();
      socket.onAnyOutgoing = (listener) => (socket.out = listener);
      socket.onAny = (listener) => (socket.push = listener);
      socket.connect = () => {
        socket.connected = true;
        socket.emit("connect");
      };
      socket.disconnect = () => {
        if (!socket.connected) return;
        socket.connected = false;
        socket.emit("disconnect");
        if (i === t.count - 1 && t.clients[0].socket.connected) {
          const room = state();
          room.members[i].online = false;
          offline.add(t.game);
          t.clients[0].socket.push();
          t.clients[0].socket.emit("room:state", room);
        }
      };
      socket.timeout = () => socket;
      socket.emitWithAck = async (event, c) => {
        socket.out(event, c);
        if (event === "web:areas") {
          assert(lobby);
          return { areas: [{ id: "70001" }], selected: "70001" };
        }
        if (event === "web:lobby") {
          assert(lobby && c.areaId === "70001");
          const { type, game, roomId, mode } = c.input;
          if (type === "create") assert(!i && game === t.game && mode === "public");
          else if (type === "join") assert(i && roomId === t.id && game === t.game);
          else assert.equal(type, "state");
          const counts = {
            online: fault === "double" ? 23 : 22,
            waiting: 0,
            playing: 0,
            available: 0,
            watching: 0,
          };
          if (type === "state") {
            const rows = tables
              .filter((t) => t.id)
              .map((t) => ({
                roomId: t.id,
                game: t.game,
                capacity: t.count,
                publicSlots: t.count - 1,
                mode: "public",
                members: 1,
              }));
            counts.waiting = rows.length;
            counts.available = rows.length;
            return {
              ok: true,
              state: {
                counts,
                games: tables.map(({ game, count }) => ({ game, capacity: count })),
                seat: null,
                rooms: rows,
                pages: 1,
                spectating: [],
              },
            };
          }
          return {
            ok: true,
            state: {
              seat: {
                roomId: t.game,
                game: t.game,
                mode: "public",
                members: i + 1,
                capacity: t.count,
                publicSlots: t.count - i - 1,
                host: !i,
                reserved: fault === "reserved",
                phase: "waiting",
              },
            },
          };
        }
        if (event === "room:social") {
          assert(talking && c.roomId === t.id && c.phase === state().phase);
          if (t.started && t.game !== "x1")
            return fault === "hidden" ? { ok: true } : { ok: false, code: "FORBIDDEN" };
          t.sent ??= new Set();
          if (t.sent.has(c.actionId))
            return fault === "duplicate" ? { ok: true } : { ok: false, code: "DUPLICATE" };
          t.sent.add(c.actionId);
          const frame = {
            roomId: t.id,
            gameId: c.gameId,
            phase: c.phase,
            message: { id: c.actionId, seat: i, input: c.input },
          };
          if (fault === "observer" && t.started)
            viewers.get(t.game).socket.push("room:talk", frame);
          if (fault === "advance") t.version = 2;
          for (const { socket: client } of t.clients) {
            if (fault === "gap" && client === socket) continue;
            client.push("room:talk", frame);
            client.emit("room:talk", fault === "other" ? { ...frame, roomId: "other" } : frame);
            if (fault === "replay") client.emit("room:talk", frame);
          }
          return { ok: true };
        }
        assert.equal(event, "room:command");
        if (c.type === "leave") {
          assert(!t.started && i === t.count - 1 && c.gameId === null);
          t.vacant = true;
        }
        if (t.vacant && i === t.count - 1 && fault !== "still-seated")
          return { ok: true, scope: "full", offers, room: null };
        if (c.type === "ready") {
          assert.equal(c.readyEpoch, t.refill ? 3 : 1);
          if (i === t.count - 1) t.started = true;
        }
        if (c.type === "again") {
          assert(t.finished && c.gameId === t.game);
          if (i === t.count - 1) {
            t.finished = false;
            t.reopened = true;
          }
        }
        if (
          scenario === "rematch" &&
          t.game === "x1" &&
          !t.reopened &&
          c.type === "act" &&
          t.actions.length === 3
        ) {
          t.finished = true;
          for (const [seat, client] of t.clients.entries())
            client.socket.emit("room:state", { ...state(), self: seat });
        }
        if ((c.type === "ready" || c.type === "again") && i === t.count - 1) {
          for (const [seat, client] of t.clients.entries()) {
            const r = { ...state(), self: seat };
            if (fault === "broadcast-seat" && t.game === "m1" && seat === 0) r.self = 1;
            client.socket.push("room:state", r);
            client.socket.emit("room:state", r);
          }
        }
        if (watching && c.type === "act" && viewers.get(t.game)?.subscribed)
          viewers.get(t.game).broadcast();
        const room = state();
        if (c.type === "create") room.locator = t.game;
        if (privateFrames && t.game === "fuse" && t.started) {
          Object.assign(room, structuredClone(privateFrames[epoch - 1][i]));
          if (epoch === 2) {
            const self = room.frame.view.self;
            if (fault === "no-request" && i === 0) delete self.request;
            if (fault === "other-target" && i === 4) self.request.target = 1;
            if (fault === "no-peek" && i === 4) self.peek = null;
            if (fault === "prediction" && i === 4) self.prediction.depth++;
            if (fault === "injected" && i === 1) self.request = { from: 4, target: 0 };
            if (fault === "no-give" && i === 0) self.actions = [];
            if (fault === "other-self" && i === 2) self.seat = 3;
          }
        }
        if (c.type === "act" && fault === "deny" && t.game === "x1")
          return { ok: false, code: "STALE" };
        if (offline.has(t.game) && fault === "seat" && t.game === "m1" && i === t.count - 1)
          room.self = 0;
        if (epoch === 2 && fault === "epoch" && t.game === "m1" && i === 0) room.epoch = 1;
        if (epoch === 2 && fault === "hand" && t.game === "fog" && i === 0)
          room.frame.view.game.hand = [];
        if (epoch === 2 && fault === "lost" && t.game === "x1" && c.type === "act")
          socket.disconnect();
        return {
          ok: true,
          scope: "full",
          offers,
          room,
          ...((watching || lobby) && c.type === "sync"
            ? { viaDiscord: true, roomSocial: true }
            : {}),
          ...(lobby && c.type === "sync" ? { webLobby: true } : {}),
        };
      };
      if (sink) {
        sink.push(socket);
        socket.connect();
        socket.out();
      }
      return {
        socket,
        pushes: [],
        replies: [],
        join: async (key) => {
          assert.equal(key, t.vacant ? `new${t.game}` : t.game);
          if (t.vacant) {
            assert.equal(i, t.count - 1);
            t.vacant = false;
            t.refill = true;
          }
        },
        resume: async (target) => {
          assert.equal(target, "restarted");
          return adapter.peer({ plan: t, offers, issue }, i);
        },
      };
    },
  };
  try {
    if (fault) await assert.rejects(run.run(adapter));
    else await run.run(adapter);
  } finally {
    run.beginClose();
    run.disconnect();
  }
  assert(tables.every((t) => t.clients.every((p) => !p.socket.connected)));
  return { stats: run.finish(), plan };
}

test("六桌内存脚本核总量，少一个首步回执或账户错席均不能通过", async () => {
  const { stats: s, plan } = await exercise();
  assert.equal(s.uniqueAccounts, 22);
  assert.equal(s.peakOnline, 22);
  assert.equal(s.peakConnected, 22);
  assert.equal(s.connections, 50);
  assert.equal(s.restored, 22);
  assert.deepEqual(s.operations.recover, { attempts: 6, failed: 0, rate: 0 });
  assert.deepEqual(s.operations.restore, { attempts: 22, failed: 0, rate: 0 });
  assert.equal(s.sameVersionChecks, 22);
  assert.equal(s.activePlayers, 22);
  assert.equal(s.joined, 16);
  assert.equal(s.validTables, 6);
  assert.equal(s.actions, 90);
  assert.equal(s.windows.sustain.activeTables, 6);
  assert.equal(s.windows.continued.continued, 6);
  assert.equal(s.recovered, 6);
  assert.equal(s.messages, s.commands + s.acks + s.pushes);
  assert.equal(s.commands, s.acks);
  assert.equal(s.latencyMs.act.n, 90);
  assert.equal(s.broadcast.expected, 22);
  assert.equal(s.broadcast.received, 22);
  assert.equal(s.latencyMs.playerBroadcast.n, 22);
  assert.equal(s.unexpectedDisconnects, 0);
  assert.deepEqual(s.errors, {});
  const check = async (changes) => {
    const db = {
      async query(_, args) {
        const rows = JSON.parse(args[0]);
        assert.equal(rows.length, 22);
        const acts = JSON.parse(args[1]);
        assert.equal(acts.length, 90);
        assert.equal(new Set(acts.map((a) => a.action)).size, 90);
        return {
          rows: [
            {
              accounts: 22,
              spectators: 0,
              seats: 22,
              rooms: 6,
              actions: 90,
              matched: 22,
              tables: 6,
              receipts: 90,
              ...changes,
            },
          ],
        };
      },
    };
    return (await audit(db, plan)).consistent;
  };
  assert(await check({}));
  assert(!(await check({ receipts: 89 })));
  assert(!(await check({ actions: 91 })));
  assert(!(await check({ matched: 21 })));
});

test("拒绝首步与重连错席必须失败，不计作整档成功，不泄露样本内容", async () => {
  const failed = (await exercise("deny")).stats;
  assert.equal(failed.errors.start, 1);
  assert.equal(failed.denials.STALE, 1);
  assert.deepEqual(failed.operations.actions, { attempts: 6, failed: 1, rate: 1 / 6 });
  assert.equal(failed.operations.socket.failed, 1);
  assert.equal(failed.operations.tasks.failed, 1);
  assert.equal(failed.reconnects, 0);
  const moved = (await exercise("seat")).stats;
  assert.equal(moved.errors.recover, 1);
  assert.equal(moved.recovered, 5);
  assert.equal(moved.validTables, 0);
  assert(!JSON.stringify(moved).includes("合成席"));
  const old = (await exercise("epoch")).stats;
  assert.equal(old.errors.restore, 1);
  assert.equal(old.restored, 11);
  assert.equal(old.windows.continued, undefined);
  const changed = (await exercise("hand")).stats;
  assert.equal(changed.errors.restore, 1);
  assert.equal(changed.stoppedPhase, "restore");
  const lost = (await exercise("lost")).stats;
  assert.equal(lost.unexpectedDisconnects, 1);
  assert.equal(lost.validTables, 0);
});

test("停启核停点与紧邻恢复事件，两阶段少一桌即停", async () => {
  for (const resumed of [false, true]) {
    const mock = (checked) => ({
      query: async (sql, args) => {
        assert.match(sql, /n\.revision=p\.revision\+\$1/);
        assert.deepEqual(args, [Number(resumed)]);
        return { rows: [{ checked }] };
      },
    });
    assert.equal(await checkpoint(mock(6), 6, resumed), 6);
    await assert.rejects(checkpoint(mock(5), 6, resumed));
  }
});

test("自然终局同桌再开分开核对两局动作，停启保留新局", async () => {
  const { plan, stats } = await exercise(null, "rematch");
  const table = plan.tables.find((t) => t.game === "x1");
  assert.equal(stats.rematches, 1);
  assert.equal(stats.rematchesByGame.x1, 1);
  assert.equal(stats.rematchesByGame.d1, 0);
  assert.equal(table.epoch, 3);
  assert.equal(table.gameId, "second");
  assert.equal(table.actions.filter((a) => a.round === "x1").length, 4);
  assert(table.actions.some((a) => a.round === "second"));
  assert.equal(stats.restored, 22);
});

test("私锁跨过窗口分开计时，等待结束后只补缺少动作的桌", async () => {
  const { stats } = await exercise(null, "lock");
  const initial = stats.windows.sustain;
  assert.equal(initial.ms, 12000);
  assert.equal(initial.activeTables, 5);
  assert.equal(initial.tailMs, 500);
  assert.equal(initial.continued, 6);
  assert.equal(stats.windows.continued.activeTables, 6);
});

test("真实炸弹猫请求窗同版恢复须保留双方私有选择，其他席不能串收", async () => {
  const { stats } = await exercise(null, "private");
  assert.equal(stats.sameVersionChecks, 22);
  assert.deepEqual(stats.fuseChecks, { sameVersion: 5, request: 2, peek: 1, prediction: 1 });
  for (const fault of [
    "no-request",
    "other-target",
    "no-peek",
    "prediction",
    "injected",
    "no-give",
    "other-self",
  ]) {
    const failed = (await exercise(fault, "private")).stats;
    assert.equal(failed.errors.restore, 1);
    assert.equal(failed.validTables, 0);
    assert.equal(failed.windows.continued, undefined);
    assert.doesNotMatch(JSON.stringify(failed), /depth|合成席|defuse|request-target/);
  }
});

test("持续档按虚拟时钟完整走 180 与 120 秒，不改变默认每桌一次的周期", async () => {
  const { stats } = await exercise(null, "long");
  assert.equal(stats.windows.sustain.ms, 180000);
  assert.equal(stats.windows.continued.ms, 120000);
  assert.equal(stats.actions, 6 * (1 + 120 + 80));
  assert.equal(stats.operations.actions.attempts, stats.actions);
  assert.equal(stats.operations.socket.attempts, stats.commands);
  assert.equal(stats.operations.socket.rate, 0);
  assert(stats.elapsedMs.restart >= 0);
  const empty = workload({ identities: [], tables: [] }).finish();
  assert.equal(empty.operations.actions.rate, null);
});

test("高峰全员在线时每桌末席主动退出，验证空位与回执后按新邀请补回", async () => {
  const { plan, stats } = await exercise(null, "recycle");
  assert.deepEqual(stats.recycle, { enabled: true, vacated: 6, rejoined: 6, refilled: 6 });
  assert.equal(stats.actions, 90);
  assert.equal(stats.activePlayers, 22);
  const db = (override = {}) => ({
    async query(sql, args) {
      assert.match(sql, /private_receipt/);
      assert.match(sql, /NOT EXISTS/);
      const rows = JSON.parse(args[0]);
      assert.equal(rows.length, 6);
      assert.equal(new Set(rows.map((r) => r.action)).size, 6);
      return { rows: [{ rooms: 6, seats: 16, vacated: 6, ...override }] };
    },
  });
  assert.equal((await vacancies(db(), plan)).vacated, 6);
  for (const mismatch of [{ rooms: 7 }, { seats: 17 }, { vacated: 5 }])
    await assert.rejects(vacancies(db(mismatch), plan));
  for (const fault of ["locator", "still-seated", "vacant"]) {
    const { stats } = await exercise(fault, "recycle");
    assert.equal(stats.recycle.rejoined, 0);
    assert.equal(stats.validTables, 0);
    assert.equal(stats.actions, 0);
  }
});

function fakeViewer(t, offers, fault, epoch, sink) {
  const socket = new EventEmitter();
  socket.auth = { catalog: "six" };
  socket.onAnyOutgoing = (listener) => (socket.out = listener);
  socket.onAny = (listener) => (socket.push = listener);
  socket.connect = () => {
    assert.equal(socket.auth.publicView, 1);
    socket.connected = true;
    socket.emit("connect");
  };
  socket.disconnect = () => {
    if (!socket.connected) return;
    socket.connected = false;
    socket.emit("disconnect");
  };
  let version = 0;
  const packet = () => ({
    version: ++version,
    epoch: 1,
    packet: { game: t.game, phase: "playing", self: null },
  });
  const focus = t.game === "m2";
  const viewer = {
    pushes: [],
    replies: [],
    socket,
    subscribed: epoch > 1,
    async join(locator) {
      assert.equal(locator, t.game);
      viewer.subscribed = true;
    },
    broadcast() {
      if (focus && fault === "silent") return;
      const watch = packet();
      if (focus && fault === "private") watch.packet.secret = "私密";
      if (focus && fault === "gap") watch.version++;
      if (focus && fault === "cross") watch.packet.game = "x1";
      if (focus && fault === "seated") socket.push("room:state", { self: 0 });
      socket.push("room:watch", watch);
    },
    async resume(target) {
      assert.equal(target, "restarted");
      const fresh = fakeViewer(t, offers, fault, epoch + 1);
      Object.assign(viewer, fresh);
      return fresh;
    },
  };
  socket.timeout = () => socket;
  socket.emitWithAck = async (event, c) => {
    socket.out(event, c);
    assert(viewer.subscribed && c.type === "sync");
    return {
      ok: true,
      room: null,
      scope: "full",
      offers,
      viaDiscord: true,
      roomSocial: true,
      ...(focus && epoch > 1 && fault === "no-restore" ? {} : { watch: packet() }),
    };
  };
  if (sink) {
    sink.push(socket);
    socket.connect();
    socket.out("room:command", { type: "sync" });
  }
  return viewer;
}

test("开局末席已回执也不能抵掉其他玩家错误的 WebSocket 广播", async () => {
  const { stats } = await exercise("broadcast-seat");
  assert.equal(stats.errors.start, 1);
  assert.equal(stats.validTables, 0);
  assert(stats.broadcast.received < stats.broadcast.expected);
});

test("六桌各一观众，内存替身核停启前后 WebSocket 公开广播，单列观众和玩家", async () => {
  const { stats, plan } = await exercise(null, "watch");
  assert.equal(stats.peakConnected, 22);
  assert.equal(stats.peakTotalConnected, 28);
  assert.equal(stats.uniqueAccounts, 22);
  assert.equal(plan.viewers.length, 6);
  assert.equal(stats.watch.target, 6);
  assert.equal(stats.watch.connections, 12);
  assert.deepEqual(stats.operations.watchSocket, { attempts: 30, failed: 0, rate: 0 });
  assert.equal(stats.watch.peakOnline, 6);
  assert.equal(stats.watch.restored, 6);
  assert.equal(stats.watch.commands, stats.watch.acks);
  assert.equal(stats.watch.broadcasts, 84);
  assert.equal(
    stats.watch.broadcasts,
    Object.values(stats.watch.byGame).reduce((a, b) => a + b, 0),
  );
  assert.equal(stats.windows.sustain.watchedTables, 6);
  assert.equal(stats.windows.continued.watchedTables, 6);
  assert.equal(stats.watch.unexpectedDisconnects, 0);
  const db = (spectators, accounts = 28) => ({
    async query(sql, values) {
      assert.match(sql, /observer\.discord_id=ANY/);
      assert.match(sql, /NOT EXISTS.*private_seat.*observer\.id/);
      assert.deepEqual(
        values[2],
        plan.viewers.map((u) => u.id),
      );
      return {
        rows: [
          {
            accounts,
            spectators,
            matched: 22,
            seats: 22,
            rooms: 6,
            tables: 6,
            actions: 90,
            receipts: 90,
          },
        ],
      };
    },
  });
  assert((await audit(db(6), plan)).consistent);
  assert(!(await audit(db(5), plan)).consistent);
  assert(!(await audit(db(6, 27), plan)).consistent);
  assert(!JSON.stringify(stats).includes("合成观众"));
  for (const fault of ["silent", "gap", "private", "cross", "seated", "no-restore"]) {
    const failed = (await exercise(fault, "watch")).stats;
    assert.equal(failed.validTables, 0);
    if (fault === "no-restore") assert.equal(failed.operations.watchSocket.failed, 1);
    assert(failed.failures > 0 || failed.watch.invalid > 0 || failed.watch.missing === 1);
    assert(!JSON.stringify(failed).includes("私密"));
  }
});

test("网页大厅在同区全员空座在线后建公开桌并按席加入，不能虚报在线数或只做预留", async () => {
  const { stats } = await exercise(null, "lobby");
  assert.equal(stats.lobby.idleOnline, 22);
  assert.equal(stats.lobby.verified, 22);
  assert.equal(stats.lobby.created, 6);
  assert.equal(stats.lobby.joined, 16);
  assert.equal(stats.lobby.browsed, 16);
  assert.equal(stats.lobby.commands, 82);
  assert.equal(stats.lobby.accepted, 82);
  assert.equal(stats.latencyMs.lobbyState.n, 22);
  assert.equal(stats.watch, undefined);
  assert.equal(stats.validTables, 6);
  for (const fault of ["double", "reserved"])
    assert.equal((await exercise(fault, "lobby")).stats.validTables, 0);
});

test("等待阶段三类互动和整桌收件各计一次，观战串收、重复、漏件及改变房态均失败", async () => {
  const { stats } = await exercise(null, "talk");
  assert.equal(stats.validTables, 6);
  assert.equal(stats.social.commands, 30);
  assert.equal(stats.social.duplicates, 6);
  assert.equal(stats.social.blocked, 5);
  assert.equal(stats.social.published, 19);
  assert.equal(stats.social.received, 68);
  assert.equal(stats.social.received, stats.social.expected);
  assert.equal(stats.latencyMs.socialBroadcast.n, 68);
  assert.equal(stats.watch.invalid, 0);
  assert.equal(stats.operations.socket.failed, 0);
  assert.doesNotMatch(JSON.stringify(stats), /P01|E01|合成席/);
  for (const fault of ["duplicate", "observer", "hidden", "gap", "advance", "other", "replay"])
    assert.equal((await exercise(fault, "talk")).stats.validTables, 0);
});

test("隔离观战或大厅可选加互动，拒绝乱序、混用和非测试模式", () => {
  const env = {
    NODE_ENV: "test",
    ODYSSEIA_PARTY_QA: "temporary",
    ODYSSEIA_CAPACITY_QA: "isolated",
  };
  const read = () => Buffer.from(`${"a".repeat(48)}\n${"b".repeat(48)}\n`);
  for (const args of [
    ["300", "--watch"],
    ["300", "--soak=300", "--watch"],
    ["300", "--watch", "--talk"],
    ["300", "--lobby"],
    ["300", "--soak=300", "--lobby", "--talk"],
  ]) {
    const config = inputs(args, env, false, read);
    assert.equal(config.AUTH_MODE, "isolated");
    assert.equal(config.NODE_ENV, "test");
    assert(!config.DISCORD_CLIENT_SECRET);
    assert.throws(() => inputs(args, { ...env, NODE_ENV: "development" }, false, read));
  }
  for (const args of [
    ["300"],
    ["300", "--watch", "--watch"],
    ["300", "--watch", "--soak=300"],
    ["300", "--recycle", "--watch"],
    ["300", "--watch", "--recycle"],
    ["300", "--watch", "--lobby"],
    ["300", "--lobby", "--watch"],
    ["300", "--talk", "--watch"],
    ["300", "--talk"],
    ["300", "--lobby", "--talk", "--talk"],
    ["300", "--recycle", "--talk"],
  ])
    assert.throws(() => inputs(args, env, false, read));
});

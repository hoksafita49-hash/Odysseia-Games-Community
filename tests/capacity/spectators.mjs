// 每桌一个额外合成身份。旁观者只读公开协议，绝不复用在席连接或计入玩家数。
import { isDeepStrictEqual } from "node:util";

function check(value) {
  if (!value) throw Error("容量观战校验未通过");
}

export function addSpectators(plan) {
  check(!plan.viewers && plan.tables.length);
  plan.viewers = plan.tables.map((t, i) => {
    const actor = { id: String(8200000000004200n + BigInt(i)), username: `合成观众${i}` };
    t.viewer = {
      viewerOnly: true,
      identities: [actor],
      game: t.game,
      offset: plan.identities.length + i,
    };
    return actor;
  });
  const all = [...plan.identities, ...plan.viewers];
  check(new Set(all.map((a) => a.id)).size === all.length);
  return all;
}

// 在最后一席准备前挂监听。只接受本桌新一局、同代次、各自原席的推送，不能用主动同步代替。
export async function openingBroadcast(t, command, seat, stats, sample, timeoutMs = 5000) {
  const before = t.gameId;
  const start = performance.now();
  const frames = new Map();
  let done;
  const collected = new Promise((resolve) => {
    done = resolve;
  });
  const listeners = t.clients.map(({ socket }, index) => {
    const receive = (r) => {
      if (r?.phase !== "playing" || r.gameId === before || frames.has(index)) return;
      frames.set(index, { r, ms: performance.now() - start });
      if (frames.size === t.count) done();
    };
    socket.on("room:state", receive);
    return () => socket.off("room:state", receive);
  });
  stats.expected += t.count;
  let timer;
  try {
    const ack = await command();
    check(ack.gameId && ack.gameId !== before);
    if (frames.size < t.count) {
      timer = setTimeout(done, timeoutMs);
      await collected;
    }
    const current = { ...t, gameId: ack.gameId, epoch: ack.epoch };
    for (const [index, { r, ms }] of frames) {
      seat(current, r, index, true);
      sample("playerBroadcast", ms);
      stats.received++;
    }
    check(frames.size === t.count);
    stats.tables++;
    return ack;
  } finally {
    clearTimeout(timer);
    for (const off of listeners) off();
  }
}

export function spectators({ tables, viewers, offers, measure, recent, whileConnected }) {
  const sockets = new Set(),
    connected = new Set(),
    online = new Set(),
    loggedIn = new Set();
  const stats = {
    target: viewers.length,
    uniqueAccounts: 0,
    connections: 0,
    peakConnected: 0,
    peakOnline: 0,
    commands: 0,
    acks: 0,
    accepted: 0,
    missing: 0,
    broadcasts: 0,
    byGame: {},
    pushes: 0,
    invalid: 0,
    unexpectedDisconnects: 0,
    subscribed: 0,
    restored: 0,
    verified: 0,
  };
  check(
    viewers.length === tables.length && new Set(viewers.map((v) => v.id)).size === tables.length,
  );
  const state = new Map(
    tables.map((t, i) => {
      check(t.viewer.identities[0] === viewers[i]);
      stats.byGame[t.game] = 0;
      return [t, { broadcasts: 0 }];
    }),
  );
  let stopping = false;
  function healthy() {
    check(!stats.invalid && !stats.unexpectedDisconnects);
  }
  function receive(t, peer, packet, validate, push) {
    check(packet && isDeepStrictEqual(Object.keys(packet).sort(), ["epoch", "packet", "version"]));
    const { epoch, version, packet: body } = packet;
    check(
      Number.isSafeInteger(version) &&
        version === peer.version + 1 &&
        Number.isSafeInteger(epoch) &&
        epoch > 0 &&
        epoch >= peer.epoch &&
        epoch <= peer.epoch + 1 &&
        body?.game === t.game &&
        body.self === null &&
        validate(body, epoch, version),
    );
    peer.version = version;
    peer.epoch = epoch;
    if (push) {
      stats.broadcasts++;
      stats.byGame[t.game]++;
      peer.broadcasts++;
    } else check(body.phase === "playing");
  }
  function sink(t, validate) {
    const row = state.get(t);
    row.version = 0;
    row.epoch = 0;
    return {
      push(socket) {
        check(!stopping && !socket.connected && socket.auth?.catalog === "six");
        socket.auth.publicView = 1;
        sockets.add(socket);
        socket.on("connect", () => {
          connected.add(socket);
          stats.connections++;
          stats.peakConnected = Math.max(stats.peakConnected, connected.size);
          whileConnected();
        });
        socket.on("disconnect", () => {
          connected.delete(socket);
          online.delete(socket);
          if (!stopping) stats.unexpectedDisconnects++;
        });
        socket.onAnyOutgoing((event, command) => {
          if (stopping) return;
          stats.commands++;
          if (event !== "room:command" || !isDeepStrictEqual(command, { type: "sync" }))
            stats.invalid++;
        });
        socket.onAny((event, ...args) => {
          if (stopping) return;
          stats.pushes++;
          // peer 的原始录帧仅用于短测。长档保留计数，不累计保存公开内容。
          if (row.p) row.p.pushes.length = 0;
          if (event === "room:state" && args.length === 1 && args[0] === null) return;
          try {
            check(event === "room:watch" && args.length === 1);
            receive(t, row, args[0], validate, true);
          } catch {
            stats.invalid++;
          }
        });
      },
    };
  }
  async function sync(t, lab) {
    const row = state.get(t);
    await measure("watchSync", async () => {
      const start = performance.now();
      const ack = await row.p.socket.timeout(5000).emitWithAck("room:command", { type: "sync" });
      recent.push(performance.now() - start);
      stats.acks++;
      check(
        ack?.ok === true &&
          ack.viaDiscord === true &&
          ack.roomSocial === true &&
          ack.scope === "full" &&
          ack.room === null &&
          isDeepStrictEqual(ack.offers, offers) &&
          isDeepStrictEqual(Object.keys(ack).sort(), [
            "offers",
            "ok",
            "room",
            "roomSocial",
            "scope",
            "viaDiscord",
            "watch",
          ]),
      );
      receive(t, row, ack.watch, lab.watch.validate, false);
      stats.accepted++;
      healthy();
    });
    check(connected.has(row.p.socket));
    online.add(row.p.socket);
    stats.peakOnline = Math.max(stats.peakOnline, online.size);
  }
  return {
    stats,
    healthy,
    connected: () => connected.size,
    online: () => online.size,
    count: (t) => state.get(t).broadcasts,
    messages: () => stats.commands + stats.acks + stats.pushes,
    async login(t, lab, common) {
      const row = state.get(t);
      row.p = await measure("watchLogin", () =>
        lab.peer(
          {
            ...common,
            plan: t.viewer,
            issue: (game, seat, url) => {
              check(game === t.game && seat === 0);
              return lab.issue(t.viewer.offset, url);
            },
          },
          0,
          sink(t, lab.watch.validate),
        ),
      );
      check(connected.has(row.p.socket));
      // 既有 peer 返回前已收到未入座的首次同步回执。
      stats.acks++;
      stats.accepted++;
      loggedIn.add(t.viewer.identities[0].id);
      stats.uniqueAccounts = loggedIn.size;
      healthy();
    },
    async join(t, lab) {
      const row = state.get(t);
      await measure("watchJoin", async () => {
        const ticket = await lab.watch.ticket(t);
        await row.p.join(ticket);
        await sync(t, lab);
      });
      stats.subscribed++;
    },
    async verify(t, lab) {
      await sync(t, lab);
      stats.verified++;
    },
    assertActive(resumed) {
      healthy();
      check(
        online.size === tables.length &&
          connected.size === tables.length &&
          sockets.size === tables.length &&
          stats.uniqueAccounts === tables.length &&
          stats.commands === stats.acks &&
          stats.accepted === stats.commands &&
          stats.subscribed === tables.length &&
          stats.restored === (resumed ? tables.length : 0) &&
          stats.connections === (resumed ? 2 : 1) * tables.length,
      );
    },
    beginClose() {
      stopping = true;
    },
    afterClose() {
      check(stopping && !online.size && !connected.size);
      sockets.clear();
      stopping = false;
    },
    async restore(t, lab, target, until) {
      const row = state.get(t);
      await measure("watchRestore", async () => {
        row.p = await row.p.resume(target);
        const socket = row.p.socket;
        sink(t, lab.watch.validate).push(socket);
        await until(
          socket,
          "connect",
          () => true,
          () => socket.connect(),
        );
        await sync(t, lab);
      });
      stats.restored++;
    },
    disconnect() {
      for (const socket of sockets) socket.disconnect();
      check(!online.size && !connected.size);
    },
  };
}

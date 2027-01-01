// 只操纵本档合成账号各自已连接的会话。额外指令不进入牌局动作或结算计数。
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";

function check(condition) {
  if (!condition) throw Error("容量大厅或互动核验未通过");
}

export function webLoad(ask, tables, total) {
  const metrics = {
    commands: 0,
    acks: 0,
    accepted: 0,
    idleOnline: 0,
    verified: 0,
    browsed: 0,
    created: 0,
    joined: 0,
  };
  const seats = new Map(tables.map((t) => [t.game, t.count]));
  const rooms = new Map();
  const request = (p, key, input, accept) =>
    ask(
      metrics,
      p,
      "web:lobby",
      key,
      { areaId: p.area, input },
      (reply) => reply?.ok === true && accept(reply.state),
    );
  const counts = (n) => ({ online: total, waiting: n, available: n, playing: 0, watching: 0 });
  function empty(state, n) {
    return (
      state.seat === null &&
      same(state.counts, counts(n)) &&
      state.spectating.length === 0 &&
      same(new Map(state.games.map((x) => [x.game, x.capacity])), seats) &&
      state.games.length === 6
    );
  }
  return {
    metrics,
    async areas(p) {
      const reply = await ask(
        metrics,
        p,
        "web:areas",
        "lobbyArea",
        {},
        (r) => r?.areas?.length === 1 && r.selected === "70001" && r.areas[0].id === r.selected,
      );
      p.area = reply.selected;
    },
    async idle(p) {
      const reply = await request(
        p,
        "lobbyState",
        { type: "state" },
        (s) => empty(s, 0) && s.rooms.length === 0,
      );
      metrics.idleOnline = reply.state.counts.online;
      metrics.verified++;
    },
    async browse(p) {
      await request(
        p,
        "lobbyBrowse",
        { type: "state" },
        (s) =>
          empty(s, tables.length) &&
          s.rooms.length === Math.min(10, tables.length) &&
          s.pages === Math.ceil(tables.length / 10) &&
          new Set(s.rooms.map((x) => x.roomId)).size === s.rooms.length &&
          s.rooms.every((x) => {
            const t = rooms.get(x.roomId);
            return (
              t &&
              x.mode === "public" &&
              x.game === t.game &&
              x.members === 1 &&
              x.capacity === t.count &&
              x.publicSlots === t.count - 1
            );
          }),
      );
      metrics.browsed++;
    },
    async enter(t, i) {
      const input = {
        actionId: randomUUID(),
        game: t.game,
        ...(i ? { type: "join", roomId: t.id } : { type: "create", mode: "public" }),
      };
      const reply = await request(
        t.clients[i],
        i ? "lobbyJoin" : "lobbyCreate",
        input,
        ({ seat }) =>
          seat?.roomId &&
          (!i || seat.roomId === t.id) &&
          seat.phase === "waiting" &&
          seat.game === t.game &&
          seat.host === !i &&
          seat.mode === "public" &&
          seat.reserved === false &&
          seat.members === i + 1 &&
          seat.capacity === t.count &&
          seat.publicSlots === t.count - i - 1,
      );
      if (i) metrics.joined++;
      else {
        t.id = reply.state.seat.roomId;
        rooms.set(t.id, t);
        metrics.created++;
      }
    },
  };
}

export function socialLoad(ask, sample) {
  const metrics = {
    commands: 0,
    acks: 0,
    accepted: 0,
    published: 0,
    duplicates: 0,
    blocked: 0,
    expected: 0,
    received: 0,
    invalid: 0,
  };
  // 本人不同连接、不同发送批次的历史都不能作为实时收件。只存本轮至多三个发件的计数。
  const deliveries = new Map();
  function attach(socket) {
    socket.on("room:talk", (packet) => {
      try {
        const { roomId, gameId, phase, message } = packet;
        const batch = deliveries.get(socket);
        const post = batch?.get(message.input.type);
        check(
          post &&
            post.roomId === roomId &&
            post.gameId === gameId &&
            post.phase === phase &&
            post.seat === message.seat &&
            same(post.input, message.input) &&
            typeof message.id === "string" &&
            message.id &&
            (!post.id || message.id === post.id),
        );
        post.id = message.id;
        batch.delete(message.input.type);
        metrics.received++;
        sample("socialBroadcast", performance.now() - post.start);
      } catch {
        metrics.invalid++;
      }
    });
  }
  async function post(t, i, input, playing = false) {
    const command = {
      roomId: t.id,
      gameId: playing ? t.gameId : null,
      phase: playing ? "playing" : "waiting",
      actionId: randomUUID(),
      input,
    };
    const send = (label, expected) =>
      ask(metrics, t.clients[i], "room:social", label, command, (r) => same(r, expected));
    if (playing && t.game !== "x1") {
      await send("socialBlocked", { ok: false, code: "FORBIDDEN" });
      metrics.blocked++;
      return;
    }
    const entry = { ...command, start: performance.now(), seat: i };
    for (const { socket } of t.clients) {
      if (!deliveries.has(socket)) deliveries.set(socket, new Map());
      deliveries.get(socket).set(input.type, entry);
    }
    metrics.expected += t.count;
    await send(
      playing
        ? "socialPlaying"
        : { text: "socialText", emoji: "socialEmoji", phrase: "socialPhrase" }[input.type],
      { ok: true },
    );
    metrics.published++;
    if (!playing && input.type === "text") {
      await send("socialDuplicate", { ok: false, code: "DUPLICATE" });
      metrics.duplicates++;
    }
  }
  return {
    metrics,
    attach,
    async waiting(t) {
      // 两人桌房主的文字、同号重试和表情刚好三次。快捷语由另一席发送，共用冷却不冲突。
      await post(t, 0, { type: "text", text: "大家好 😊" });
      await post(t, 1, { type: "phrase", id: "P01" });
      await post(t, 2 % t.count, { type: "emoji", id: "E01" });
    },
    playing: (t) => post(t, 1, { type: "text", text: "开始啦" }, true),
    verify() {
      // 服务端在回执前同步发给每一席，后续逐席同步回执构成收件屏障。
      check(!metrics.invalid && metrics.expected === metrics.received);
      deliveries.clear();
    },
  };
}

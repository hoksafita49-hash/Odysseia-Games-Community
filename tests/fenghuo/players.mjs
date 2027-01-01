// 七款临时试玩专用。每个补席只从自己的连接接收当前房间，不接触引擎及任何存档。
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const sizes = { fh5: 5, fh8: 8 };
const attack = ["C01", "C02", "C03", "C10", "C12", "C14", "C15"];

// 仅以本人的待选操作生成意图。取牌及目标只用服务器本次给出的范围，保留有序对及观星分界。
export function choose(frame, seat) {
  const view = frame?.view;
  const mine = view?.self;
  if (
    !Number.isSafeInteger(seat) ||
    seat < 0 ||
    ![5, 8].includes(view?.seats) ||
    seat >= view.seats ||
    mine?.seat !== seat ||
    !mine.actions?.length ||
    view.result
  )
    return null;
  const actions = mine.actions;
  const pass = actions.find((o) => o.type === "pass");
  if (view.stage === "counter" && actions.length === 1 && pass) return null;
  const help =
    view.stage === "rescue" &&
    (view.target === seat || (view.target === view.lord && mine.role === "R02"));
  const skip = (view.stage === "rescue" && !help) || view.stage === "counter";
  const play = actions.filter((o) => o.type === "play");
  const selected =
    (skip && pass) ||
    play.find((o) => o.face === "C05" || o.face === "C07") ||
    play.find((o) => attack.includes(o.face)) ||
    play[0] ||
    actions.find((o) => ["choose", "respond", "order", "discard", "recast"].includes(o.type)) ||
    actions.find((o) => o.type === "skill") ||
    pass ||
    actions[0];
  const cards = selected.ids.slice(0, selected.minCards);
  const pool = selected.targets.slice();
  if (mine.role === "R03" && attack.includes(selected.face) && pool.includes(view.lord)) {
    pool.splice(pool.indexOf(view.lord), 1);
    pool.unshift(view.lord);
  } else if (mine.role !== "R03" && pool.includes(view.lord) && pool.length > 1) {
    pool.splice(pool.indexOf(view.lord), 1);
    pool.push(view.lord);
  }
  const targets = selected.pairs?.[0]?.slice() ?? pool.slice(0, selected.minTargets);
  return {
    type: selected.type,
    key: selected.key,
    cards,
    targets,
    ...(selected.type === "order" ? { split: cards.length } : {}),
  };
}

function client(io, { url, origin, game, fast }, { cookies, csrfToken, invitationIntent }) {
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const socket = io(url, {
    autoConnect: false,
    forceNew: true,
    reconnection: false,
    timeout: 5000,
    transports: ["websocket"],
    auth: { catalog: "seven", publicView: 1, d1SeatActions: 1, csrfToken, invitationIntent },
    extraHeaders: { cookie, origin },
  });
  const stats = {
    seat: null,
    phase: "idle",
    accepted: 0,
    joined: 0,
    ready: 0,
    actions: 0,
    finished: 0,
    again: 0,
    error: null,
  };
  let areaId,
    room,
    finished,
    submitted,
    timer,
    disposed = false,
    active = false,
    init = false,
    refresh = false,
    look = true;
  const ask = (name, payload) => socket.timeout(5000).emitWithAck(name, payload);
  const lobby = (input) => ask("web:lobby", { areaId, input });
  const command = (operation) => ask("room:command", operation);
  function observe(update) {
    if (disposed || (update && update.game !== game)) return;
    if (room && update?.roomId === room.roomId && update.version < room.version) return;
    room = update;
    stats.seat = room?.self ?? null;
    stats.phase = room?.phase ?? "idle";
    if (room?.phase === "finished" && room.gameId !== finished) {
      finished = room.gameId;
      stats.finished++;
    }
    if (!room) look = true;
    schedule();
  }
  function next() {
    if (!room || room.change) return;
    const me = room.members.find((p) => p.seat === room.self);
    if (!me?.online) return;
    if (room.phase === "playing") {
      const action = choose(room.frame, room.self);
      if (action) return { type: "act", expectedVersion: room.stateVersion, action };
      return;
    }
    if (me.ready || (room.phase !== "finished" && room.phase !== "waiting")) return;
    return {
      ...(room.phase === "waiting" ? { type: "ready", ready: true } : { type: "again" }),
      readyEpoch: room.readyEpoch,
      ...(room.socialEnabled ? { socialEnabled: true } : {}),
    };
  }
  const key = () =>
    room &&
    JSON.stringify([
      room.roomId,
      room.gameId,
      room.phase,
      room.self,
      room.phase === "playing" ? room.stateVersion : room.version,
    ]);
  function schedule(wait) {
    if (disposed || !init || !socket.connected || active || timer) return;
    if (!refresh && (room ? key() === submitted || !next() : !look)) return;
    const pause = room?.phase === "playing" ? 750 : room?.phase === "finished" ? 2600 : 420;
    timer = setTimeout(run, wait ?? (fast ? 70 : pause));
  }
  async function sync() {
    refresh = false;
    const reply = await command({ type: "sync" });
    if (!reply?.ok || !reply.webLobby) throw Error("临时七款大厅尚未启用");
    observe(reply.room);
  }
  async function discover() {
    look = false;
    const state = await lobby({ type: "state" });
    if (!state?.ok) {
      stats.error = state?.code ?? "LOBBY";
      look = true;
      return;
    }
    if (room || disposed) return;
    if (state.state.seat) {
      if (state.state.seat.game !== game) return;
      refresh = true;
      return;
    }
    const { inbox, rooms } = state.state;
    const invite = inbox.find(
      (i) =>
        i.capacity === sizes[game] && i.game === `烽火三国（${game === "fh8" ? "八" : "五"}人）`,
    );
    const table = rooms.find((t) => t.game === game && t.publicSlots > 0);
    if (!invite && !table) return;
    const op = invite
      ? { type: "accept", inviteId: invite.inviteId }
      : { type: "join", game, roomId: table.roomId };
    const reply = await lobby({ ...op, actionId: randomUUID() });
    if (reply?.ok) {
      stats[invite ? "accepted" : "joined"]++;
      stats.error = null;
    } else stats.error = reply?.code ?? "LOBBY";
    refresh = true;
  }
  async function run() {
    timer = undefined;
    if (disposed || active || !socket.connected) return;
    active = true;
    let retry;
    try {
      if (refresh) await sync();
      else if (!room) {
        await discover();
        if (look && !refresh) retry = 500;
      } else {
        const op = next();
        if (!op || key() === submitted) return;
        submitted = key();
        const reply = await command({
          ...op,
          roomId: room.roomId,
          gameId: room.gameId,
          actionId: randomUUID(),
        });
        if (reply?.ok) {
          stats[op.type === "act" ? "actions" : op.type]++;
          stats.error = null;
          if (reply.room) observe(reply.room);
          else refresh = true;
        } else {
          stats.error = reply?.code ?? "COMMAND";
          if (reply?.code === "RATE_LIMITED") {
            submitted = undefined;
            retry = 1100;
          }
          refresh = true;
        }
      }
    } catch {
      stats.error = "SYNC_REQUIRED";
      refresh = true;
      retry = 1100;
    } finally {
      active = false;
      schedule(retry);
    }
  }
  socket.on("room:state", observe);
  socket.on("web:changed", () => {
    if (!room) {
      look = true;
      schedule(180);
    }
  });
  socket.on("disconnect", () => clearTimeout(timer));
  return {
    async start() {
      await new Promise((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("connect_error", () => reject(Error("合成玩家连接失败")));
        socket.connect();
      });
      await sync();
      const selected = await ask("web:areas", {});
      areaId = selected.selected;
      if (!areaId || !selected.areas?.some((a) => a.id === areaId))
        throw Error("没有合成玩家可访问区域");
      if (!room) await discover();
      init = true;
      schedule();
    },
    status: () => ({ ...stats, connected: socket.connected }),
    close() {
      disposed = true;
      clearTimeout(timer);
      socket.disconnect();
    },
  };
}

// 只接受同机隔离环境中 qa.login 返回的其他席位，不使用任何正式入口。
export async function fill({ url, origin, users, game, fast = false }) {
  if (
    process.env.NODE_ENV !== "test" ||
    process.env.ODYSSEIA_FENGHUO_QA !== "temporary" ||
    typeof url !== "string" ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(url) ||
    new URL(url).origin !== url ||
    origin !== "http://127.0.0.1:5173"
  )
    throw Error("仅允许本机临时七款试玩");
  if (
    typeof game !== "string" ||
    !Object.hasOwn(sizes, game) ||
    !Array.isArray(users) ||
    !users.length ||
    users.length >= sizes[game] ||
    users.some((u) => !u?.cookies?.od_session || !u.csrfToken || !u.invitationIntent) ||
    new Set(users.map((u) => u.cookies.od_session)).size !== users.length
  )
    throw Error("补席参数不正确");
  const { io } = createRequire(new URL("../../apps/server/package.json", import.meta.url))(
    "socket.io-client",
  );
  const clients = users.map((u) => client(io, { url, origin, game, fast }, u));
  const close = () => {
    for (const c of clients) c.close();
  };
  try {
    await Promise.all(clients.map((c) => c.start()));
  } catch (error) {
    close();
    throw error;
  }
  return { status: () => clients.map((c) => c.status()), close };
}

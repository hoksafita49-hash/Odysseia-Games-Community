import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { isDeepStrictEqual } from "node:util";

const hash = (s) => createHash("sha256").update(s).digest("hex");
const uuid = (s) =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const locator = () => randomBytes(32).toString("base64url");
const fields = (x, ...names) =>
  x &&
  Object.getPrototypeOf(x) === Object.prototype &&
  Object.keys(x).length === names.length &&
  names.every((key) => Object.hasOwn(x, key));
const fail = (code = "BAD_COMMAND") => ({ ok: false, code });
const member = (r, id) => r?.members.find((p) => p.id === id);
const isFenghuo = (game) => game === "fh5" || game === "fh8";
const waitingIdle = 30 * 60_000;
const seatGrace = (r, m) => (!r.snapshot && m.seat === r.host ? 120_000 : 60_000);
// 头像只来自已验证资料。炸弹猫的席位使用头像，其余房型保持原显示字段。
function profile(game, { id, displayName, avatarUrl }) {
  const avatar =
    game === "fuse" &&
    typeof avatarUrl === "string" &&
    /^https:\/\/cdn\.discordapp\.com\/avatars\/\d+\/(?:a_)?[a-f0-9]{32}\.png$/.test(avatarUrl);
  return { id, displayName, ...(avatar ? { avatar: avatarUrl } : {}) };
}
const reset = (r) => {
  delete r.change;
  r.readyEpoch++;
  for (const m of r.members) m.ready = false;
};
function canonical(x, depth = 0) {
  if (depth > 8) throw Error("命令层级无效");
  if (Array.isArray(x)) return x.map((v) => canonical(v, depth + 1));
  if (x && typeof x === "object")
    return Object.fromEntries(
      Object.keys(x)
        .sort()
        .map((k) => [k, canonical(x[k], depth + 1)]),
    );
  if (x === null || typeof x === "string" || typeof x === "boolean" || Number.isSafeInteger(x))
    return x;
  throw Error("命令值无效");
}
function valid(c, games) {
  if (c?.type === "sync") return fields(c, "type");
  if (!uuid(c?.actionId)) return false;
  if (c.type === "create")
    return (
      fields(c, "type", "actionId", "mode", "game", "preset") &&
      games.has(c.game) &&
      c.mode === "free" &&
      c.preset === "standard"
    );
  const base = ["type", "actionId", "gameId", "roomId"];
  if (!uuid(c.roomId) || (c.gameId !== null && !uuid(c.gameId))) return false;
  if (c.type === "act")
    return (
      uuid(c.gameId) &&
      fields(c, ...base, "action", "expectedVersion") &&
      Number.isSafeInteger(c.expectedVersion)
    );
  if (c.type === "leave") return fields(c, ...base);
  if (!Number.isSafeInteger(c.readyEpoch) || c.readyEpoch < 1) return false;
  if (c.type === "change")
    return (
      uuid(c.gameId) &&
      fields(c, ...base, "readyEpoch", "game", "accept") &&
      games.has(c.game) &&
      typeof c.accept === "boolean"
    );
  // 仅在看到开启的规则后，随本轮准备回传确认。取消准备不依赖开关。
  if (Object.hasOwn(c, "socialEnabled")) {
    if (c.socialEnabled !== true || (c.type === "ready" && c.ready !== true)) return false;
    base.push("socialEnabled");
  }
  return c.type === "ready"
    ? fields(c, ...base, "readyEpoch", "ready") && typeof c.ready === "boolean"
    : c.type === "again" && fields(c, ...base, "readyEpoch");
}

// 只从空席投影挑选公开桌面。房号、局号、操作版本和订阅代次都留在宿主。
function publicTable(game, v, d1SeatActions, port) {
  if ("viewerSeat" in v || "seat" in v) return null;
  const pick = (data, keys, optional = []) => {
    const result = {};
    for (const key of keys.split(" ")) {
      if (!Object.hasOwn(data, key)) throw Error("公开投影缺项");
      result[key] = data[key];
    }
    for (const key of optional) if (Object.hasOwn(data, key)) result[key] = data[key];
    return result;
  };
  switch (game) {
    case "fh5":
    case "fh8":
      return port.publicView(v);
    case "x1":
      if ("pending" in v || "legal" in v) return null;
      return pick(v, "red turn check clocks seconds board line ruling result");
    case "d1":
      if (v.self !== null || (v.landlord === null && v.bottom !== null)) return null;
      return pick(
        v,
        "phase actor landlord seconds bottom counts table multipliers self",
        d1SeatActions ? ["played", "seatActions"] : ["played"],
      );
    case "m1":
    case "m2":
      if (v.mine !== null || v.variant !== (game === "m1" ? "大众麻将" : "四川麻将")) return null;
      return pick(
        v,
        "variant stage actor dealer seconds remaining counts river melds offer mine " +
          (game === "m1" ? "result" : "missing direction batches"),
      );
    case "fuse": {
      if (v.self !== null || !["turn", "defuse", "reinsert", "end"].includes(v.stage)) return null;
      const table = pick(
        v,
        "ruleVersion phase stage actor deadline direction remaining bombs self",
        ["discard"],
      );
      table.players = v.players.map((p) => pick(p, "seat count out offline"));
      if (v.turn) table.turn = pick(v.turn, "seat kind extraBySeat");
      return table;
    }
    case "fog":
      if (v.self !== null || v.game.hand.length || v.game.legal.length || "ownFuses" in v.game)
        return null;
      return {
        self: null,
        ruleVersion: v.ruleVersion,
        clock: v.clock && pick(v.clock, "now deadline"),
        game: {
          ...pick(v.game, "phase round target actor"),
          players: v.game.players.map((p) => pick(p, "seat active count remainingFuses")),
          last: v.game.last && pick(v.game.last, "seat count"),
          reveal:
            v.game.reveal &&
            pick(v.game.reveal, "round target seat challenger cards penalized eliminated"),
        },
        result: v.result && pick(v.result, "winner reason"),
      };
    default:
      return null;
  }
}

// 保留单玩法装配签名。每个实例只建一套房间、占席和回执索引。
export function launchRooms(plan, port) {
  return launchCollection([{ plan, port }]);
}

export function launchCollection(entries) {
  const byGame = new Map(),
    byFormat = new Map();
  const sizes = { x1: 2, d1: 3, m1: 4, m2: 4, fuse: 5, fog: 4, fh5: 5, fh8: 8 };
  for (const {
    plan: { game, count },
    port,
  } of entries) {
    if (
      !Object.hasOwn(sizes, game) ||
      count !== sizes[game] ||
      port.game !== game ||
      byGame.has(game)
    )
      throw Error("免费房装配重复或不匹配");
    const format = "free-v2/" + game;
    // 这几类牌桌使用引擎时钟与固定的本局席号。离席另行归档，不重排存活者。
    const party = game === "fuse" || game === "fog" || isFenghuo(game);
    const route = Object.freeze({
      game,
      count,
      port,
      format,
      party,
      min: game === "fuse" ? 2 : count,
    });
    byGame.set(game, route);
    byFormat.set(format, route);
  }
  if (!byGame.size) throw Error("没有可用玩法");
  // 仅建房可从已装配的表中选择玩法。其余操作只信内部日志中的房型。
  function route(r) {
    const binding = byFormat.get(r.format);
    if (!binding) throw Error("房型未装配");
    return binding;
  }
  return (db, clock, eligible, viaDiscord = false) => {
    const rooms = new Map();
    // 每份快照只对应一次引擎推进或启动恢复。草稿共享未变的局面，不共享可写席位。
    const matches = new WeakMap();
    function draft(r) {
      return r && { ...r, members: r.members.map((m) => ({ ...m })), held: [...r.held] };
    }
    let started = false,
      closing = false,
      closed = false,
      firstError;
    const tails = new Map(),
      batches = new Map(),
      placing = new Map(),
      ticking = new Set();
    const pendingPresence = new Set();
    // 仅暂存短断且已确认席的同会话标记。既不进入快照，也不作为登录或入座依据。
    const readyReturn = new Map();
    const lobbyListeners = new Set();
    const announcedOffers = new WeakMap();
    const isolated = new Set(),
      reserved = new Set();
    // 只索引完成恢复或已经提交的占席。保座仍阻止另开一桌，但没有本人操作权。
    const occupancy = new Map();
    function owned(id) {
      const r = occupancy.get(id);
      return member(r, id) ? r : undefined;
    }
    const held = (id) => occupancy.has(id) && !owned(id);
    function install(r, old) {
      if (old) {
        for (const m of old.members) if (occupancy.get(m.id) === old) occupancy.delete(m.id);
        for (const m of old.held) if (occupancy.get(m.id) === old) occupancy.delete(m.id);
      }
      if (r.members.length || r.held.length) rooms.set(r.id, r);
      else rooms.delete(r.id);
      for (const m of r.members) occupancy.set(m.id, r);
      for (const m of r.held) occupancy.set(m.id, r);
    }
    const time = (r, sample = clock()) => Math.max(r.at, sample - r.offset);
    function quarantine(key, accounts) {
      if (key && !isolated.has(key)) {
        isolated.add(key);
        // 仅发布聚合计数。启动扫描完成前不逐桌告警。
        if (started) channel("odysseia.rooms.isolated").publish(isolated.size);
      }
      const r = rooms.get(key);
      for (const id of accounts) reserved.add(id);
      if (r) for (const m of [...r.members, ...r.held]) reserved.add(m.id);
    }
    function isolate(key, accounts, stage) {
      quarantine(key, accounts);
      firstError ??= Error("房间状态待核验：" + stage);
    }
    function unavailable(id) {
      return closed || reserved.has(id) || isolated.has(owned(id)?.id);
    }
    // 只释放未提交的读取。迟回仍由 race 接收；保存一旦开始就必须等它落定。
    async function readUntilLost(signal, read) {
      const pending = Promise.resolve().then(() => (signal?.aborted ? undefined : read()));
      if (!signal || signal.aborted) return pending;
      const stop = Promise.withResolvers();
      const lost = () => stop.resolve();
      signal.addEventListener("abort", lost, { once: true });
      try {
        return await Promise.race([pending, stop.promise]);
      } finally {
        signal.removeEventListener("abort", lost);
      }
    }
    function readReceipt(id, actionId, current) {
      return readUntilLost(current.signal, () => db.receipt(id, actionId));
    }
    // 同一权威时刻按房收集。先处理早于该时刻的事件；行动本身到点优先超时。
    // 先收到 pulse 也要给同刻动作一次入队机会，不能由数据库完成时刻改判。
    function enqueue(key, at, owner, actionId, run, isPresence = false, exit) {
      if (
        !started ||
        (closing && !isPresence) ||
        isolated.has(key) ||
        (owner && reserved.has(owner))
      )
        return Promise.reject(Error("房间不可用"));
      const token = key + "/" + at;
      let batch = batches.get(token);
      if (!batch) {
        const items = [];
        const prior = tails.get(key) ?? Promise.resolve();
        const task = prior.then(async () => {
          if (rooms.has(key)) await new Promise((done) => setTimeout(done, 1));
          batches.delete(token);
          if (isolated.has(key)) throw Error("房间已隔离");
          try {
            if (items.some((i) => i.owner && reserved.has(i.owner))) throw Error("占席待核验");
            // 同毫秒首帧前已收到动作时，按序落实该席排在动作之前的上下线。
            // 不能等待本批的完成承诺，也不能抢先结算这一刻的行动钟和同批离席。
            for (const item of items) {
              if (!item.isPresence) continue;
              const follows = (i) =>
                i.owner === item.owner && i.order > item.order && (i.actionId || i.exit);
              if (items.some(follows)) {
                await item.run(true);
                item.handled = true;
              }
            }
            const exits = await collectExits(key, at, items);
            for (const item of items)
              if (item.actionId) item.value = await item.run(exits, item.order);
            if (exits.length) await due(key, at, exits);
            for (const item of items)
              if (!item.actionId && !item.handled) item.value = await item.run();
            if (rooms.has(key)) await due(key, at);
            // 同窗响应已受理，若本人随后同批离席，不能再回送离开前的私有帧。
            for (const item of items)
              if (item.actionId && item.value.ok && !member(rooms.get(key), item.owner))
                item.value = { ok: true, room: null };
          } catch {
            isolate(key, items.map((i) => i.owner).filter(Boolean), "受理");
            throw firstError;
          }
        });
        const done = task.catch(() => {});
        tails.set(key, done);
        void done.then(() => {
          if (tails.get(key) === done) tails.delete(key);
        });
        batch = { items, task };
        batches.set(token, batch);
      }
      const item = { owner, actionId, run, isPresence, exit, order: batch.items.length };
      batch.items.push(item);
      return batch.task.then(() => item.value);
    }
    async function place(owner, run) {
      if (placing.has(owner) || reserved.has(owner)) throw Error("入座待核验");
      const ready = Promise.withResolvers();
      placing.set(owner, ready.promise);
      try {
        return await run();
      } finally {
        placing.delete(owner);
        ready.resolve();
      }
    }
    function inspect(r) {
      if (!r.snapshot) return null;
      const match = matches.get(r.snapshot);
      if (!match || match.gameId !== r.gameId || match.version !== r.snapshot.stateVersion)
        throw Error("房间局面与持久修订不符");
      return match;
    }
    // 原始席位与活跃占席分开。离桌后允许另开新桌，旧局不能以另一个账户补位。
    function checkLineup(r, match) {
      const { game, count, port } = route(r);
      if (!match || !isFenghuo(game)) {
        if (r.fenghuoLineup !== undefined) throw Error("房间仍携带上局参局记录");
        return;
      }
      const rows = r.fenghuoLineup;
      if (
        !Array.isArray(rows) ||
        rows.length !== count ||
        !rows.every((p) => fields(p, "seat", "id")) ||
        new Set(rows.map((p) => p.id)).size !== count
      )
        throw Error("烽火三国原席记录缺失或重复");
      for (const [seat, original] of rows.entries()) {
        const current = r.members.find((m) => m.seat === seat);
        const left = port.wonSeat(match.s, seat);
        if (
          !uuid(original.id) ||
          original.seat !== seat ||
          (current ? current.id !== original.id || left : !match.result && !left)
        )
          throw Error("烽火三国原席与当前占席不一致");
      }
    }
    function remember(r, s) {
      const { port } = route(r);
      const timer = port.timer(s);
      const result = port.finish(s);
      const review = !result && !timer && port.review(s) === true;
      if (
        port.id(s) !== r.gameId ||
        (!result && !timer && !review) ||
        (timer && result) ||
        (timer && !Number.isSafeInteger(timer.deadline))
      )
        throw Error("房间时钟或归属无效");
      const match = {
        s,
        timer,
        result,
        review,
        gameId: r.gameId,
        version: r.snapshot.stateVersion,
        mainDeadline: timer && port.mainDeadline ? port.mainDeadline(s) : (timer?.deadline ?? null),
      };
      matches.set(r.snapshot, match);
      return match;
    }
    // 象棋和派对游戏由引擎裁决在局时钟。仅等待室与终局沿用普通保座时间。
    const engineClock = (r) => {
      const { game, party } = route(r);
      return (party || game === "x1") && !!r.snapshot && !inspect(r).result;
    };
    // 组队占用原房的唯一席位。只有本人网页经过会话及个人入口校验后才算上线。
    const reservation = Symbol("Discord 预留");
    const onlineSeat = (m) => !m.reservation && m.until === null && !m.offline;
    // 仅供同一服务端按已认证的账户、原房和本局调用。读取已提交状态，不推进时钟。
    function identityAllowed(owner, roomId, gameId, speak) {
      if (
        !started ||
        closing ||
        closed ||
        !gameId ||
        reserved.has(owner) ||
        isolated.has(roomId) ||
        placing.has(owner)
      )
        return false;
      const r = rooms.get(roomId);
      if (!r || r.gameId !== gameId || r.pause !== null) return false;
      const me = member(r, owner);
      if (!me || !onlineSeat(me) || r.fenghuoLineup?.[me.seat]?.id !== owner) return false;
      const { game, port } = route(r);
      if (!isFenghuo(game)) return false;
      const match = inspect(r);
      if (!match || match.result) return false;
      return speak ? port.identitySpeech(match.s, me.seat) : port.identityAlive(match.s, me.seat);
    }
    function step(r, next) {
      if (!next) return false;
      const { port } = route(r);
      const prior = r.snapshot?.stateVersion ?? 0;
      r.snapshot = port.snapshot(next.state);
      if (r.snapshot.stateVersion !== prior + 1) throw Error("持久修订不连续");
      if (remember(r, next.state).result) {
        reset(r);
        r.held = [];
        for (const m of r.members)
          if (m.offline) {
            m.until = r.at + 60000;
            delete m.offline;
          }
      }
      return true;
    }
    // 只比较大厅已经能看见的字段。私有响应、牌局计时和一般行棋不会产生大厅通知。
    function lobbyChange(old, r, kind, ids) {
      if (!lobbyListeners.size || !r.source || kind === "pause" || kind === "resume" || r.mask)
        return;
      const removed = !r.members.length && !r.held.length;
      const playing = (v) => !!v?.gameId && !inspect(v).result;
      if (
        !removed &&
        old?.gameId &&
        old.gameId === r.gameId &&
        !old.mask &&
        old.members.length === r.members.length &&
        old.host === r.host &&
        playing(old) === playing(r) &&
        kind !== "presence"
      )
        return;
      // 预留总数直接取两份已提交快照，正好到期时也能通知公开空位与原受邀人。
      function summary(v) {
        if (!v?.members.length) return;
        const roster = v.mask ?? v;
        const listed = v.gameId
          ? v.publicPlay && playing(v)
          : v.listed && !v.locked && !v.awaitingHost;
        const watch = v.watchRef && playing(v);
        const host = roster.members.find((m) => m.seat === roster.host);
        if (listed)
          return [
            v.format,
            !!v.gameId,
            !!watch,
            host?.displayName,
            roster.members.length,
            roster.members.filter(onlineSeat).length,
            (announcedOffers.get(v) ?? v.offers)?.length ?? 0,
          ];
        if (watch) return [v.format, true, true, roster.members.length];
      }
      const before = announcedOffers.get(old) ?? old?.offers ?? [],
        after = r.offers ?? [];
      const targets = new Set();
      const changed =
        !old ||
        removed ||
        old.format !== r.format ||
        (old.mask ?? old).members.length !== r.members.length ||
        !!old.listed !== !!r.listed ||
        old.host !== r.host ||
        !!old.gameId !== !!r.gameId;
      for (const offer of before)
        if (changed || !after.some((o) => o.reference === offer.reference))
          targets.add(offer.target);
      for (const offer of after)
        if (changed || !before.some((o) => o.reference === offer.reference))
          targets.add(offer.target);
      const published = !isDeepStrictEqual(summary(old), summary(r));
      if (
        !published &&
        !targets.size &&
        !changed &&
        kind === "team" &&
        old.watchRef === r.watchRef &&
        old.locked === r.locked &&
        old.recruitUntil === r.recruitUntil
      )
        return;
      const change = {
        roomId: r.id,
        source: structuredClone(r.source),
        accounts: [...ids],
        targets: [...targets],
        public: published,
        ...(removed ? { removed: true } : {}),
      };
      for (const listener of lobbyListeners) {
        try {
          listener(change);
        } catch {
          /* 旁路刷新失败不能改变已提交的房间结果。 */
        }
      }
    }
    function prepare(r, kind, receipts = [], privateOwner) {
      if (r.offers?.length) r.offers = heldOffers(r);
      const { game, port } = route(r);
      const old = rooms.get(r.id);
      // 观战由等待房主明确开启。原队再开延续，重新招人、锁房或换游戏后收回。
      if (
        r.watchRef &&
        (r.locked || !r.members.length || (!r.gameId && (old?.gameId || r.host !== old?.host)))
      )
        delete r.watchRef;
      // 进入等待室或首次读取旧停点时补一次。重读、上下线、自动撤销准备和到期不续期。
      if (r.snapshot) delete r.waitingUntil;
      else if (
        r.waitingUntil === undefined ||
        kind === "join" ||
        kind === "team" ||
        kind === "social" ||
        kind === "transfer" ||
        kind === "claim" ||
        kind === "leave" ||
        (kind === "ready" &&
          receipts.length &&
          r.members.some((m) => m.ready !== member(old, m.id).ready))
      )
        r.waitingUntil = r.at + waitingIdle;
      const ids = new Set([...(old?.members ?? []), ...r.members].map((m) => m.id));
      // 只冻结公开座位字段，绝不缓存任何受众的私有帧。公开窗推进时一并揭晓。
      const match = inspect(r);
      checkLineup(r, match);
      const state = match?.s;
      const masked = state && port.concealDeparture?.(state);
      if (!masked || r.mask?.version !== port.version(state)) delete r.mask;
      const departed = old?.members.filter((m) => !member(r, m.id)) ?? [];
      let notify = privateOwner ? [privateOwner] : [...ids];
      const only = kind === "act" && !departed.length && state && port.privateSeats?.(state);
      if (only) {
        // 选人只回本人，索要只通知当事双方。其他席的房间版本、时钟和推送均保持原样。
        notify = r.members.filter(({ seat }) => only.includes(seat)).map((m) => m.id);
      } else if (departed.length && masked && old.snapshot) {
        r.mask ??= {
          version: port.version(state),
          host: old.host,
          readyEpoch: old.readyEpoch,
          members: old.members.map(({ seat, displayName, ready, until }) => ({
            seat,
            displayName,
            ready,
            until,
          })),
        };
        if (port.version(inspect(old).s) === port.version(state)) {
          notify = departed.map((m) => m.id);
          if (privateOwner) notify.push(privateOwner);
        } else {
          // 开窗动作本身必须公开，离席仍按本次新窗遮蔽至收窗。
          r.publicRevision++;
        }
      } else if (kind === "team" || kind === "expireOffer") notify = [];
      else if (!privateOwner) r.publicRevision++;
      if (kind === "team" || kind === "expireOffer") r.teamUpdates = (r.teamUpdates ?? 0) + 1;
      if (!r.gameId) delete r.publicPlay;
      if (r.gameId && !old?.gameId) {
        if (r.listed) r.publicPlay = true;
        delete r.listed;
        delete r.locked;
        delete r.offers;
        if (r.recruitUntil) r.recruitUntil = Math.min(r.recruitUntil, clock() + 30_000);
      }
      r.revision++;
      if (kind === "pause" && r.watchRef) r.watchCheckpoint = r.revision;
      const record = {
        record: { id: r.id, revision: r.revision, snapshot: r },
        members: [...r.members, ...r.held].map(({ id, seat }) => ({ id, seat })),
        event: { kind, game, at: r.at, gameId: r.gameId, seq: r.snapshot?.stateVersion ?? null },
        receipts,
      };
      // 终局随房间修订在同一事务里只记录一次。全员离开时快照会删除，参局资格仍可核对。
      if (isFenghuo(game) && match?.result && (old?.gameId !== r.gameId || !inspect(old)?.result)) {
        record.event.fenghuo = { result: match.result, lineup: r.fenghuoLineup };
      }
      // 跨玩法收拢空席时，按新的席号升序写库，避免旧低位还没腾出。
      if (kind === "change") record.members.sort((a, b) => a.seat - b.seat);
      function publish() {
        install(r, old);
        for (const id of ids) {
          const seat = member(r, id);
          if (!seat || (!seat.ready && !r.change?.approved.includes(seat.seat)) || onlineSeat(seat))
            readyReturn.delete(id);
        }
        if (notify.length) api.onChange(notify);
        lobbyChange(old, r, kind, ids);
        // 悔棋请求等只对玩家可见，不能由观战推送的次数或时间暴露。同刻比较两帧，忽略自然走钟。
        if (
          old?.watchRef &&
          (old.watchRef !== r.watchRef ||
            old.gameId !== r.gameId ||
            (old.publicRevision !== r.publicRevision &&
              old.snapshot !== r.snapshot &&
              !isDeepStrictEqual(publicFrame(old, r.at), publicFrame(r, r.at))))
        )
          api.onWatchChange?.(r.id);
      }
      return { record, publish };
    }
    async function save(r, kind, receipts, privateOwner) {
      const { record, publish } = prepare(r, kind, receipts, privateOwner);
      await db.save(record);
      publish();
    }
    function projectSeat(r, match, seat, at) {
      return route(r).port.project(
        match.s,
        { roomId: r.id, gameId: r.gameId, seat, epoch: r.epoch },
        at,
      );
    }
    // 象棋只取主钟。工坊选人和给牌期间只取对应受众的公开截止。
    function deadlineFor(r, match, game, frame) {
      if (r.pause !== null) return null;
      return game === "fuse" || isFenghuo(game) ? frame.view.deadline : match.mainDeadline;
    }
    // 纯内部读取已提交的局面。调用方另行核验本局观战资格，不借用任何玩家绑定。
    function spectatorView(roomId, d1SeatActions = true) {
      if (!started || closing || closed || !uuid(roomId) || isolated.has(roomId)) return null;
      const r = rooms.get(roomId);
      return r && r.pause === null ? publicFrame(r, time(r), d1SeatActions) : null;
    }
    function publicFrame(r, at, d1SeatActions = true) {
      if (!r.snapshot) return null;
      try {
        const match = inspect(r);
        const { game, port } = route(r);
        const frame = projectSeat(r, match, null, at)?.frame;
        if (
          frame?.game !== game ||
          frame.epoch !== r.epoch ||
          frame.view.gameId !== r.gameId ||
          "allowed" in frame ||
          (game === "fog" && frame.view.roomId !== r.id)
        )
          return null;
        const view = publicTable(game, frame.view, d1SeatActions, port);
        if (!view) return null;
        const clock = { now: at, deadline: deadlineFor(r, match, game, frame) };
        return structuredClone({
          game,
          self: null,
          phase: match.result ? "finished" : "playing",
          frame: { game, view, clock },
        });
      } catch {
        return null;
      }
    }
    // 目录读取不推进时钟、不续期。排队后仍由 joinDigest 在落位前复核房主和入口。
    function canInvite(r, me, capacity, at) {
      return (
        !r.gameId &&
        !r.awaitingHost &&
        me.seat === r.host &&
        r.members.length < capacity &&
        at < r.waitingUntil &&
        (me.until === null || at < me.until)
      );
    }
    function view(owner) {
      if (unavailable(owner)) return null;
      const r = owned(owner);
      if (!r) return null;
      const { game, port, count, party } = route(r);
      const me = member(r, owner);
      if (me.reservation) return null;
      const at = r.pause ?? time(r);
      const visible = r.mask ?? r;
      const roster = visible.members.map((p) => r.members.find((m) => m.seat === p.seat) ?? p);
      const base = {
        mode: "free",
        game,
        roomId: r.id,
        self: me.seat,
        epoch: r.epoch,
        version: r.publicRevision,
        readyEpoch: visible.readyEpoch,
        host: visible.host,
        timing: "标准",
        members: roster.map((p) => {
          const { seat, displayName, ready, until } = p;
          return {
            seat,
            displayName,
            ready,
            online: onlineSeat(p),
            ...(p.reservation ? { reserved: true } : {}),
            reconnectUntil: until === null ? null : until + r.offset,
          };
        }),
      };
      const match = inspect(r);
      if (!match)
        return {
          ...base,
          phase: "waiting",
          ...(r.socialEnabled ? { socialEnabled: true } : {}),
          gameId: null,
          locator: !viaDiscord && canInvite(r, me, count, at) ? r.locator : null,
        };
      if (match.result) {
        const mahjongWin = port.mahjongWin?.(match.result);
        // 只从自然出完后的公开桌牌确认末手炸弹。弃权可能保留上一手，不能据此触发。
        const last =
          game === "d1" && match.result.reason === "empty"
            ? port.project(match.s, { gameId: r.gameId, epoch: r.epoch, seat: null }, at)?.frame
                .view
            : null;
        const finish =
          last?.phase === "finished" &&
          last.version === match.result.version &&
          last.table &&
          last.table.seat === match.result.finisher &&
          last.counts[last.table.seat] === 0
            ? { seat: last.table.seat, version: last.version }
            : null;
        const cards = last?.table?.cards;
        const rocket = finish && cards.length === 2 && cards.includes(52) && cards.includes(53);
        // 四张也可能是三带一。核对引擎已裁定的末手及公开实体，不传点数、明细或历史。
        const play =
          finish && cards.length === 4
            ? match.result.history.findLast((item) => item.type === "play")
            : null;
        const bomb =
          play?.pattern.kind === "bomb" &&
          play.seat === finish.seat &&
          cards.every((card, i) => card === play.cards[i]);
        // 杀法只来自已判将死的公开棋盘，不向客户端发送引擎终局记录。
        const chess =
          game === "x1" && match.result.reason === "checkmate"
            ? port.project(match.s, { gameId: r.gameId, epoch: r.epoch, seat: null }, at)?.frame
                .view.result
            : null;
        return {
          ...base,
          gameId: r.gameId,
          phase: "finished",
          ...(r.socialEnabled ? { socialEnabled: true } : {}),
          ...(r.change
            ? { change: { game: r.change.game, approved: [...r.change.approved] } }
            : {}),
          summary: port.summary(match.result, me.seat),
          ...(isFenghuo(game)
            ? { fenghuoResult: structuredClone(match.result) }
            : party
              ? {
                  partyResult: {
                    winner: match.result.winner,
                    ...(port.outcome?.(match.s) ?? { paint: null }),
                  },
                }
              : {}),
          ...(rocket ? { doudizhuRocket: finish } : {}),
          ...(bomb ? { doudizhuBomb: finish } : {}),
          ...(mahjongWin ? { mahjongWin } : {}),
          ...(chess?.mate ? { xiangqiResult: chess } : {}),
        };
      }
      const projected = projectSeat(r, match, me.seat, at);
      if (!projected) throw Error("缺少本席投影");
      // 象棋答复窗可早于主钟；所有客户端仅接收本次投影的公开窗号。
      const deadline = deadlineFor(r, match, game, projected.frame);
      projected.frame.clock = { now: at, deadline, version: projected.stateVersion };
      const size = party ? port.playerCount(match.s) : count;
      const seats = Array.from({ length: size }, (_, seat) => {
        const player = base.members.find((m) => m.seat === seat);
        const avatar = game === "fuse" && roster.find((m) => m.seat === seat)?.avatar;
        return {
          name: player?.displayName ?? "已离席",
          offline: !player?.online,
          ...(avatar ? { avatar } : {}),
        };
      });
      if (party) projected.frame.seats = seats;
      else projected.frame.view.seats = seats;
      return { ...base, gameId: r.gameId, phase: "playing", ...projected };
    }
    const ok = (id) => ({ ok: true, room: view(id) });
    function reread(id, current) {
      current.onReplay?.();
      return ok(id);
    }
    function remove(r, leaving) {
      // 暗选尚未收窗时保留占席记录，末席离开也不能触发日志提前删除。
      if (r.snapshot && !inspect(r).result && !route(r).party)
        r.held.push(
          ...r.members
            .filter((m) => leaving.includes(m.seat))
            .map(({ id, seat }) => ({ id, seat })),
        );
      r.members = r.members.filter((p) => !leaving.includes(p.seat));
      if (!r.members.length) return;
      if (leaving.includes(r.host)) {
        // 等待室按入座顺序追加，空出的低号席可被后来者占用。全员离线时只保留占位席号。
        const next = r.snapshot
          ? r.members[0]
          : (r.members.find(onlineSeat) ?? r.members.find((m) => m.reservation));
        r.host = (next ?? r.members[0]).seat;
        if (!next) r.awaitingHost = true;
        else delete r.awaitingHost;
        delete r.offers;
        r.locator = locator();
      } else if (!viaDiscord) r.locator = locator();
      reset(r);
    }
    // 只合并同一局的有效主动离席。回执和引擎推进同笔持久化，不提前改在线状态。
    async function collectExits(key, at, items) {
      if (!items.some((i) => i.exit) || !rooms.get(key)?.snapshot) return [];
      await due(key, at - 1);
      const r = rooms.get(key);
      if (!r || !inspect(r)?.timer) return [];
      const exits = [];
      for (const item of items) {
        if (!item.exit) continue;
        const { c, current, access } = item.exit;
        const seat = member(r, item.owner);
        if (!seat || !onlineSeat(seat) || c.roomId !== key || c.gameId !== r.gameId || !current())
          continue;
        if (access && ((await access) || !current())) continue;
        const receipt = {
          owner: item.owner,
          actionId: c.actionId,
          digest: hash(JSON.stringify(c)),
        };
        const saved = await readReceipt(item.owner, c.actionId, current);
        if (saved !== null || !current()) continue;
        exits.push({ item, receipt, owner: item.owner });
      }
      return exits;
    }
    function recheckExits(exits) {
      for (let i = exits.length - 1; i >= 0; i--) {
        const { item } = exits[i];
        if (item.exit.current()) continue;
        item.value = fail("UNAUTHORIZED");
        item.handled = true;
        exits.splice(i, 1);
      }
    }
    // 保留后备请求直到动作受理。按席选首笔有效离席，其余走回执重读或过期拒绝。
    function firstExits(exits) {
      const seen = new Set();
      return exits.filter(({ owner }) => {
        if (seen.has(owner)) return false;
        seen.add(owner);
        return true;
      });
    }
    function departures(r, at, exits) {
      // 象棋同刻认输按权威受理先后，断线没有在局离席截止。
      if (engineClock(r) && exits.length) return exits.map((e) => member(r, e.owner).seat);
      return r.members
        .filter((m) => m.until === at || exits.some((e) => e.owner === m.id))
        .map((m) => m.seat)
        .sort((a, b) => a - b);
    }
    function acknowledge(exits) {
      for (const { item } of exits.splice(0)) {
        item.handled = true;
        item.value = { ok: true, room: null };
      }
    }
    function nextAt(r, match = inspect(r)) {
      if (match?.review) return Infinity;
      let at = match ? (match.timer?.deadline ?? Infinity) : r.waitingUntil;
      for (const m of r.members) at = Math.min(at, m.until ?? Infinity);
      return at;
    }
    // 队中还有较早的提交时，必须等它落库后再判断本次边界。
    function needsPulse(r, sample) {
      if (isolated.has(r.id)) return false;
      if (tails.has(r.id) || time(r, sample) >= nextAt(r)) return true;
      // 预留按绝对时间失效。只唤醒对应的大厅，不写房、不续等候、不推进对局。
      if (lobbyListeners.size && r.offers?.length && !r.gameId) {
        const before = announcedOffers.get(r) ?? r.offers;
        if (before.some((o) => o.until <= sample)) {
          const offers = before.filter((o) => o.until > sample);
          lobbyChange(
            r,
            { ...r, offers },
            "expireOffer",
            r.members.map((m) => m.id),
          );
          announcedOffers.set(r, offers);
        }
      }
      return false;
    }
    async function due(id, target, exits = []) {
      for (;;) {
        const current = rooms.get(id);
        if (!current) return;
        const match = inspect(current);
        if (match?.review) return;
        const deadline = match?.timer?.deadline ?? Infinity;
        recheckExits(exits);
        const at = Math.min(nextAt(current, match), exits.length ? target : Infinity);
        if (at > target) return;
        const r = draft(current);
        if (at < r.at) throw Error("房间时钟倒退");
        r.at = at;
        const batch = at === target ? exits : [];
        if (batch.length) batch.splice(0, batch.length, ...firstExits(batch));
        const leaving =
          !match && r.waitingUntil === at ? r.members.map((m) => m.seat) : departures(r, at, batch);
        if (match && !match.result) {
          if (!match.timer) throw Error("待裁决房间需要人工处理");
          // 已胡席只移除房间成员并保留占席至终局，不能向引擎再次提交离席。
          const { port } = route(r);
          const active = leaving.filter((seat) => !port.wonSeat?.(match.s, seat));
          if (deadline === at || active.length) {
            const ctx = { now: at, random: randomInt, leaving: active };
            const next =
              deadline === at
                ? port.timeout(match.s, match.timer, ctx)
                : port.leave(match.s, active, { now: at, random: randomInt });
            if (!step(r, next)) throw Error("超时或离席未推进");
          }
        }
        if (leaving.length) remove(r, leaving);
        await save(
          r,
          batch.length ? "leave" : "boundary",
          batch.map((e) => e.receipt),
        );
        acknowledge(batch);
      }
    }
    async function latest(id, at, roomId, action = false, exits = []) {
      const old = owned(id);
      if (!old || old.id !== roomId) return;
      await due(old.id, action ? at - 1 : at);
      const before = rooms.get(old.id);
      if (action && before && inspect(before)?.timer?.deadline === at) await due(old.id, at, exits);
      const r = draft(owned(id));
      if (r && r.id !== roomId) return;
      // 终检可能推进开局时刻。保留原排队顺序，但不能把新局写回开局之前。
      if (r) r.at = Math.max(r.at, at);
      return r;
    }
    function temporary(reason) {
      if (reason === "AUTH_UNAVAILABLE") return fail(reason);
      if (Number.isSafeInteger(reason) && reason > 0)
        return { ...fail("RATE_LIMITED"), retryAfterSeconds: reason };
    }
    // 建房和非开局再开只核本人。调用方在异步返回后复核当前连接，终检另核全桌。
    async function checkOne(id) {
      let allowed, reason;
      try {
        allowed = await eligible([id], (value) => {
          reason = value;
        });
      } catch {
        return fail("UNAVAILABLE");
      }
      if (allowed === false) return temporary(reason) ?? fail("UNAUTHORIZED");
      if (allowed !== true || reason !== undefined) return fail("UNAUTHORIZED");
    }
    function blocked(id, current, replay = false) {
      if (!current()) return fail("UNAUTHORIZED");
      if (closing || unavailable(id) || (replay && placing.has(id))) return fail("UNAVAILABLE");
    }
    // 沿用原房确认代次。取消或换人后，即使再次提议同一玩法，迟到的旧答复也无效。
    function changeGame(r, me, c, current) {
      const next = byGame.get(c.game);
      if (!next || next.format === r.format || next.count < r.members.length)
        return fail("ROOM_UNAVAILABLE");
      const prior = r.change;
      if (prior && prior.game !== c.game) return fail("STALE");
      if (!prior && (me.seat !== r.host || !c.accept)) return fail("STALE");
      if (!c.accept) {
        delete r.change;
        r.readyEpoch++;
        return;
      }
      if (current.mayStart?.(r.source, c.game) === false) return fail("ROOM_UNAVAILABLE");
      // 提议和最后一次确认均以当前连接为准，不能把旧页面切到无法显示的游戏。
      if (current.canDisplay && r.members.some((m) => !current.canDisplay(m.id, c.game)))
        return fail("ROOM_UNAVAILABLE");
      const approved = prior?.approved ?? [];
      if (approved.includes(me.seat)) return fail("STALE");
      if (approved.length + 1 < r.members.length) {
        if (!prior) r.readyEpoch++;
        r.change = { game: c.game, approved: [...approved, me.seat] };
        return;
      }
      // 只在当前已绑定且有效的连接上完成变更。开局仍须重新准备，沿用原有全桌终检。
      const people = new Map();
      for (const m of r.members) {
        if (!onlineSeat(m)) return fail("ROOM_UNAVAILABLE");
        const player = current.confirmMember ? current.confirmMember(m.id) : m;
        if (!player || player.id !== m.id) return fail("ROOM_UNAVAILABLE");
        people.set(m.id, player);
      }
      const host = r.members.find((m) => m.seat === r.host);
      r.format = next.format;
      r.snapshot = r.gameId = null;
      delete r.fenghuoLineup;
      r.epoch++;
      r.locator = locator();
      delete r.recruitUntil;
      delete r.recruitVersion;
      // 小号空位从前向后补齐，保留房主的账户及其余人的真实入桌顺序。
      const slots = new Map(
        [...r.members].sort((a, b) => a.seat - b.seat).map((m, i) => [m.id, i]),
      );
      r.members = r.members.map((m) => ({
        ...profile(next.game, people.get(m.id)),
        seat: slots.get(m.id),
        until: null,
        ready: false,
      }));
      r.host = slots.get(host.id);
      reset(r);
    }
    async function command(player, c, current, at, roomId, exits = [], order, access) {
      const id = player.id;
      if (!current()) return fail("UNAUTHORIZED");
      let r = await latest(id, at, roomId, c.type === "act", exits);
      if (c.type === "sync") return ok(id);
      const digest = hash(JSON.stringify(c));
      // 只按出队推进后的权威状态判定。房内建房无首写权，在局准备和再开只能重读。
      if (c.type === "create" && roomId) return { replay };
      const match = r && inspect(r);
      const readOnly =
        roomId &&
        (c.type === "ready" || c.type === "again" || c.type === "change") &&
        (!r || (match && !match.result));
      const prior = access || readOnly ? null : await readReceipt(id, c.actionId, current);
      if (!current()) return fail("UNAUTHORIZED");
      if (prior !== null && prior !== digest) return fail();
      if (c.type !== "create" && prior !== null) return reread(id, current);
      const receipts = [{ owner: id, actionId: c.actionId, digest }];
      if (c.type === "create") {
        if (closing || unavailable(id)) return fail("UNAVAILABLE");
        if (prior === null && (owned(id) || held(id))) return fail("ROOM_UNAVAILABLE");
        // 内部组队操作只保留名额，还没有网页会话。实际到场及全桌开局仍核验会话。
        const token = viaDiscord && current[reservation];
        const denial = token ? undefined : await checkOne(id);
        const rejected = blocked(id, current) ?? denial;
        if (rejected) return rejected;
        if (prior !== null) return reread(id, current);
        if (owned(id) || held(id)) return fail("ROOM_UNAVAILABLE");
        const { format } = byGame.get(c.game);
        r = {
          format,
          ...(viaDiscord ? { source: structuredClone(current.source) } : {}),
          id: token ? token.teamId : randomUUID(),
          ...(token?.listed ? { listed: true } : {}),
          ...(token?.recruit
            ? { listed: true, recruitUntil: clock() + 600000, recruitVersion: 1 }
            : {}),
          gameId: null,
          snapshot: null,
          epoch: 1,
          readyEpoch: 1,
          host: 0,
          at,
          offset: 0,
          pause: null,
          locator: locator(),
          revision: 0,
          held: [],
          publicRevision: 0,
          members: [
            {
              ...profile(c.game, player),
              seat: 0,
              until: null,
              ready: false,
              ...(token ? { reservation: token.reservation } : {}),
            },
          ],
        };
        if (
          token?.offers?.length &&
          !manage(r, r.members[0], { ...token, op: "invite", game: c.game })
        )
          return fail("ROOM_UNAVAILABLE");
        await save(r, "create", receipts);
        return ok(id);
      }
      // 不合法或旧窗动作只可能重读，慢查询移出队列，不让无效输入阻塞到期事件。
      async function replay() {
        const denied = await access;
        if (!current()) return fail("UNAUTHORIZED");
        if (denied) return denied;
        const saved = await readReceipt(id, c.actionId, current);
        if (!current()) return fail("UNAUTHORIZED");
        if (saved !== null && saved !== digest) return fail();
        if (c.type === "create") {
          // 即使同批先离席，原房队列也不能取得建房权。只有同号同内容才复核建房资格。
          if (closing || unavailable(id)) return fail("UNAVAILABLE");
          if (saved === null) return fail("ROOM_UNAVAILABLE");
          const refusal = blocked(id, current, true);
          if (refusal) return refusal;
          const denial = await checkOne(id);
          return blocked(id, current, true) ?? denial ?? reread(id, current);
        }
        if (saved !== null) return reread(id, current);
      }
      const reject = (code) =>
        access || readOnly ? { replay: async () => (await replay()) ?? fail(code) } : fail(code);
      if (!r || r.id !== c.roomId || r.gameId !== c.gameId) return reject("STALE");
      const { port, min, game } = route(r);
      const me = member(r, id);
      if (!onlineSeat(me)) return reject("UNAUTHORIZED");
      const ctx = { now: r.at, random: randomInt };
      let privateOwner;
      if (c.type === "act") {
        if (!match?.timer || match.result) return reject("STALE");
        const before = port.version(match.s);
        if (c.expectedVersion !== before) return reject("STALE");
        const deferred = port.concealDeparture?.(match.s);
        function prepare() {
          recheckExits(exits);
          // 先到的同号离席优先。只在试算中排除后到的同号离席，动作非法时保留原批次。
          const conflicts = (e) => e.owner === id && e.receipt.actionId === c.actionId;
          const other = exits.find(conflicts);
          if (other && other.item.order < order) return null;
          const remaining = other ? exits.filter((e) => !conflicts(e)) : exits;
          // 暗窗先锁同刻合法响应，离席留给整批动作之后的 due。
          const selected = deferred ? remaining : firstExits(remaining);
          const leaving = deferred ? [] : departures(r, at, selected);
          const active = leaving.filter((seat) => !port.wonSeat?.(match.s, seat));
          const next = port.act(match.s, { roomId: r.id, gameId: r.gameId, seat: me.seat }, c, {
            ...ctx,
            leaving: active,
          });
          return next && { next, leaving, selected };
        }
        let draft = prepare();
        if (!draft) return reject();
        if (access) {
          const previous = await replay();
          if (!current()) return fail("UNAUTHORIZED");
          if (previous) return previous;
          // 仅同批离席在核验或查重中失效时，才需按剩余离席重新裁决。
          if (exits.some((e) => !e.item.exit.current())) {
            draft = prepare();
            if (!draft) return fail();
          }
        }
        const { next, selected, leaving } = draft;
        step(r, next);
        if (selected !== exits) exits.splice(0, exits.length, ...selected);
        if (deferred) exits = [];
        if (leaving.length) remove(r, leaving);
        if (
          !port.finish(next.state) &&
          port.version(next.state) === before &&
          !(isFenghuo(game) && leaving.length)
        )
          privateOwner = id;
      } else if (c.type === "leave") {
        if (access) {
          const previous = await replay();
          if (!current()) return fail("UNAUTHORIZED");
          if (previous) return previous;
        }
        if (
          match &&
          !match.result &&
          !port.wonSeat?.(match.s, me.seat) &&
          (!match.timer || !step(r, port.leave(match.s, [me.seat], ctx)))
        )
          return fail();
        remove(r, [me.seat]);
      } else if (c.type === "change") {
        if (!match?.result || r.readyEpoch !== c.readyEpoch) return reject("STALE");
        const denied = blocked(id, current) ?? changeGame(r, me, c, current);
        if (denied) return denied;
      } else {
        const ready = c.type === "again" || c.ready;
        if (
          r.readyEpoch !== c.readyEpoch ||
          (c.type === "ready" ? match : !match?.result) ||
          (ready && r.socialEnabled !== c.socialEnabled)
        )
          return reject("STALE");
        if (closing || unavailable(id)) return fail("UNAVAILABLE");
        // 末席意向暂不写入，拒绝时只能撤销已经保存的准备。
        if (c.type === "again" && r.change) {
          delete r.change;
          r.readyEpoch++;
        }
        if (ready && current.mayStart?.(r.source, route(r).game) === false)
          return fail("ROOM_UNAVAILABLE");
        const confirmed = ready && r.members.every((m) => m === me || m.ready);
        // 末位必须在全员到场时提交，避免所有人都已确认却无人还能发起再开。
        if (confirmed && !r.members.every(onlineSeat)) return fail("ROOM_UNAVAILABLE");
        const unanimous = confirmed;
        const opening = unanimous && r.members.length >= min;
        if (c.type === "again" && !opening) {
          const denial = await checkOne(id);
          const rejected = blocked(id, current) ?? denial;
          if (rejected) return rejected;
          if (current.mayStart?.(r.source, route(r).game) === false)
            return fail("ROOM_UNAVAILABLE");
          if (unanimous) {
            // 有人已离桌，余席都确认才回等待室补人。
            r.snapshot = r.gameId = null;
            delete r.fenghuoLineup;
            delete r.recruitUntil;
            delete r.recruitVersion;
            r.locator = locator();
            r.epoch++;
            reset(r);
          } else me.ready = true;
        } else if (opening) {
          const ids = r.members.map((m) => m.id);
          const denied = new Set();
          let allEligible, reason;
          const report = (value) => {
            reason = value ?? 0;
          };
          try {
            allEligible = await eligible(ids, report, {
              id,
              denied(owner) {
                denied.add(owner);
              },
            });
          } catch {
            allEligible = false;
          }
          // 仅网关明确撤权的席位清准备。作为房间变更单独保存，不带确认人的回执。
          if (denied.size && !closing && !unavailable(id)) {
            const revoked = r.members.filter((m) => m.ready && denied.has(m.id));
            if (revoked.length) {
              for (const m of revoked) m.ready = false;
              r.readyEpoch++;
              await save(r, "ready");
            }
          }
          if (!current() || denied.has(id)) return fail("UNAUTHORIZED");
          if (closing || unavailable(id)) return fail("UNAVAILABLE");
          if (
            denied.size ||
            allEligible !== true ||
            reason !== undefined ||
            current.mayStart?.(r.source, route(r).game) === false
          ) {
            // 只告诉旁席本轮未开局。具体原因和等待时间仅随确认人的回执返回。
            api.onStartPending?.(
              ids.filter((peer) => peer !== id),
              { roomId: r.id, readyEpoch: r.readyEpoch },
            );
            return (!denied.size && temporary(reason)) || fail("ROOM_UNAVAILABLE");
          }
          r.at = time(r);
          r.gameId = randomUUID();
          r.snapshot = null;
          r.epoch++;
          reset(r);
          if (game === "fuse") {
            // 只在换局时压缩空席。升序移动，先释放低位，房主仍是原账号。
            const host = r.members.find((m) => m.seat === r.host);
            r.members
              .sort((a, b) => a.seat - b.seat)
              .forEach((m, seat) => {
                m.seat = seat;
              });
            r.host = host.seat;
          }
          if (isFenghuo(game))
            r.fenghuoLineup = r.members
              .map(({ id, seat }) => ({ id, seat }))
              .sort((a, b) => a.seat - b.seat);
          if (!step(r, port.init(r.gameId, { now: r.at, random: randomInt }, r.members.length)))
            throw Error("开局失败");
        } else me.ready = ready;
      }
      await save(r, c.type, [...receipts, ...exits.map((e) => e.receipt)], privateOwner);
      acknowledge(exits);
      return ok(id);
    }
    // 等待房是唯一占席依据。邀请只保留名额，确认加入后才构成成员。
    function heldOffers(r, revision) {
      return (r.offers ?? []).filter(
        (o) => o.until > clock() && (!revision || o.revision === revision),
      );
    }
    function uniqueOffers(offers) {
      return (
        new Set(offers.map((o) => o.target)).size === offers.length &&
        new Set(offers.map((o) => o.reference)).size === offers.length
      );
    }
    function access(r, revision) {
      const pending = heldOffers(r, revision);
      const remaining = r.gameId ? 0 : route(r).count - r.members.length - pending.length;
      const open =
        r.listed && !r.locked && !r.gameId && !r.awaitingHost && time(r) < r.waitingUntil;
      const until = r.recruitUntil > clock() ? r.recruitUntil : undefined;
      return {
        mode: !r.listed ? "friends" : pending.length ? "mixed" : "public",
        locked: !!r.locked,
        pending,
        remaining,
        publicSlots: open ? remaining : 0,
        ...(until ? { recruitUntil: until, recruitVersion: r.recruitVersion ?? 1 } : {}),
      };
    }
    function sameArea(r, area) {
      return (
        !!r.source &&
        r.source.guildId === area.guildId &&
        r.source.channelId === area.channelId &&
        r.source.parentId === area.parentId
      );
    }
    function publicEntry(r, source, revision) {
      if (
        !r?.members.length ||
        isolated.has(r.id) ||
        !sameArea(r, source) ||
        (!r.gameId && time(r) >= r.waitingUntil)
      )
        return;
      const { publicSlots, mode, recruitUntil, recruitVersion } = access(r, revision);
      if ((!r.listed || r.locked || r.awaitingHost) && !recruitUntil) return;
      const { count: capacity, game } = route(r);
      const visible = r.mask ?? r;
      const owner = r.members.find((m) => m.seat === visible.host);
      if (!owner) return;
      return {
        roomId: r.id,
        game,
        capacity,
        members: visible.members.length,
        owner: owner.id,
        publicSlots,
        mode,
        ...(recruitUntil ? { recruitUntil, recruitVersion } : {}),
        playing: !!r.gameId,
      };
    }
    function addMember(r, player, token) {
      const { count, game } = route(r);
      const seat = Array.from({ length: count }, (_, i) => i).find(
        (i) => !r.members.some((p) => p.seat === i),
      );
      if (seat === undefined) return false;
      r.members.push({
        ...profile(game, player),
        seat,
        ready: false,
        ...(token ? { reservation: token, until: null } : { until: r.at + 60000 }),
      });
      reset(r);
      return true;
    }
    function manage(r, me, change) {
      if (me.seat !== r.host || r.awaitingHost) return false;
      // 房主变更、退队、加人都可能比按钮更早入队。仅以实际出队时的状态裁定。
      const currentGame = route(r).game;
      if ((change.game !== undefined || isFenghuo(currentGame)) && change.game !== currentGame)
        return false;
      const { op, revision } = change;
      const { pending, remaining, recruitUntil } = access(r, revision);
      if (op === "social") {
        if (r.listed || r.gameId || !r.source || typeof change.enabled !== "boolean") return false;
        if (change.enabled !== !!r.socialEnabled) {
          if (change.enabled) r.socialEnabled = true;
          else delete r.socialEnabled;
          reset(r);
        }
      } else if (op === "openWatch" || op === "closeWatch") {
        if (r.locked || r.gameId || !r.source || change.game !== route(r).game) return false;
        if (op === "openWatch") r.watchRef ??= randomBytes(16).toString("base64url");
        else delete r.watchRef;
      } else if (op === "transfer" || op === "kick") {
        const target = member(r, change.targetAccount);
        if (!target || target === me || unavailable(target.id) || placing.has(target.id))
          return false;
        if (op === "kick") {
          if (r.gameId) return false;
          remove(r, [target.seat]);
        } else {
          if (!target.reservation && !onlineSeat(target)) return false;
          r.host = target.seat;
          r.locator = locator();
          // 移交不撤回已确认的准备与留座，旧房主的换游戏提议不再有效。
          if (r.change) {
            delete r.change;
            r.readyEpoch++;
          }
        }
      } else if (op === "invite") {
        if (
          (r.revision &&
            (change.game !== route(r).game || !canInvite(r, me, route(r).count, time(r)))) ||
          change.offers.length > remaining
        )
          return false;
        if (
          change.offers.some(
            (o) => o.until <= clock() || pending.some((p) => p.target === o.target),
          )
        )
          return false;
        const offered = pending.concat(change.offers);
        if (isFenghuo(route(r).game) && !uniqueOffers(offered)) return false;
        r.offers = offered;
      } else if (op === "cancelInvite" || op === "decline") {
        r.offers = pending.filter(
          (o) =>
            o.reference !== change.reference || (op === "decline" && o.target !== change.target),
        );
        if (r.offers.length === pending.length) return false;
      } else if (op === "publishRoom" || op === "recruit") {
        if (r.locked) return false;
        // 招募与公开补位都取消私人桌互动授权。原有准备不能跨设置沿用。
        if (r.socialEnabled) {
          delete r.socialEnabled;
          reset(r);
        }
        r.listed = true;
        if (op === "recruit" && !recruitUntil) {
          // 固定到发布时的修订，人数变化不换代，撤回再发即使在同毫秒也能区分。
          r.recruitUntil = clock() + 600000;
          r.recruitVersion = r.revision + 1;
        }
      } else if (op === "stopPublic" || op === "withdraw" || op === "lock") {
        if (op === "stopPublic") delete r.listed;
        if (op === "lock") r.locked = true;
        delete r.recruitUntil;
        delete r.recruitVersion;
      } else if (op === "unlock") {
        delete r.locked;
      } else return false;
      return true;
    }
    async function enterWaiting(
      id,
      teamId,
      source,
      current,
      { game, revision, reference, target, switchFrom, recruitVersion },
    ) {
      if (!viaDiscord || closing || !current() || placing.has(id) || unavailable(id) || held(id))
        return false;
      const old = owned(id),
        dest = rooms.get(teamId);
      if (!dest || dest.gameId || !sameArea(dest, source) || isolated.has(teamId)) return false;
      if (
        old?.id !== switchFrom ||
        old?.gameId ||
        old === dest ||
        (old && (!db.move || !sameArea(old, source)))
      )
        return false;
      return place(id, async () => {
        const sample = clock();
        // 两桌按同一顺序入队，防止两人对换时互等。入队后先落实已有超时，再次核验归属。
        const ordered = old ? [old, dest].sort((a, b) => a.id.localeCompare(b.id)) : [dest];
        const enter = async (index) => {
          const room = ordered[index];
          if (room) {
            // 第二桌尚未入队时可能开始停机。两桌都未写入，保留原席并让首桌照常保存停点。
            if (closing || !current() || unavailable(id) || isolated.has(room.id)) return false;
            return enqueue(room.id, time(room, sample), id, false, () => enter(index + 1));
          }
          for (const row of ordered) await due(row.id, time(row, sample));
          if (closing || !current() || unavailable(id) || held(id) || owned(id)?.id !== switchFrom)
            return false;
          const from = draft(owned(id)),
            to = draft(rooms.get(teamId));
          if (
            !to ||
            route(to).game !== game ||
            to.gameId ||
            from?.gameId ||
            !sameArea(to, source) ||
            to.awaitingHost ||
            time(to) >= to.waitingUntil
          )
            return false;
          const currentAccess = access(to, revision);
          if (recruitVersion !== undefined && currentAccess.recruitVersion !== recruitVersion)
            return false;
          const { pending, publicSlots } = currentAccess;
          const ours = pending.find((o) => o.target === target);
          if (reference ? ours?.reference !== reference : !publicSlots) return false;
          to.at = time(to, sample);
          to.offers = pending.filter((o) => o !== ours);
          if (!addMember(to, { id, displayName: "待入席" }, randomUUID())) return false;
          if (!from) {
            await save(to, "join");
            return true;
          }
          from.at = time(from, sample);
          remove(from, [member(from, id).seat]);
          const leaving = prepare(from, "leave"),
            joining = prepare(to, "join");
          // 永远不先写离席。目标座冲突则两个草稿一并丢弃，未确认的提交保留隔离待查。
          if (!(await db.move(leaving.record, joining.record))) return false;
          leaving.publish();
          joining.publish();
          return true;
        };
        return enter(0);
      });
    }
    // 组队变更同样经过单房队列。等候期间若已开局、解散或换房，旧按钮不能生效。
    async function changeTeam(id, teamId, kind, current, update, distinct) {
      const old = owned(id);
      if (!viaDiscord || !old || old.id !== teamId || unavailable(id) || placing.has(id))
        return false;
      const at = time(old);
      return enqueue(teamId, at, id, false, async () => {
        const r = await latest(id, at, teamId);
        if (
          !r ||
          (r.gameId && !(kind === "transfer" && inspect(r).result)) ||
          closing ||
          !current()
        )
          return false;
        if (distinct && r.members.length > 1) {
          const teammates = r.members.filter((m) => m.id !== id).map((m) => m.id);
          if (!(await distinct(teammates)) || closing || !current()) return false;
        }
        const epoch = r.readyEpoch;
        if (!update(r, member(r, id))) return false;
        if (kind === "social" && epoch === r.readyEpoch) return true;
        // 只有准备条件发生改变才向所有在席成员广播新一轮准备。
        await save(r, kind === "team" && epoch !== r.readyEpoch ? "social" : kind);
        return true;
      });
    }
    const api = {
      assertRestored() {
        if (!started || closing || firstError) throw Error("房间未完整恢复");
        return isolated.size;
      },
      onChange() {},
      async start() {
        if (started || closing) throw Error("房间实例不可重复启动");
        const rows = await db.load();
        const owners = new Set();
        for (const row of rows) {
          const r = structuredClone(row.snapshot);
          // 回退至不识别观战的版本会保留旧字段。只有与上次停点一致的许可才延续。
          if (r.pause !== null && r.watchCheckpoint !== r.revision) delete r.watchRef;
          delete r.watchCheckpoint;
          const { count, min, port, party } = route(r);
          if (
            !uuid(row.id) ||
            rooms.has(row.id) ||
            r.id !== row.id ||
            r.revision !== row.revision ||
            !Number.isSafeInteger(r.revision) ||
            r.revision < 1 ||
            !Number.isSafeInteger(r.at) ||
            r.at < 0 ||
            !Number.isSafeInteger(r.epoch) ||
            r.epoch < 1 ||
            !Number.isSafeInteger(r.readyEpoch) ||
            r.readyEpoch < 1 ||
            !Number.isSafeInteger(r.publicRevision) ||
            r.publicRevision < 1 ||
            typeof r.locator !== "string" ||
            !r.locator ||
            (r.pause !== null && (!Number.isSafeInteger(r.pause) || r.pause !== r.at)) ||
            !Array.isArray(r.members) ||
            !Array.isArray(r.held) ||
            (r.members.length && !r.members.some((m) => m.seat === r.host)) ||
            (r.gameId === null
              ? r.snapshot !== null
              : typeof r.gameId !== "string" || !r.gameId || !r.snapshot)
          )
            throw Error("房间日志结构或停点无效");
          const match = r.snapshot ? remember(r, port.restore(r.snapshot)) : null;
          checkLineup(r, match);
          const bindings = [...r.members, ...r.held];
          const size = party && match ? port.playerCount(match.s) : count;
          if (
            !bindings.length ||
            !Number.isInteger(size) ||
            size < min ||
            size > count ||
            bindings.length > size ||
            (r.offers &&
              (!Array.isArray(r.offers) ||
                r.gameId ||
                !r.source ||
                r.offers.length + bindings.length > size ||
                (isFenghuo(route(r).game) && !uniqueOffers(r.offers)) ||
                r.offers.some(
                  (o) =>
                    !o ||
                    !/^[a-f0-9]{64}$/.test(o.target) ||
                    !/^[\w-]{22}$/.test(o.reference) ||
                    typeof o.revision !== "string" ||
                    !Number.isSafeInteger(o.until),
                ))) ||
            (r.listed !== undefined && (r.listed !== true || !r.source || r.gameId)) ||
            (r.publicPlay !== undefined && (r.publicPlay !== true || !r.source || !r.gameId)) ||
            (r.socialEnabled !== undefined &&
              (r.socialEnabled !== true || !r.source || r.listed || r.publicPlay)) ||
            (r.locked !== undefined && (r.locked !== true || !r.source || r.gameId)) ||
            (r.watchRef !== undefined &&
              (!r.source ||
                r.locked ||
                typeof r.watchRef !== "string" ||
                !/^[\w-]{22}$/.test(r.watchRef))) ||
            (r.recruitUntil !== undefined && !Number.isSafeInteger(r.recruitUntil)) ||
            (r.recruitVersion !== undefined &&
              (r.recruitUntil === undefined ||
                !Number.isSafeInteger(r.recruitVersion) ||
                r.recruitVersion < 1 ||
                r.recruitVersion > r.revision)) ||
            new Set(bindings.map((m) => m.seat)).size !== bindings.length ||
            (r.held.length && (party || !match || match.result))
          )
            throw Error("保座记录无效");
          if (party && match && !match.result) {
            for (let seat = 0; seat < size; seat++) {
              if (!port.wonSeat(match.s, seat) && !r.members.some((m) => m.seat === seat))
                throw Error("在局席位缺少对应成员");
            }
          }
          for (const m of bindings) {
            if (
              !uuid(m.id) ||
              (m.reservation !== undefined &&
                (!viaDiscord ||
                  !uuid(m.reservation) ||
                  m.ready ||
                  m.until !== null ||
                  r.gameId ||
                  !r.source ||
                  r.waitingUntil === undefined)) ||
              owners.has(m.id) ||
              !Number.isInteger(m.seat) ||
              m.seat < 0 ||
              m.seat >= size
            )
              throw Error("座位记录冲突");
            owners.add(m.id);
          }
          // 先核完全部记录再写任何一桌。缺停点不能掩盖损坏的期限或席位。
          if (
            r.members.some(
              (m) =>
                typeof m.ready !== "boolean" ||
                typeof m.displayName !== "string" ||
                (m.until !== null && (!Number.isSafeInteger(m.until) || m.until < 0)),
            )
          )
            throw Error("房间成员或保座期限无效");
          if (
            (r.waitingUntil !== undefined &&
              (r.snapshot ||
                !Number.isSafeInteger(r.waitingUntil) ||
                r.waitingUntil <= r.at ||
                r.waitingUntil - r.at > waitingIdle)) ||
            (r.awaitingHost !== undefined &&
              (r.awaitingHost !== true || r.snapshot || r.members.some(onlineSeat)))
          )
            throw Error("等待房期限或房主状态无效");
          install(r);
          // 不推算停机时长，不改写、推进、发布或释放无停点房间。
          if (r.pause === null) quarantine(r.id, []);
        }
        for (const old of [...rooms.values()]) {
          if (isolated.has(old.id)) continue;
          const r = draft(old);
          r.offset = clock() - r.pause;
          r.pause = null;
          r.epoch++;
          reset(r);
          const timed = engineClock(r);
          for (const m of r.members) {
            if (m.reservation) continue;
            if (timed) {
              m.until = null;
              m.offline = true;
            } else m.until ??= r.at + seatGrace(r, m);
          }
          try {
            // 恢复时尚无接回的连接。同步引擎在线状态，不改变命令版和原截止。
            const { game, port } = route(r);
            if (timed && isFenghuo(game)) {
              for (const m of r.members) {
                const next = port.presence(inspect(r).s, m.seat, "offline", {
                  now: r.at,
                  random: randomInt,
                });
                if (next) step(r, next);
              }
            }
            await save(r, "resume");
          } catch {
            isolate(old.id, [], "恢复");
            break;
          }
        }
        started = true;
        if (isolated.size) channel("odysseia.rooms.isolated").publish(isolated.size);
      },
      view,
      spectatorView,
      identityAlive: (owner, roomId, gameId) => identityAllowed(owner, roomId, gameId, false),
      identitySpeech: (owner, roomId, gameId) => identityAllowed(owner, roomId, gameId, true),
      // 仅供同进程 Bot 入口读取。私有响应窗沿用玩家可见的成员信息，不读取手牌。
      directory(online, allowWatch = false) {
        const watch =
          viaDiscord &&
          allowWatch &&
          ["x1", "d1", "m1", "m2", "fuse", "fog"].every((game) => byGame.has(game));
        function mayWatch(id) {
          return watch && !unavailable(id) && !owned(id) && !held(id) && !placing.has(id);
        }
        function visible(r, source) {
          return (
            watch &&
            started &&
            !closing &&
            r?.watchRef &&
            r.gameId &&
            r.pause === null &&
            r.members.length &&
            !isolated.has(r.id) &&
            sameArea(r, source)
          );
        }
        return {
          games: Object.freeze([...byGame.keys()]),
          onLobby(listener) {
            lobbyListeners.add(listener);
            return () => {
              lobbyListeners.delete(listener);
            };
          },
          summary() {
            let waiting = 0,
              playing = 0;
            for (const r of rooms.values()) {
              if (isolated.has(r.id) || !r.members.length) continue;
              if (!r.gameId) waiting++;
              else if (!inspect(r)?.result) playing++;
            }
            return { waiting, playing, online: online() };
          },
          features: Object.freeze([
            "friends",
            "public",
            "mixed",
            "recruit",
            "browse",
            "dm",
            ...(watch ? ["watch"] : []),
            ...(db.move ? ["switch"] : []),
          ]),
          spectating(source, key) {
            const rows = key ? [rooms.get(key)] : rooms.values();
            const list = [];
            for (const r of rows) {
              if (!visible(r, source)) continue;
              const match = inspect(r);
              if (!match || match.result) continue;
              const { game, count, port } = route(r);
              list.push({
                teamId: r.id,
                ref: r.watchRef,
                game,
                count: game === "fuse" ? port.playerCount(match.s) : count,
              });
            }
            return list;
          },
          mayWatch,
          // 已签发的观众按原区域和本次房主授权读取。没有任何玩家身份或命令版本。
          observe(id, ticket, d1SeatActions = false) {
            if (ticket?.kind !== "watch" || !mayWatch(id)) return null;
            const r = rooms.get(ticket.roomId);
            if (!visible(r, ticket) || r.watchRef !== ticket.ref || ticket.game !== route(r).game)
              return null;
            const packet = spectatorView(r.id, d1SeatActions);
            return packet && { round: r.gameId, packet };
          },
          // 只数本人桌、同区公开桌以及已获准观战的桌。公开房主沿用已公开的席位。
          visibleTables(id, source) {
            if (!viaDiscord || !started || closing) return [];
            const tables = [];
            for (const r of rooms.values()) {
              if (
                !r.members.length ||
                r.pause !== null ||
                isolated.has(r.id) ||
                !sameArea(r, source)
              )
                continue;
              const playing = !!r.gameId;
              if (playing ? inspect(r).result : time(r) >= r.waitingUntil) continue;
              const listed = playing ? r.publicPlay : r.listed && !r.locked && !r.awaitingHost;
              if (!listed && !member(r, id) && !(playing && mayWatch(id) && visible(r, source)))
                continue;
              const roster = r.mask ?? r;
              const find = (m) =>
                r.members.find((p) => p.seat === m.seat) ?? r.held.find((p) => p.seat === m.seat);
              // 联系人搜索凭据可以在对局中自然过期。在席人数按此桌已公开的在线状态核对。
              const active = roster.members.filter(onlineSeat).flatMap((m) => {
                const account = find(m)?.id;
                return account ? [account] : [];
              });
              const host = listed && roster.members.find((m) => m.seat === roster.host);
              const owner = host && !host.reservation && find(host);
              tables.push({
                roomId: r.id,
                game: route(r).game,
                playing,
                online: active,
                ...(owner ? { host: { id: owner.id, name: host.displayName } } : {}),
              });
            }
            return tables;
          },
          // 只给同进程读取本人已经提交的席位。不占座的连接和观众没有社交权限。
          social(id) {
            if (!viaDiscord || !started || closing || unavailable(id) || placing.has(id))
              return null;
            const r = owned(id);
            const me = member(r, id);
            if (!r || !me || me.reservation || r.pause !== null || isolated.has(r.id)) return null;
            const match = inspect(r);
            const { game, port } = route(r);
            const playing = match && !match.result;
            const visible = r.mask ?? r;
            // 公开的整批应答窗全程一致，不能从互动状态推断谁已私选或离席。
            const pending = playing && port.concealDeparture?.(match.s);
            const participants = visible.members.map((m) => {
              const p = r.members.find((x) => x.seat === m.seat);
              const actorId = p?.id ?? r.held.find((x) => x.seat === m.seat)?.id;
              return {
                actorId,
                seat: m.seat,
                watching: false,
                online: onlineSeat(p ?? m),
                alive:
                  !playing ||
                  (isFenghuo(game)
                    ? r.fenghuoLineup?.[m.seat]?.id === actorId && port.inPlay(match.s, m.seat)
                    : !port.wonSeat?.(match.s, m.seat)),
              };
            });
            const actor = participants.find((p) => p.actorId === id);
            if (!actor || participants.some((p) => !p.actorId)) return null;
            return {
              ...actor,
              participants,
              roomId: r.id,
              game,
              gameId: r.gameId,
              phase: !match ? "waiting" : playing ? "playing" : "finished",
              nick: me.displayName,
              ...(me.avatar ? { avatar: me.avatar } : {}),
              owner: !r.awaitingHost && visible.host === me.seat,
              mode: "free",
              private: !r.listed && !r.publicPlay,
              enabled: !!r.socialEnabled,
              ...(pending ? { pendingReveal: true } : {}),
              ...(playing && port.identitySpeech
                ? { identitySpeech: port.identitySpeech(match.s, me.seat) }
                : {}),
            };
          },
          // 多封并存以及服务重启都以原房持有的预留为准，不从 Redis 枚举用户或邀请。
          incoming(source, revision, target) {
            if (!viaDiscord || !started || closing || !revision || !/^[a-f0-9]{64}$/.test(target))
              return [];
            const refs = [];
            for (const r of rooms.values()) {
              if (
                !r.offers?.length ||
                r.gameId ||
                r.awaitingHost ||
                isolated.has(r.id) ||
                time(r) >= r.waitingUntil ||
                !sameArea(r, source)
              )
                continue;
              const own = heldOffers(r, revision).find((o) => o.target === target);
              if (own) refs.push(own);
            }
            return refs.sort((a, b) => b.until - a.until).map((o) => o.reference);
          },
          label(source, roomId, id) {
            const r = rooms.get(roomId);
            if (
              !viaDiscord ||
              !started ||
              closing ||
              !r ||
              (r.gameId && !inspect(r).result) ||
              isolated.has(roomId) ||
              !sameArea(r, source)
            )
              return;
            const m = member(r, id);
            return m && !m.reservation ? m.displayName : undefined;
          },
          capacity(game) {
            return byGame.get(game)?.count;
          },
          hostAccount(teamId) {
            const r = rooms.get(teamId);
            if (
              !viaDiscord ||
              !started ||
              closing ||
              !r ||
              r.gameId ||
              r.awaitingHost ||
              isolated.has(teamId)
            )
              return;
            return r.members.find((m) => m.seat === r.host)?.id;
          },
          browse(source, revision, key) {
            if (!viaDiscord || !started || closing) return [];
            const rows = key ? [rooms.get(key)] : rooms.values();
            const list = [];
            for (const r of rows) {
              const result = publicEntry(r, source, revision);
              if (result && (key || result.publicSlots)) list.push(result);
            }
            return list;
          },
          enter: enterWaiting,
          // 缓存明确缺失才调用。只按原区域和单次邀请引用清理，轮询不延长等待期。
          async releaseOffer(reference, source, revision, current, teamId) {
            if (!viaDiscord || !started || closing || !current()) return;
            const matchesOffer = (r) =>
              r &&
              !r.gameId &&
              !isolated.has(r.id) &&
              sameArea(r, source) &&
              r.offers?.some((o) => o.reference === reference && o.revision === revision);
            const original = teamId ? rooms.get(teamId) : [...rooms.values()].find(matchesOffer);
            if (!matchesOffer(original)) return;
            const owner = original.members.find((m) => m.seat === original.host);
            if (!owner) return;
            await changeTeam(owner.id, original.id, "expireOffer", current, (r) => {
              if (!matchesOffer(r)) return false;
              r.offers = r.offers.filter((o) => o.reference !== reference);
              return true;
            });
          },
          async reserve(id, game, source, current, options) {
            if (!viaDiscord || !byGame.has(game) || !current() || closing || placing.has(id))
              return false;
            const player = { id, displayName: "待入席" };
            const authorize = Object.assign(() => current(), {
              [reservation]: { ...options, reservation: randomUUID() },
              source,
            });
            if (!uuid(options.teamId) || rooms.has(options.teamId)) return false;
            if (owned(id) || held(id)) return false;
            const reply = await api.command(
              player,
              { type: "create", game, mode: "free", preset: "standard", actionId: randomUUID() },
              authorize,
            );
            return reply.ok;
          },
          claim(player, ticket, current) {
            if (ticket.kind !== "seat") return Promise.resolve(false);
            return changeTeam(player.id, ticket.roomId, "claim", current, (r, me) => {
              if (
                !me.reservation ||
                me.reservation !== ticket.reservation ||
                route(r).game !== ticket.game ||
                r.source?.guildId !== ticket.guildId ||
                r.source.channelId !== ticket.channelId ||
                r.source.parentId !== ticket.parentId
              )
                return false;
              delete me.reservation;
              Object.assign(me, profile(route(r).game, player));
              if (r.awaitingHost) {
                r.host = me.seat;
                delete r.awaitingHost;
              }
              return true;
            });
          },
          manage(id, teamId, current, change) {
            if ((change.op === "openWatch" || change.op === "closeWatch") && !watch)
              return Promise.resolve(false);
            const kind =
              change.op === "transfer"
                ? "transfer"
                : change.op === "kick"
                  ? "leave"
                  : change.op === "social"
                    ? "social"
                    : "team";
            return changeTeam(
              id,
              teamId,
              kind,
              current,
              (r, me) => manage(r, me, change),
              change.distinct,
            );
          },
          async releaseRecruitment(match) {
            if (!viaDiscord || !started || closing) throw Error("房间尚未就绪");
            let released = 0;
            // 只处理招募中的公开或混合桌。私桌、已开局的桌及结算桌均不进入本次变更。
            const eligible = (r) =>
              r.source &&
              r.listed &&
              !r.gameId &&
              !isolated.has(r.id) &&
              match(r.source, route(r).game);
            const candidates = [...rooms.values()].filter(eligible);
            for (const room of candidates) {
              const host = room.members.find((m) => m.seat === room.host);
              if (!host) continue;
              const done = await changeTeam(
                host.id,
                room.id,
                "leave",
                () => !closing,
                (r, me) => {
                  if (
                    !eligible(r) ||
                    me.seat !== r.host ||
                    r.recruitVersion !== room.recruitVersion
                  )
                    return false;
                  remove(
                    r,
                    r.members.map((m) => m.seat),
                  );
                  return true;
                },
              );
              if (done) released++;
            }
            return released;
          },
          leave(id, teamId, disband, current, game) {
            return changeTeam(id, teamId, "leave", current, (r, me) => {
              if (game !== route(r).game) return false;
              if (disband && me.seat !== r.host) return false;
              remove(r, disband ? r.members.map((m) => m.seat) : [me.seat]);
              return true;
            });
          },
          seat(id, revision) {
            if (!started || closing || unavailable(id) || placing.has(id)) return null;
            const r = owned(id);
            if (!r) return null;
            const { game, count: capacity } = route(r);
            const me = member(r, id);
            const visible = r.mask ?? r;
            return {
              ...(me.reservation ? { reservation: me.reservation } : {}),
              // 私有响应窗只告知当前席所属房间，不通过队伍名单提前暴露离席。
              roster: r.mask ? [] : r.members.map((m) => m.id),
              owner: r.mask ? "" : r.members.find((m) => m.seat === r.host).id,
              playing: !!r.gameId,
              ...(watch && r.watchRef ? { watchable: true } : {}),
              ...(r.socialEnabled ? { enabled: true } : {}),
              ...(r.gameId && inspect(r).result ? { finished: true } : {}),
              revision: r.publicRevision + (r.teamUpdates ?? 0),
              ...access(r, revision),
              ...(r.publicPlay ? { mode: "public" } : {}),
              statuses: r.mask
                ? []
                : r.members.map((m) =>
                    m.reservation
                      ? "reserved"
                      : !onlineSeat(m)
                        ? "offline"
                        : m.ready
                          ? "ready"
                          : "online",
                  ),
              roomId: r.id,
              ...(r.source ? { source: structuredClone(r.source) } : {}),
              game,
              members: visible.members.length,
              capacity,
              host: !r.awaitingHost && me.seat === visible.host,
              digest: canInvite(r, me, capacity, time(r)) ? hash(r.locator) : null,
            };
          },
        };
      },
      publishableView: (id) => (unavailable(id) || placing.has(id) ? undefined : view(id)),
      command(player, raw, current) {
        return api.receive(player, raw, current);
      },
      receive(player, raw, current, verify, sample) {
        let c;
        try {
          c = canonical(raw);
          if (!valid(c, byGame)) return Promise.resolve(fail());
        } catch {
          return Promise.resolve(fail());
        }
        if (viaDiscord && c.type === "create" && !current.source)
          return Promise.resolve(fail("UNAUTHORIZED"));
        if (
          (c.type === "create" || c.type === "change") &&
          isFenghuo(c.game) &&
          (current.launchOnly || current.sixOnly)
        )
          return Promise.resolve(fail("ROOM_UNAVAILABLE"));
        const id = player.id;
        if (unavailable(id) || placing.has(id)) return Promise.resolve(fail("UNAVAILABLE"));
        const room = owned(id);
        const at = room ? time(room, sample) : (sample ?? clock());
        // 先登记、后读会话。仅限网关的在局消息，客户端不能提供接收时间或核验函数。
        if (verify && c.type !== "act" && c.type !== "leave") return Promise.resolve(fail());
        const access =
          verify &&
          readUntilLost(current.signal, verify).then(
            (allowed) => {
              if (closing) return fail("UNAVAILABLE");
              return allowed === true ? null : fail("UNAUTHORIZED");
            },
            () => fail("UNAVAILABLE"),
          );
        const run = () =>
          enqueue(
            room?.id ?? "owner:" + id,
            at,
            id,
            c.type === "act" ? c.actionId : false,
            (exits, order) => command(player, c, current, at, room?.id, exits, order, access),
            false,
            c.type === "leave" ? { c, current, access } : undefined,
          );
        if (c.type === "create" && !room) return place(id, run);
        return run().then(async (reply) => {
          if (reply.replay) return reply.replay();
          if (c.type !== "sync" || !reply.ok || !uuid(current.receipt) || !current()) return reply;
          // 查询在队尾之外，避免拖住计时与其他玩家。丢回执不能重发动作，更不能据空值断言失败。
          const saved = await readReceipt(id, current.receipt, current).catch(() => undefined);
          if (saved === undefined || !current()) return reply;
          return { ...reply, receipt: saved === null ? "missing" : "confirmed" };
        });
      },
      async joinDigest(player, digest, current = () => true) {
        const original = [...rooms.values()].find((r) => !r.gameId && hash(r.locator) === digest);
        const id = player.id;
        if (!original || placing.has(id) || unavailable(id) || isolated.has(original.id))
          return false;
        const { count } = route(original);
        const sample = clock();
        const returning = !!member(original, id);
        const enter = () => {
          const at = time(rooms.get(original.id) ?? original, sample);
          return enqueue(original.id, at, id, false, async () => {
            await due(original.id, at);
            const room = rooms.get(original.id);
            if (!room || room.gameId || hash(room.locator) !== digest) return false;
            // 原席只读，不延长保座、不代替连接上线，过期后也不能转成新入座。
            if (returning) return !!member(room, id) && current() === true;
            if (
              owned(id) ||
              held(id) ||
              current() !== true ||
              room.members.length + heldOffers(room).length >= count
            )
              return false;
            const r = draft(room);
            r.at = at;
            if (!addMember(r, player)) return false;
            await save(r, "join");
            return true;
          });
        };
        if (returning) return enter();
        return place(id, async () => {
          const previous = occupancy.get(id);
          if (previous) {
            const cutoff = time(previous, sample);
            await enqueue(previous.id, cutoff, id, false, () => due(previous.id, cutoff));
          }
          if (owned(id) || held(id) || unavailable(id)) return false;
          return enter();
        });
      },
      presence(id, online, continuity) {
        if (closing) return Promise.reject(Error("房间正在停止"));
        const sample = clock();
        const wait = placing.get(id);
        if (!wait) return presence(id, online, sample, continuity);
        // 按连接层送达顺序排入同一房间，保留掉线时刻，换端上线排在旧掉线之后。
        const task = wait.then(() => presence(id, online, sample, continuity));
        pendingPresence.add(task);
        return task.finally(() => pendingPresence.delete(task));
      },
      // Socket 定时调用不等待整批落盘。每房至多一个轮询在途，停机仍由 tails 排空。
      schedulePulse(onError) {
        if (closing) return;
        const sample = clock();
        for (const r of rooms.values()) {
          if (ticking.has(r.id) || !needsPulse(r, sample)) continue;
          ticking.add(r.id);
          void enqueue(r.id, time(r, sample), null, false, () => {})
            .catch(onError)
            .finally(() => ticking.delete(r.id));
        }
      },
      async pulse() {
        if (closing) return;
        const sampled = clock();
        const jobs = [...rooms.values()]
          .filter((r) => needsPulse(r, sampled))
          .map((r) => enqueue(r.id, time(r, sampled), null, false, () => {}));
        if ((await Promise.allSettled(jobs)).some((x) => x.status === "rejected"))
          throw firstError ?? Error("部分房间时钟推进失败");
      },
      async pause() {
        if (closing) throw Error("房间已请求暂停");
        closing = true;
        const sampled = clock();
        await Promise.allSettled([...pendingPresence]);
        await Promise.all([...tails.values()]);
        for (const old of [...rooms.values()]) {
          if (isolated.has(old.id) || old.pause !== null) continue;
          try {
            const at = time(old, sampled);
            await due(old.id, at);
            const r = draft(rooms.get(old.id));
            if (!r) continue;
            r.at = r.pause = at;
            await save(r, "pause");
          } catch {
            isolate(old.id, [], "暂停");
          }
        }
        closed = true;
        if (firstError) throw firstError;
      },
    };
    async function presence(id, online, sample, continuity) {
      const room = owned(id);
      if (!room || unavailable(id)) return;
      const at = time(room, sample);
      return enqueue(
        room.id,
        at,
        id,
        false,
        async (beforeAction = false) => {
          const r = await latest(
            id,
            beforeAction && rooms.get(room.id)?.snapshot ? at - 1 : at,
            room.id,
          );
          if (!r) return;
          const me = member(r, id);
          if (me.reservation || online === onlineSeat(me)) return;
          if (beforeAction && me.until !== null && me.until <= at) return;
          r.at = Math.max(r.at, at);
          const timed = engineClock(r);
          const { party, port } = route(r);
          if (timed && party) {
            const match = inspect(r);
            if (!port.wonSeat(match.s, me.seat)) {
              const change = port.presence(match.s, me.seat, online ? "online" : "offline", {
                now: r.at,
                random: randomInt,
              });
              if (change) step(r, change);
            }
          }
          me.until = online || timed ? null : at + seatGrace(r, me);
          if (online && r.awaitingHost) {
            r.host = me.seat;
            delete r.awaitingHost;
          }
          if (!online && timed) me.offline = true;
          else delete me.offline;
          if (
            (me.ready || r.change?.approved.includes(me.seat)) &&
            (!r.snapshot || inspect(r).result)
          ) {
            if (!online && continuity) readyReturn.set(id, continuity);
            else if (!continuity || readyReturn.get(id) !== continuity) {
              // 明确撤权、注销或不同会话重新进入，只撤销本人的确认。
              me.ready = false;
              if (r.change?.approved.includes(me.seat)) delete r.change;
              r.readyEpoch++;
            }
          }
          await save(r, "presence");
        },
        true,
      );
    }
    return api;
  };
}

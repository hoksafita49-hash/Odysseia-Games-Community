import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { RoomCommand, RoomReply, RoomView } from "@odysseia/core/room";
import type { RoomChange, RoomJournal } from "@odysseia/database/rooms";
import {
  type Action,
  type GameContext,
  type GameEngine,
  type GameView,
  type Seat,
  type Step,
  seats,
  type Theory,
} from "@odysseia/game-sdk";
export interface Player {
  id: string;
  displayName: string;
}
type Member = Player & { seat: Seat; ready: boolean; until: number | null };
type Command = RoomCommand<Action>;
type Intent = {
  owner: string;
  input: Extract<Command, { type: "act" | "leave" | "again" }>;
  digest: string;
  seat?: Seat;
  error?: Extract<Reply, { ok: false }>["code"];
  current: () => boolean;
};
function fingerprint(input: Command) {
  return hash(
    JSON.stringify(input, [...new Set([...Object.keys(input), "type", "cardIds"])].sort()),
  );
}
type View = RoomView<GameView, Theory>;
type Reply = RoomReply<GameView, Theory>;
interface Room {
  id: string;
  version: number;
  host: Seat;
  members: Member[];
  // 已退出者不再接收投影，但在终局事务提交之前仍保有唯一占席。
  held: { id: string; seat: Seat }[];
  clockGen: number;
  stop: { pauseId: string; pausedAt: number; logicalAt: number } | null;
  readyEpoch: number;
  locator: string;
  turnMs: 20000 | 40000;
  at: number;
  gameId: string | null;
  stateVersion: number;
  eventSeq: number;
  ruleVersion: "Y-0.3";
  data: unknown;
  result: Theory | null;
}
type Trace = {
  clock?: { pauseId: string; pausedAt: number; logicalAt: number; resumeAt?: number };
  kind: string;
  draws: number[];
  events: unknown[];
};
const trace = (kind: string): Trace => ({ kind, draws: [], events: [] });
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const locator = () => randomBytes(32).toString("base64url");
const deny = (code: Extract<Reply, { ok: false }>["code"]): Reply => ({ ok: false, code });
const phase = (room: Room) => (room.result ? "finished" : room.gameId ? "playing" : "waiting");
const uuid = (s: unknown) =>
  typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
function action(x: unknown): x is Action {
  if (!object(x)) return false;
  if (x.type === "challenge") return Object.keys(x).length === 1;
  const ids = x.cardIds;
  return (
    x.type === "play" &&
    Object.keys(x).length === 2 &&
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= 3 &&
    ids.every((i) => typeof i === "string" && i.length > 0 && i.length <= 128) &&
    new Set(ids).size === ids.length
  );
}
function valid(x: unknown): x is Command {
  if (!object(x)) return false;
  const size = Object.keys(x).length;
  if (x.type === "sync") return size === 1;
  if (!uuid(x.actionId)) return false;
  if (x.type === "create") return size === 3 && (x.turnMs === 20000 || x.turnMs === 40000);
  if (!uuid(x.roomId) || !(x.gameId === null || uuid(x.gameId))) return false;
  if (x.type === "leave") return size === 4;
  if (x.type === "again" || x.type === "ready") {
    if (
      typeof x.readyEpoch !== "number" ||
      !Number.isSafeInteger(x.readyEpoch) ||
      x.readyEpoch <= 0
    )
      return false;
    return x.type === "again" ? size === 5 : size === 6 && typeof x.ready === "boolean";
  }
  return (
    size === 6 &&
    x.type === "act" &&
    x.gameId !== null &&
    Number.isSafeInteger(x.expectedVersion) &&
    action(x.action)
  );
}
function invalidateReady(r: Room) {
  r.readyEpoch++;
  for (const member of r.members) member.ready = false;
}
function context(now: number, log: Trace, leaving?: Seat[]): GameContext {
  return {
    now,
    ...(leaving?.length ? { leaving } : {}),
    random(max) {
      const value = randomInt(max);
      log.draws.push(value);
      return value;
    },
  };
}
/** 单游戏进程，每房独立串行。先持久化，再替换内存并按收件人生成投影。 */
export class PrivateRooms<S> {
  private readonly rooms = new Map<string, Room>();
  private readonly owners = new Map<string, string>();
  private stopping = false;
  // 首次落位尚未发布时，连接变化跟随目标房队列，不能凭缺少索引报告空闲。
  private readonly placing = new Map<string, string>();
  // 末席确认保存期间只登记首手截止，投影仍以已发布的房间为准。
  private readonly openingDeadlines = new Map<string, number>();
  private readonly invites = new Map<string, string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly offsets = new Map<string, number>();
  private readonly paused = new Map<string, number>();
  private readonly blocked = new Set<string>();
  onChange: (ids: string[]) => void = () => {};
  constructor(
    private readonly engine: GameEngine<S>,
    private readonly db: RoomJournal,
    private readonly clock: () => number = Date.now,
    private readonly canStart: (ids: string[]) => Promise<boolean> = async () => true,
  ) {}
  private serial<T>(id: string, fn: () => Promise<T>) {
    const prior = this.tails.get(id) ?? Promise.resolve();
    const task = prior.then(fn);
    const done = task.then(
      () => {},
      () => {},
    );
    this.tails.set(id, done);
    void done.then(() => {
      if (this.tails.get(id) === done) this.tails.delete(id);
    });
    return task;
  }
  private now(id: string, sampled?: number) {
    return (this.paused.get(id) ?? sampled ?? this.clock()) - (this.offsets.get(id) ?? 0);
  }
  private current(owner: string) {
    return this.rooms.get(this.owners.get(owner) ?? "");
  }
  private state(r: Room) {
    return this.engine.restore(structuredClone(r.data));
  }
  private timer(r: Room) {
    return phase(r) === "playing" ? this.engine.timer(this.state(r)) : null;
  }
  private index(r: Room) {
    const prev = this.rooms.get(r.id);
    if (prev) {
      this.invites.delete(hash(prev.locator));
      for (const p of [...prev.members, ...prev.held]) this.owners.delete(p.id);
    }
    if (!r.members.length) {
      this.rooms.delete(r.id);
      this.offsets.delete(r.id);
      this.paused.delete(r.id);
      return;
    }
    this.rooms.set(r.id, r);
    if (!r.gameId) this.invites.set(hash(r.locator), r.id);
    for (const p of [...r.members, ...r.held]) this.owners.set(p.id, r.id);
  }
  private async commit(r: Room, log: Trace, receipts: RoomChange["receipts"] = []) {
    const ids = new Set([...(this.rooms.get(r.id)?.members ?? []), ...r.members].map((p) => p.id));
    r.version++;
    const record = { id: r.id, revision: r.version, snapshot: r };
    const event = {
      ...log,
      clockGen: r.clockGen,
      ...(r.result && !this.rooms.get(r.id)?.result && log.kind !== "restart"
        ? { result: r.result }
        : {}),
      at: r.at,
      gameId: r.gameId,
      stateVersion: r.stateVersion,
      eventSeq: r.eventSeq,
    };
    try {
      await this.db.save({
        record,
        event,
        members: [...r.members, ...r.held].map(({ id, seat }) => ({ id, seat })),
        receipts,
      });
    } catch (error) {
      const first = receipts[0];
      if (r.version !== 1 || !first) {
        this.blocked.add(r.id);
        throw error;
      }
      // 仅在首次保存的同一串行区间查证，普通旧回执永远不会复活已退出或回收的房间。
      let saved: string | null;
      try {
        saved = await this.db.receipt(first.owner, first.actionId, record);
        if (saved !== null && saved !== first.digest) throw Error("建房回执不匹配");
      } catch {
        this.blocked.add(first.owner);
        throw error;
      }
      if (saved === null) throw error;
    }
    this.index(r);
    this.onChange([...ids]);
  }
  async start() {
    for (const row of await this.db.load()) {
      const r = row.snapshot as Room;
      if (
        r.ruleVersion !== "Y-0.3" ||
        row.id !== r.id ||
        row.revision !== r.version ||
        !r.members.length
      )
        throw Error("无效的房间快照");
      if (r.gameId) this.state(r);
      // 上一次业务写入无法证明平台何时停机。边界不明时保留占席，禁止超时和续局。
      if (
        !Array.isArray(r.held) ||
        !Number.isSafeInteger(r.readyEpoch) ||
        !Number.isSafeInteger(r.clockGen)
      ) {
        throw Error("房间快照缺少占席或时钟版本");
      }
      const stop = r.stop;
      if (
        !stop ||
        !uuid(stop.pauseId) ||
        !Number.isSafeInteger(stop.pausedAt) ||
        stop.logicalAt !== r.at ||
        this.dueTime(r) <= r.at
      ) {
        this.blocked.add(r.id);
        this.index(r);
        continue;
      }
      invalidateReady(r);
      for (const m of r.members) m.until ??= r.at + 60000;
      await this.reopen(r, "restart");
    }
  }
  // undefined 只在进程内表示暂不可发布。null 是对外确认无房，不能替代未知结果。
  publishableView(owner: string): View | null | undefined {
    const id = this.owners.get(owner);
    if (this.blocked.has(owner) || (id ? this.blocked.has(id) : this.placing.has(owner)))
      return undefined;
    return this.view(owner);
  }
  view(owner: string): View | null {
    const r = this.current(owner),
      me = r?.members.find((m) => m.id === owner);
    if (!r || !me || this.blocked.has(r.id)) return null;
    const now = this.clock(),
      offset = now - this.now(r.id, now),
      timer = this.timer(r);
    let game: GameView | null = null;
    if (r.gameId) {
      const state = this.state(r);
      const pub = this.engine.project(state, null);
      const active = pub.players.some((p) => p.seat === me.seat && p.active);
      game =
        active && !r.result ? this.engine.project(state, me.seat) : { ...pub, hand: [], legal: [] };
    }
    return structuredClone({
      roomId: r.id,
      version: r.version,
      readyEpoch: r.readyEpoch,
      phase: phase(r),
      host: r.host,
      self: me.seat,
      members: r.members.map(({ seat, displayName, ready, until }) => ({
        seat,
        displayName,
        ready,
        online: until === null,
        reconnectUntil: until === null ? null : until + offset,
      })),
      locator: r.host === me.seat && !r.gameId ? r.locator : null,
      turnMs: r.turnMs,
      serverTime: now,
      deadline: timer ? timer.deadline + offset : null,
      gameId: r.gameId,
      stateVersion: r.stateVersion,
      eventSeq: r.eventSeq,
      game,
      result: r.result,
    });
  }
  private advance(r: Room, step: Step<S>, log: Trace) {
    r.stateVersion++;
    r.eventSeq += step.events.length;
    log.events.push(...step.events);
    r.data = this.engine.snapshot(step.state);
    r.result = this.engine.finish(step.state);
    const timer = this.engine.timer(step.state);
    if (!r.result && (!timer || !Number.isSafeInteger(timer.deadline) || timer.deadline <= r.at))
      throw Error("缺少有效截止");
    if (r.result) {
      r.held = [];
      invalidateReady(r);
    }
    return timer?.deadline;
  }
  private remove(r: Room, leaving: Seat[], log: Trace, settled = false) {
    if (!settled && phase(r) === "playing") {
      const step = this.engine.leave(this.state(r), leaving, context(r.at, log));
      if (!step) throw Error("引擎未完成离席");
      this.advance(r, step, log);
    }
    if (phase(r) === "playing") {
      for (const { id, seat } of r.members) if (leaving.includes(seat)) r.held.push({ id, seat });
    }
    invalidateReady(r);
    r.members = r.members.filter((p) => !leaving.includes(p.seat));
    if (!r.members.length) {
      if (r.held.length) throw Error("全员离席缺少终局");
      return;
    }
    if (leaving.includes(r.host)) {
      r.host = r.members[0]?.seat ?? 0;
      r.locator = locator();
    }
  }
  private dueTime(r: Room) {
    return Math.min(
      this.timer(r)?.deadline ?? Infinity,
      ...r.members.map((m) => m.until ?? Infinity),
    );
  }
  private async due(id: string, until: number) {
    for (;;) {
      if (this.blocked.has(id)) throw Error("房间已隔离");
      const current = this.rooms.get(id);
      if (!current) return;
      const at = this.dueTime(current);
      if (at > until) return;
      const r = structuredClone(current),
        timer = this.timer(r),
        log = trace("deadline");
      r.at = at;
      const leaving = r.members.filter((p) => p.until === at).map((m) => m.seat);
      if (timer?.deadline === at) {
        const step = this.engine.timeout(this.state(r), timer, context(at, log, leaving));
        if (!step) throw Error("引擎未完成超时");
        this.advance(r, step, log);
      }
      if (leaving.length) this.remove(r, leaving, log, timer?.deadline === at);
      await this.commit(r, log);
    }
  }
  async pulse() {
    const tasks: Promise<void>[] = [];
    for (const r of this.rooms.values()) {
      const at = this.now(r.id);
      if (!this.blocked.has(r.id) && !this.paused.has(r.id) && this.dueTime(r) <= at)
        tasks.push(this.batch(r.id, at).task);
    }
    await Promise.all(tasks);
  }
  private async reopen(r: Room, kind: "restart" | "resume") {
    if (!r.stop) throw Error("缺少暂停记录");
    const resumeAt = this.clock();
    const clock = { ...r.stop, resumeAt };
    r.stop = null;
    r.clockGen++;
    this.offsets.set(r.id, resumeAt - r.at);
    this.paused.delete(r.id);
    await this.commit(r, { ...trace(kind), clock });
  }
  async pause() {
    this.stopping = true;
    const now = this.clock();
    // 新建可能尚在读回执或保存，先关闭入口，再将停点排到每个在途写入之后。
    const ids = new Set([...this.rooms.keys(), ...this.placing.values()]);
    const drain = [
      ...this.tails.values(),
      ...[...ids].map((id) => {
        if (this.paused.has(id) || this.blocked.has(id)) return this.tails.get(id);
        const at = now - (this.offsets.get(id) ?? 0);
        this.paused.set(id, now);
        return this.serial(id, async () => {
          // 出队后由 due 先复查隔离；前一笔入座失败时不能按旧快照补停点。
          await this.due(id, at);
          const r = structuredClone(this.rooms.get(id));
          if (!r) {
            this.paused.delete(id);
            return;
          }
          r.at = at;
          r.stop = { pauseId: randomUUID(), pausedAt: now, logicalAt: at };
          await this.commit(r, { ...trace("pause"), clock: r.stop });
        });
      }),
    ];
    try {
      await Promise.all(drain);
    } catch (error) {
      // 其他房的前序写入结束后，停点仍可能需要新连接。关库前排空原任务，再报告首错。
      await Promise.allSettled(drain);
      throw error;
    }
  }
  async resume() {
    await Promise.all(
      [...this.paused.keys()].map((id) =>
        this.serial(id, async () => {
          const r = structuredClone(this.rooms.get(id));
          if (r?.stop && !this.blocked.has(id)) await this.reopen(r, "resume");
        }),
      ),
    );
    this.stopping = false;
  }
  // 任何入口观察到到期时均先加入同一受理批次，不能在读取路径单独抢先发布终局。
  private boundary(id: string, at: number) {
    const room = this.rooms.get(id);
    if (room && Math.min(this.dueTime(room), this.openingDeadlines.get(id) ?? Infinity) <= at)
      return this.batch(id, at).task;
    return undefined;
  }
  // 前一笔断线可能在入队后才发布保座截止。在局的同刻动作仍由原批次裁决。
  private needsSeatExpiry(id: string, at: number) {
    const room = this.rooms.get(id);
    return room !== undefined && phase(room) !== "playing" && this.dueTime(room) <= at;
  }
  async presence(owner: string, online: boolean) {
    const id = this.owners.get(owner) ?? this.placing.get(owner);
    if (!id) return;
    if (this.paused.has(id) || this.blocked.has(id)) return;
    const at = this.now(id);
    const barrier = this.boundary(id, at);
    await this.serial(id, async () => {
      await barrier;
      if (this.blocked.has(id)) return;
      if (this.needsSeatExpiry(id, at)) await this.due(id, at);
      const r = structuredClone(this.rooms.get(id)),
        m = r?.members.find((p) => p.id === owner);
      if (!r || !m || online === (m.until === null)) return;
      m.until = online ? null : at + 60000;
      if (!online) m.ready = false;
      r.at = at;
      await this.commit(r, trace(online ? "connect" : "disconnect"));
    });
  }
  join(player: Player, raw: string) {
    return this.joinDigest(player, hash(raw));
  }
  async joinDigest(player: Player, digest: string, current: () => boolean = () => true) {
    const id = this.invites.get(digest);
    if (!id) return false;
    return this.serial(player.id, () =>
      this.serial(id, async () => {
        const at = this.now(id);
        if (this.paused.has(id) || this.blocked.has(id) || this.rooms.get(id)?.gameId) return false;
        await this.due(id, at);
        const r = structuredClone(this.rooms.get(id));
        if (
          !r ||
          r.gameId ||
          this.blocked.has(player.id) ||
          this.owners.has(player.id) ||
          hash(r.locator) !== digest
        )
          return false;
        const seat = seats.find((s) => !r.members.some((m) => m.seat === s));
        if (seat === undefined || current() !== true) return false;
        r.at = at;
        invalidateReady(r);
        r.members.push({ ...player, seat, ready: false, until: at + 60000 });
        this.placing.set(player.id, id);
        try {
          await this.commit(r, trace("join"));
        } catch (error) {
          // 邀请入座没有建房回执。保存结果不明时，原房及尚未入索引的账户都要隔离。
          if (this.blocked.has(id)) this.blocked.add(player.id);
          throw error;
        } finally {
          this.placing.delete(player.id);
        }
        return true;
      }),
    );
  }
  // 以服务端受理毫秒封口。先裁决截止或首个合法动作，再将同刻离席交给引擎一次。
  private readonly windows = new Map<string, { entries: Intent[]; task: Promise<void> }>();
  private batch(id: string, at: number) {
    const key = `${id}:${at}`;
    let window = this.windows.get(key);
    if (!window) {
      const entries: Intent[] = [];
      const task = this.serial(id, async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
        this.windows.delete(key);
        if (this.blocked.has(id)) throw Error("房间隔离");
        await this.due(id, at - 1);
        if (entries.length) await this.settle(id, at, entries);
        await this.due(id, at);
      });
      window = { entries, task };
      this.windows.set(key, window);
    }
    return window;
  }
  private async enqueue(id: string, at: number, entry: Intent): Promise<Reply> {
    const window = this.batch(id, at);
    window.entries.push(entry);
    await window.task;
    if (!entry.current()) return deny("UNAUTHORIZED");
    return entry.error ? deny(entry.error) : { ok: true, room: this.view(entry.owner) };
  }
  private async settle(id: string, at: number, entries: Intent[]) {
    const r = structuredClone(this.rooms.get(id));
    const candidates: Intent[] = [],
      repeats = new Map<string, Intent>();
    for (const e of entries) {
      const { owner, input } = e;
      const key = owner + input.actionId;
      const first = repeats.get(key);
      if (first) {
        if (e.digest !== first.digest) e.error = "STALE";
        continue;
      }
      repeats.set(key, e);
      const prior = await this.db.receipt(owner, input.actionId);
      if (prior) {
        if (prior !== e.digest) e.error = "STALE";
        continue;
      }
      const m = r?.members.find((p) => p.id === owner);
      if (
        !r ||
        !m ||
        m.until !== null ||
        input.roomId !== r.id ||
        input.gameId !== r.gameId ||
        !e.current()
      ) {
        e.error = "STALE";
        continue;
      }
      e.seat = m.seat;
      candidates.push(e);
    }
    if (r?.gameId && !r.result) {
      const timer = this.timer(r);
      r.at = at;
      const leaves = new Set(r.members.filter((m) => m.until === at).map((m) => m.seat));
      for (const e of candidates) {
        if (!e.current()) {
          e.error = "UNAUTHORIZED";
          continue;
        }
        if (e.input.type === "leave" && e.seat !== undefined) leaves.add(e.seat);
      }
      const leaving = [...leaves];
      const log = trace("turn"),
        state = this.state(r);
      const ctx = context(at, log, leaving);
      let step: Step<S> | null = null;
      if (timer?.deadline === at) {
        step = this.engine.timeout(state, timer, ctx);
        if (!step) throw Error("未能处理截止");
      }
      for (const e of candidates) {
        const c = e.input;
        if (e.error || c.type !== "act" || e.seat === undefined) continue;
        if (step || c.expectedVersion !== r.stateVersion) {
          e.error = "STALE";
          continue;
        }
        if (!this.engine.project(state, e.seat).legal.includes(c.action.type)) {
          e.error = "BAD_COMMAND";
          continue;
        }
        step = this.engine.reduce(
          state,
          {
            gameId: r.gameId,
            seat: e.seat,
            actionId: c.actionId,
            expectedVersion: r.stateVersion,
            action: c.action,
          },
          ctx,
        );
        if (!step) e.error = "BAD_COMMAND";
      }
      if (step) this.advance(r, step, log);
      if (leaving.length) this.remove(r, leaving, log, !!step);
      if (step || leaving.length)
        await this.commit(
          r,
          log,
          candidates
            .filter((e) => !e.error)
            .map(({ owner, input, digest }) => ({ owner, actionId: input.actionId, digest })),
        );
    } else for (const e of candidates) e.error = "STALE";
    for (const e of entries) {
      const first = repeats.get(e.owner + e.input.actionId);
      if (first?.error && !e.error) e.error = first.error;
    }
  }

  async command(
    player: Player,
    input: unknown,
    current: () => boolean = () => true,
  ): Promise<Reply> {
    if (this.stopping) return deny("UNAVAILABLE");
    if (!valid(input)) return deny("BAD_COMMAND");
    const owner = player.id;
    const ok = (): Reply => {
      if (!current()) return deny("UNAUTHORIZED");
      const room = this.publishableView(owner);
      return room === undefined ? deny("UNAVAILABLE") : { ok: true, room };
    };
    const id = this.owners.get(owner) ?? owner;
    if (this.blocked.has(id) || this.paused.has(id)) return deny("UNAVAILABLE");
    const at = this.now(id);
    if (
      (input.type === "act" || input.type === "leave") &&
      this.rooms.get(id)?.gameId &&
      !this.rooms.get(id)?.result
    )
      return this.enqueue(id, at, { owner, input, digest: fingerprint(input), current });
    const barrier = this.boundary(id, at);
    return this.serial(id, async () => {
      await barrier;
      if (!current()) return deny("UNAUTHORIZED");
      if (this.blocked.has(id) || this.paused.has(id)) return deny("UNAVAILABLE");
      if (this.needsSeatExpiry(id, at)) {
        await this.due(id, at);
        if (!current()) return deny("UNAUTHORIZED");
        if (this.stopping || this.paused.has(id)) return deny("UNAVAILABLE");
      }
      if (input.type === "sync") return ok();
      const { actionId } = input;
      const digest = fingerprint(input);
      const prior = await this.db.receipt(owner, actionId);
      if (!current()) return deny("UNAUTHORIZED");
      if (prior) return prior === digest ? ok() : deny("STALE");
      const receipt = { owner, actionId, digest },
        log = trace(input.type);
      if (input.type === "create") {
        if (this.stopping) return deny("UNAVAILABLE");
        // 已经排进旧房队列的命令只能重读原回执，不能在离席后绕过账户队列发起首写。
        if (id !== owner || this.current(owner)) return deny("ROOM_UNAVAILABLE");
        const r: Room = {
          id: randomUUID(),
          version: 0,
          held: [],
          clockGen: 0,
          stop: null,
          readyEpoch: 1,
          host: 0,
          at,
          locator: locator(),
          members: [{ ...player, ready: false, until: null, seat: 0 }],
          turnMs: input.turnMs,
          gameId: null,
          stateVersion: 0,
          eventSeq: 0,
          ruleVersion: "Y-0.3",
          data: null,
          result: null,
        };
        if (!current()) return deny("UNAUTHORIZED");
        // 建房受账户队列保护。先让连接变化排到新房队列，持久化后才发布席位。
        this.placing.set(owner, r.id);
        try {
          await this.serial(r.id, () => this.commit(r, log, [receipt]));
        } finally {
          this.placing.delete(owner);
        }
        return ok();
      }
      const r = structuredClone(this.current(owner)),
        me = r?.members.find((m) => m.id === owner);
      if (!r || r.id !== id || input.roomId !== id || !me || me.until !== null)
        return deny("ROOM_UNAVAILABLE");
      if (input.gameId !== r.gameId) return deny("STALE");
      r.at = at;
      if (input.type === "leave") {
        this.remove(r, [me.seat], log);
      } else if (input.type === "act") return deny("STALE");
      else {
        if (input.readyEpoch !== r.readyEpoch) return deny("STALE");
        if (input.type === "again") {
          if (!r.result) return deny("STALE");
          if (r.members.length < 4) {
            r.gameId = null;
            r.data = null;
            r.result = null;
            r.locator = locator();
          }
          me.ready = true;
        } else if (input.type === "ready" && !r.gameId) me.ready = input.ready;
        else return deny("STALE");
        if (r.members.length === 4 && r.members.every((m) => m.ready && m.until === null)) {
          const eligible = await this.canStart(r.members.map((m) => m.id));
          if (!eligible || !current()) return deny("UNAUTHORIZED");
          r.at = this.now(id);
          r.gameId = randomUUID();
          r.stateVersion = 0;
          r.eventSeq = 0;
          invalidateReady(r);
          const deadline = this.advance(
            r,
            this.engine.init(
              { gameId: r.gameId, turnMs: r.turnMs, ruleVersion: r.ruleVersion },
              context(r.at, log),
            ),
            log,
          );
          if (deadline !== undefined) this.openingDeadlines.set(id, deadline);
        }
      }
      try {
        await this.commit(r, log, [receipt]);
      } finally {
        this.openingDeadlines.delete(id);
      }
      return ok();
    });
  }
}

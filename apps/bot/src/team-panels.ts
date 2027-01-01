import { notice } from "./appearance.js";
import { isId } from "./config.js";
import { type Rest, record } from "./discord-rest.js";
import type { Authorization, BotPorts, Entry, Message } from "./live-types.js";
import { currentRoles, memberProof } from "./proof.js";

export type Team = Readonly<{
  id: string;
  hostId: string;
  memberIds: readonly string[];
  pending: readonly { id: string; expiresAt: number; inviteId?: string }[];
  mode?: "friends" | "public" | "mixed";
  publicSlots?: number;
  locked?: boolean;
  watchable?: true;
  recruiting?: boolean;
  recruitUntil?: number;
  seats?: readonly {
    id: string;
    status: "reserved" | "online" | "ready" | "offline";
  }[];
  revision: number;
  playing?: true;
  finished?: true;
}>;

export function isTeamId(id: unknown): id is string {
  return typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
}

export function validTeam(
  value: unknown,
  actor: string,
  members: unknown,
  capacity: unknown,
  game?: unknown,
): value is Team {
  if (
    !record(value) ||
    !isTeamId(value.id) ||
    !isId(value.hostId) ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    (value.playing !== undefined && value.playing !== true) ||
    (value.finished !== undefined && (value.finished !== true || value.playing !== true))
  )
    return false;
  const { memberIds, pending } = value;
  return (
    Array.isArray(memberIds) &&
    memberIds.length === members &&
    typeof capacity === "number" &&
    Number.isInteger(capacity) &&
    (game === "fh8" ? capacity === 8 : game === "fh5" ? capacity === 5 : capacity <= 5) &&
    memberIds.length <= capacity &&
    memberIds.every(isId) &&
    memberIds.includes(actor) &&
    memberIds.includes(value.hostId) &&
    new Set(memberIds).size === members &&
    (value.seats === undefined ||
      (Array.isArray(value.seats) &&
        value.seats.length === memberIds.length &&
        value.seats.every(
          (seat: unknown) =>
            record(seat) &&
            isId(seat.id) &&
            memberIds.includes(seat.id) &&
            typeof seat.status === "string" &&
            ["reserved", "online", "ready", "offline"].includes(seat.status),
        ) &&
        new Set(value.seats.map((seat) => seat.id)).size === members)) &&
    (value.mode === undefined ||
      value.mode === "friends" ||
      value.mode === "public" ||
      value.mode === "mixed") &&
    (value.publicSlots === undefined ||
      (typeof value.publicSlots === "number" &&
        Number.isInteger(value.publicSlots) &&
        value.publicSlots >= 0 &&
        value.publicSlots <= capacity - memberIds.length)) &&
    (value.locked === undefined || typeof value.locked === "boolean") &&
    (value.watchable === undefined || value.watchable === true) &&
    (value.recruiting === undefined || typeof value.recruiting === "boolean") &&
    (value.recruitUntil === undefined || Number.isSafeInteger(value.recruitUntil)) &&
    Array.isArray(pending) &&
    pending.every(
      (p: unknown) =>
        record(p) &&
        isId(p.id) &&
        !memberIds.includes(p.id) &&
        (p.inviteId === undefined ||
          (typeof p.inviteId === "string" && /^[A-Za-z0-9_-]{22}$/.test(p.inviteId))) &&
        Number.isSafeInteger(p.expiresAt) &&
        Number(p.expiresAt) > 0,
    ) &&
    new Set(pending.map((p) => p.id)).size === pending.length &&
    ((game !== "fh5" && game !== "fh8") ||
      memberIds.length +
        pending.filter((p) => p.expiresAt > Date.now() / 1000).length +
        (value.publicSlots ?? 0) <=
        capacity)
  );
}

type View = {
  entry: Entry;
  teamId: string;
  host: boolean;
  channelType: number;
  interactionId: string;
  edit: (body: Message) => Promise<unknown>;
  expires: number;
  revision: number;
  expiry: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  dirty?: boolean;
  updating?: boolean;
};

// 只保留本人最近一张私密面板的短期编辑能力。到期、离队和停机即释放。
// 队伍和名额始终向同一房间服务读取。没有周期轮询，也不存储 Web 入口或成员名单。
export function teamPanels<Result>(
  ports: BotPorts<Result>,
  rest: Rest,
  stop: AbortSignal,
  sanitize: (message: Message, origin: string, link?: string) => Message,
  track?: (task: Promise<unknown>) => void,
) {
  const views = new Map<string, View>();
  function forget(actor: string, teamId?: string) {
    if (teamId !== undefined && views.get(actor)?.teamId !== teamId) return;
    clearTimeout(views.get(actor)?.timer);
    clearTimeout(views.get(actor)?.expiry);
    views.delete(actor);
  }
  stop.addEventListener(
    "abort",
    () => {
      for (const actor of views.keys()) forget(actor);
    },
    { once: true },
  );
  function current(view: View) {
    return !stop.aborted && views.get(view.entry.actorId) === view && Date.now() < view.expires;
  }
  function schedule(view: View, team: Team, readAt = 0) {
    clearTimeout(view.timer);
    if (!view.host || team.playing) return;
    let next = view.expires;
    // 服务端把毫秒向下取整为秒。等这一秒结束再读，同秒到期的预留和招募合并刷新。
    function consider(second: number) {
      const after = (second + 1) * 1000;
      if (after > readAt && after < next) next = after;
    }
    for (const p of team.pending) consider(p.expiresAt);
    if (team.recruiting && team.recruitUntil !== undefined) consider(team.recruitUntil);
    if (next >= view.expires) return;
    // 首次绑定或编辑回执到达时可能已过期。只补读发起本次查询时还没到的期限，避免旧回复反复触发。
    view.timer = setTimeout(() => queue(view), Math.max(1, next - Date.now()));
    view.timer.unref?.();
  }
  function bind(
    entry: Entry,
    channelType: number,
    interactionId: string,
    team: Team,
    path: string,
  ) {
    if (stop.aborted) return;
    forget(entry.actorId);
    const expiry = setTimeout(() => forget(entry.actorId), 14 * 60_000);
    expiry.unref?.();
    const view: View = {
      entry,
      channelType,
      interactionId,
      teamId: team.id,
      host: team.hostId === entry.actorId,
      revision: team.revision,
      edit: rest.bind(null, "PATCH", path),
      expires: Date.now() + 14 * 60_000,
      expiry,
    };
    views.set(entry.actorId, view);
    schedule(view, team);
  }

  async function refresh(view: View, source?: Authorization) {
    const { entry, channelType, interactionId, teamId } = view;
    const { guildId, actorId } = entry;
    const revision = ports.entryRevision?.();
    const signal = AbortSignal.any([stop, AbortSignal.timeout(10000)]);
    const live = () =>
      current(view) &&
      !signal.aborted &&
      revision !== null &&
      ports.entryRevision?.() === revision &&
      ports.allowsGuild(guildId);
    if (!live()) return;
    const own =
      source?.actorId === actorId &&
      source.channelId === entry.channelId &&
      source.parentId === entry.parentId;
    // 同一操作者的本次选人已带访问证明。推送到别人的私密面板前，另查收件人此刻的区域访问和角色。
    const proof = own ? source.proof : await memberProof(rest, entry, channelType, actorId, signal);
    const roleIds = own ? source.roleIds : proof && (await currentRoles(rest, proof));
    const auth =
      proof && Array.isArray(roleIds) && roleIds.every(isId)
        ? {
            ...entry,
            channelType,
            proof,
            roleIds,
            op: "team" as const,
            existingRecruitment: true as const,
          }
        : undefined;
    const permitted = async () =>
      !!auth && live() && (await ports.authorize(auth)) === true && live();
    const allowed = await permitted();
    const readAt = Date.now();
    const result = allowed
      ? await ports.game.request(
          {
            ...entry,
            interactionId,
            teamId,
            op: "team",
            ...(revision === undefined ? {} : { revision }),
          },
          signal,
        )
      : null;
    if (!live() || view.dirty) return;
    if (
      !record(result) ||
      result.status !== "ok" ||
      !validTeam(result.team, actorId, result.members, result.capacity, result.game) ||
      result.team.id !== teamId ||
      !(await permitted())
    ) {
      if (!current(view)) return;
      forget(actorId);
      await view.edit(
        sanitize(
          {
            ...notice("expired", "队伍状态已变化，请从「我的房间」查看。"),
            components: [],
          },
          ports.origin,
        ),
      );
      return;
    }
    if (!live() || view.dirty || result.team.revision < view.revision) return;
    const body = sanitize(
      ports.render({ op: "team", teamId }, result, actorId),
      ports.origin,
      ports.privateLink(result),
    );
    await view.edit(body);
    if (!current(view)) return;
    view.revision = result.team.revision;
    view.host = result.team.hostId === actorId;
    schedule(view, result.team, readAt);
  }
  function queue(view: View, source?: Authorization) {
    if (!current(view)) return;
    if (view.updating) {
      view.dirty = true;
      return;
    }
    view.updating = true;
    const job = refresh(view, source)
      .catch(() => {
        // 受限或旧回复无法编辑时不补发。原按钮和「我的房间」能再次读取本人队伍。
        if (views.get(view.entry.actorId) === view) forget(view.entry.actorId);
      })
      .finally(() => {
        view.updating = false;
        if (view.dirty) {
          view.dirty = false;
          queue(view);
        }
      });
    track?.(job);
  }
  function notify(teamId: string, source: Authorization, change: "pending" | "members") {
    for (const view of views.values()) {
      // 只有房主看到待回应列表。其他成员只在名册变化时收到更新。
      if (
        view.teamId === teamId &&
        (change === "pending" ? view.host : view.entry.actorId !== source.actorId)
      )
        queue(view, source);
    }
  }
  return { bind, notify, forget };
}

import { type AreaRules, areaAllowed, authorizedIds, validAreas } from "./access.js";
import { type Area, describeArea } from "./area-directory.js";
import type { FriendResult } from "./cards.js";
import { isId } from "./config.js";
import { deliverBatch } from "./delivery.js";
import { type Rest, record } from "./discord-rest.js";
import type { PublishInvite } from "./invitation-cleanup.js";
import type { Authorization, BotPorts, Entry, GameCode } from "./live-types.js";
import { games, invitees, matchesGame } from "./lobby.js";
import { currentRoles, memberProof as proveView } from "./proof.js";
import type { recruitment } from "./recruitment.js";
import { isTeamId } from "./team-panels.js";

type Region = Omit<Entry, "actorId">;
export type ExistingArea = Pick<Region, "channelId" | "parentId">;
type Sources = Readonly<{
  read: () => Promise<AreaRules>;
  // 仅接本服已登记的真实帖子、子区位置，不能从网页传入任意待查频道。
  known?: () => readonly Region[];
  panels?: () => Promise<string[]>;
  recruit?: ReturnType<typeof recruitment>["update"];
  // 传入同一个 liveInteractions 实例的 invites.publish，复用其私信归属和清理记录。
  publish: PublishInvite;
}>;

export type WebInvitation = Readonly<
  Entry & {
    delivery: "dm";
    targetId: string;
    interactionId: string;
    revision: string;
    teamId: string;
    inviteId: string;
  }
>;

export type WebDelivery = Entry & {
  interactionId: string;
  revision: string;
  teamId: string;
  game: GameCode;
};
export type WebBatch = WebDelivery & {
  via: "channel" | "dm";
  invitations: { targetId: string; inviteId: string; expiresAt: number }[];
};
type WebRecruit = WebDelivery & { type: "recruit" | "withdraw"; recruitVersion: number };

// 由常驻 Bot 装配一次。actorId 来自服务端已认证会话，不能暴露为浏览器直调接口。
export function createWebBridge(ports: BotPorts<FriendResult>, rest: Rest, sources: Sources) {
  const { guildId, applicationId } = ports;
  function open(signal: AbortSignal, revision: string) {
    return (
      !signal.aborted &&
      ports.allowsGuild(guildId) &&
      !!revision &&
      ports.entryRevision?.() === revision
    );
  }
  async function scope(
    actorId: string,
    signal: AbortSignal,
    existing: readonly ExistingArea[] = [],
  ) {
    const revision = ports.entryRevision?.() ?? "";
    if (!revision || !open(signal, revision) || !isId(actorId) || actorId === applicationId) return;
    const rules = await sources.read();
    if (!validAreas(rules, guildId) || !open(signal, revision)) return;
    const candidates = new Map<string, string | undefined>();
    const ids = authorizedIds(rules);
    for (const id of ids) if (!rules.excludedIds.includes(id)) candidates.set(id, undefined);
    // 仅补充本应用原面板的实际位置。下方必须再按 Discord 返回的真实父级判断授权。
    if (ids.length && sources.panels) {
      for (const id of await sources.panels())
        if (isId(id) && !rules.excludedIds.includes(id)) candidates.set(id, undefined);
    }
    for (const item of sources.known?.() ?? []) {
      if (
        item.guildId === guildId &&
        isId(item.channelId) &&
        isId(item.parentId) &&
        (areaAllowed(rules, [item.channelId, item.parentId]) ||
          rules.allowedIds.includes(item.parentId)) &&
        !candidates.has(item.channelId)
      )
        candidates.set(item.channelId, item.parentId);
    }
    // 已关闭区域只接受房间服务提供的在招位置，不能由浏览器指定，也不据此开放新游戏。
    const prior = new Map(existing.map((item) => [item.channelId, item.parentId]));
    for (const [id, parentId] of prior) candidates.set(id, parentId);
    // 缓存只在本次调用内共享，跨服、跨请求均不延续。
    const channels = new Map<string, Promise<unknown>>();
    const roles = new Map<string, ReturnType<typeof currentRoles>>();
    function channel(id: string) {
      signal.throwIfAborted();
      const cached = channels.get(id);
      if (cached) return cached;
      const task = rest("GET", `/channels/${id}`);
      channels.set(id, task);
      return task;
    }
    async function lookup(id: string) {
      if (!isId(id) || id === guildId || !candidates.has(id) || !open(signal, revision)) return;
      const raw = await channel(id);
      if (
        !record(raw) ||
        raw.id !== id ||
        raw.guild_id !== guildId ||
        (raw.type !== 0 && raw.type !== 11 && raw.type !== 12)
      )
        return;
      const parentId = raw.type === 0 ? undefined : raw.parent_id;
      if (parentId !== undefined && (!isId(parentId) || id === parentId || parentId === guildId))
        return;
      const expected = candidates.get(id);
      const continuing = prior.has(id);
      if ((continuing || expected !== undefined) && parentId !== expected) return;
      const parent = parentId ? await channel(parentId) : undefined;
      const area = describeArea(guildId, id, raw, parent);
      const resolved =
        area.kind === "thread" &&
        parentId &&
        rules.allowedIds.includes(parentId) &&
        ports.classifyText
          ? await ports.classifyText(parent, parentId)
          : rules;
      if (!continuing && !areaAllowed(resolved, area.parentId ? [id, area.parentId] : [id])) return;
      const channelType = raw.type;
      async function grant(person: string, op: "join" | "invite" | "recruit" | "withdraw") {
        if (!open(signal, revision)) return;
        const entry = {
          guildId,
          actorId: person,
          channelId: id,
          ...(area.parentId ? { parentId: area.parentId } : {}),
        };
        const proof = await proveView(rest, entry, channelType, person, signal);
        if (!proof || !open(signal, revision)) return;
        const request = roles.get(person) ?? currentRoles(rest, proof);
        roles.set(person, request);
        const roleIds = await request;
        if (!Array.isArray(roleIds) || !roleIds.every(isId)) return;
        const existingRecruitment = continuing && (op === "join" || op === "withdraw");
        const auth: Authorization = {
          ...entry,
          proof,
          channelType,
          roleIds,
          op,
          ...(existingRecruitment ? { existingRecruitment: true } : {}),
        };
        if (
          (await ports.authorize(auth)) !== true ||
          !open(signal, revision) ||
          (!existingRecruitment && ports.recruitAllowed?.(id, area.parentId) !== true)
        )
          return;
        return { entry, auth };
      }
      return { area, grant };
    }
    async function visible(id: string) {
      const place = await lookup(id);
      if (!place || !(await place.grant(actorId, "join"))) return;
      return place.area;
    }
    return { revision, ids: candidates.keys(), lookup, visible, prior };
  }
  async function getVisibleAreas(
    actorId: string,
    signal: AbortSignal,
    existing?: readonly ExistingArea[],
  ): Promise<Area[]> {
    const query = await scope(actorId, signal, existing);
    if (!query) return [];
    const result: Area[] = [];
    for (const id of query.ids) {
      if (!open(signal, query.revision)) return [];
      const area = await query.visible(id).catch(() => undefined);
      if (area) result.push(area);
    }
    return open(signal, query.revision)
      ? result.filter(
          (area) =>
            query.prior.has(area.id) || ports.recruitAllowed?.(area.id, area.parentId) === true,
        )
      : [];
  }
  async function memberProof(actorId: string, channelId: string, signal: AbortSignal) {
    const query = await scope(actorId, signal);
    return query?.visible(channelId);
  }
  async function pairProof(
    source: Region,
    actorId: string,
    targetId: string | undefined,
    signal: AbortSignal,
  ) {
    if (
      source.guildId !== guildId ||
      (targetId !== undefined &&
        (!isId(targetId) || targetId === actorId || targetId === applicationId))
    )
      return;
    const query = await scope(actorId, signal);
    const place = await query?.lookup(source.channelId);
    if (!place || place.area.parentId !== source.parentId) return;
    const actor = await place.grant(actorId, targetId ? "invite" : "join");
    if (!actor || (targetId && !(await place.grant(targetId, "join")))) return;
    return place.area;
  }
  async function recruit(input: WebRecruit, signal: AbortSignal) {
    const { type, actorId, channelId, teamId, revision, game, interactionId } = input;
    if (
      !sources.recruit ||
      !Number.isSafeInteger(input.recruitVersion) ||
      input.recruitVersion < 1 ||
      !isTeamId(teamId) ||
      input.guildId !== guildId ||
      !isId(interactionId) ||
      !ports.enabledGames.includes(game) ||
      !open(signal, revision) ||
      (type !== "recruit" && type !== "withdraw")
    )
      return false;
    const query = await scope(actorId, signal, type === "withdraw" ? [input] : []);
    const place = await query?.lookup(channelId);
    if (!place || place.area.parentId !== input.parentId) return false;
    const sender = await place.grant(actorId, type);
    if (!sender || !open(signal, revision)) return false;
    // 复用实际招募队列，在它最后一次读取本机房态时校验房主。撤回只同步原卡，不授予发布能力。
    return sources.recruit(
      teamId,
      sender.entry,
      type === "recruit" ? interactionId : undefined,
      async (state) => {
        if (!open(signal, revision) || !record(state) || state.siteClosed) return false;
        if (type === "withdraw") return state.status === "no_room";
        return (
          state.status === "ok" &&
          state.teamId === teamId &&
          state.game === game &&
          matchesGame(state, game) &&
          state.hostId === actorId &&
          state.recruitVersion === input.recruitVersion &&
          !state.started &&
          typeof state.publicSlots === "number" &&
          state.publicSlots > 0 &&
          (await ports.authorize(sender.auth)) === true &&
          open(signal, revision)
        );
      },
    );
  }
  async function batch(
    input: WebBatch | WebInvitation,
    signal: AbortSignal,
  ): Promise<"sent" | "denied" | "unconfirmed"> {
    const { actorId, interactionId, channelId, teamId, revision } = input;
    const delivery = "via" in input ? input.via : input.delivery;
    const offers = "invitations" in input ? input.invitations : [input];
    const targets = offers.map((i) => i.targetId);
    const cards = ports.cards;
    if (
      (delivery !== "dm" && !("via" in input && delivery === "channel")) ||
      input.guildId !== guildId ||
      ("game" in input && !ports.enabledGames.includes(input.game)) ||
      !invitees(targets, "game" in input ? games[input.game][2] - 1 : 1) ||
      targets.includes(actorId) ||
      targets.includes(applicationId) ||
      offers.some((t) => typeof t.inviteId !== "string" || !/^[\w-]{22}$/.test(t.inviteId)) ||
      new Set(offers.map((i) => i.inviteId)).size !== offers.length ||
      !isId(interactionId) ||
      !isTeamId(teamId) ||
      !cards ||
      !ports.recruitAllowed ||
      !open(signal, revision)
    )
      return "denied";
    const query = await scope(actorId, signal);
    if (!query || revision !== query.revision) return "denied";
    const place = await query.lookup(channelId);
    if (!place || place.area.parentId !== input.parentId) return "denied";
    const sender = await place.grant(actorId, "invite");
    if (!sender) return "denied";
    const confirmed: { targetId: string; inviteId: string; expiresAt: number }[] = [];
    const recipients: Authorization[] = [];
    let result: FriendResult | undefined;
    for (const offer of offers) {
      const { targetId, inviteId } = offer;
      const state = await ports.game.request(
        { ...sender.entry, op: "inviteState", teamId, inviteId, interactionId, revision },
        signal,
      );
      const { expiresAt, features } = state;
      if (
        !open(signal, revision) ||
        state.status !== "ok" ||
        state.siteClosed ||
        state.teamId !== teamId ||
        !state.game ||
        ("game" in input && input.game !== state.game) ||
        !ports.enabledGames.includes(state.game) ||
        !matchesGame(state, state.game) ||
        !Array.isArray(features) ||
        !features.includes("friends") ||
        (delivery === "dm" && !features.includes("dm")) ||
        !expiresAt ||
        ("expiresAt" in offer && offer.expiresAt !== expiresAt * 1000) ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt * 1000 <= Date.now()
      )
        return "denied";
      const recipient = await place.grant(targetId, "join");
      if (!recipient) return "denied";
      recipients.push(recipient.auth);
      confirmed.push({ targetId, inviteId, expiresAt });
      result = state;
    }
    if (!result?.game) return "denied";
    const permitted = async () => {
      if (!open(signal, revision) || (await ports.authorize(sender.auth)) !== true) return false;
      for (const auth of recipients) if ((await ports.authorize(auth)) !== true) return false;
      return (
        open(signal, revision) && ports.recruitAllowed?.(channelId, place.area.parentId) === true
      );
    };
    // sendInvite 仍由房间服务核实房主、目标和单次投递。只传回确认状态，不返回邀请内容。
    let sent = 0;
    await deliverBatch(
      {
        ...ports,
        cards: {
          ...cards,
          async request(entry, signal) {
            const decision = await cards.request(entry, signal);
            if (decision.kind === "send" && decision.teamId !== teamId)
              throw Error("邀请所属队伍已变化。");
            return decision;
          },
        },
      },
      rest,
      sender.entry,
      { op: "inviteMany", game: result.game, delivery, targetIds: targets },
      { ...result, invitations: confirmed },
      interactionId,
      signal,
      revision,
      permitted,
      async (source, dest, team, body) => {
        if (
          team !== teamId ||
          (dest === channelId) !== (delivery === "channel") ||
          !(await permitted())
        )
          throw Error();
        if (delivery === "channel") {
          // 公开提及前重新取真实位置和当前成员资格，不沿用初选时的角色或可见性。
          const fresh = await scope(actorId, signal);
          const current = await fresh?.lookup(channelId);
          if (
            !current ||
            current.area.parentId !== input.parentId ||
            !(await current.grant(actorId, "invite"))
          )
            throw Error();
          for (const target of targets) if (!(await current.grant(target, "join"))) throw Error();
          if (!open(signal, revision) || confirmed.some((i) => i.expiresAt * 1000 <= Date.now()))
            throw Error();
        }
        await sources.publish(source, dest, team, body);
        sent++;
      },
    );
    return sent === (delivery === "channel" ? 1 : targets.length) ? "sent" : "unconfirmed";
  }
  return {
    enabledGames: ports.enabledGames,
    getVisibleAreas: (actorId: string, signal: AbortSignal, existing?: readonly ExistingArea[]) =>
      getVisibleAreas(actorId, signal, existing).catch(() => []),
    memberProof: (actorId: string, channelId: string, signal: AbortSignal) =>
      memberProof(actorId, channelId, signal).catch(() => undefined),
    forwardInvite: (input: WebInvitation, signal: AbortSignal) =>
      input.delivery === "dm" && !("via" in input) && !("invitations" in input)
        ? batch(input, signal).catch(() => "unconfirmed" as const)
        : Promise.resolve("denied" as const),
    pairProof,
    invite: (input: WebBatch, signal: AbortSignal) =>
      batch(input, signal).then(
        (status) => status === "sent",
        () => false,
      ),
    recruit: (input: WebRecruit, signal: AbortSignal) => recruit(input, signal).catch(() => false),
  };
}

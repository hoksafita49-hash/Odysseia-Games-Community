import { readdir } from "node:fs/promises";
import { privateInvitation } from "./cards.js";
import { isId } from "./config.js";
import { directButton, type directInvite } from "./delivery.js";
import { MessageNotFound, type Rest, record } from "./discord-rest.js";
import type { BotPorts, Entry, Message } from "./live-types.js";
import { invitees } from "./lobby.js";
import { panelBinding } from "./panel-binding.js";
import { batchCard, cardAction, type Dispatch, invitationSender } from "./target-card.js";
import { isTeamId } from "./team-panels.js";

type Place = Pick<Entry, "channelId" | "parentId"> & {
  teamId: string;
  dest: string;
  nonce: string;
};
type Invitation = Place & {
  id: string;
  verifiedUntil?: number;
  card?: { sender: string; targets: Pick<Dispatch, "targetId" | "inviteRef">[] };
  timer?: ReturnType<typeof setTimeout>;
  updating?: boolean;
  dirty?: boolean;
};

export type PublishInvite = (
  source: Entry,
  dest: string,
  teamId: unknown,
  body: Message & { nonce: string },
) => Promise<void>;

// 重启后只认本应用在原位置的定向邀请，不编辑已接受后生成的个人房间面板。
function readCard(item: Invitation, raw: unknown, app: string, guildId: string) {
  if (
    !record(raw) ||
    !record(raw.author) ||
    raw.author.id !== app ||
    (raw.application_id !== undefined && raw.application_id !== app) ||
    raw.id !== item.id ||
    raw.channel_id !== item.dest ||
    raw.message_reference ||
    raw.webhook_id ||
    (raw.guild_id !== undefined && (item.channelId !== item.dest || raw.guild_id !== guildId)) ||
    (raw.flags !== undefined && (typeof raw.flags !== "number" || raw.flags & 64)) ||
    typeof raw.content !== "string" ||
    !Array.isArray(raw.components) ||
    raw.components.length !== 1 ||
    !Array.isArray(raw.embeds) ||
    raw.embeds.length !== 1
  )
    return;
  const row: unknown = raw.components[0],
    embed: unknown = raw.embeds[0];
  if (
    !record(row) ||
    row.type !== 1 ||
    !Array.isArray(row.components) ||
    row.components.length !== 2 ||
    !record(embed) ||
    embed.title !== "💌  好友邀你入座" ||
    typeof embed.description !== "string"
  )
    return;
  const sender = invitationSender(embed.description);
  const targets = raw.content.split(" ").map((v) => /^<@(\d+)>$/.exec(v)?.[1]);
  const accept: unknown = row.components[0];
  if (
    !isId(sender) ||
    !invitees(targets) ||
    targets.includes(sender) ||
    !record(accept) ||
    accept.type !== 2 ||
    typeof accept.custom_id !== "string"
  )
    return;
  const input = { component_type: 2 as const, custom_id: accept.custom_id };
  const recipients: Pick<Dispatch, "targetId" | "inviteRef">[] = [];
  for (const targetId of targets) {
    const direct = item.channelId !== item.dest;
    if (direct) {
      const decline: unknown = row.components[1];
      if (
        targets.length !== 1 ||
        !record(decline) ||
        decline.type !== 2 ||
        typeof decline.custom_id !== "string" ||
        decline.custom_id !== accept.custom_id.replace(/^og:dm:j:/, "og:dm:d:")
      )
        return;
    }
    const action = direct
      ? directButton(input.custom_id, targetId)
      : cardAction(input, raw, app, item.channelId, targetId);
    if (
      action?.op !== "join" ||
      !/^[\w-]{22}$/.test(action.inviteRef) ||
      ("channelId" in action && action.channelId !== item.channelId)
    )
      return;
    recipients.push({ targetId, inviteRef: action.inviteRef });
  }
  return { sender, targets: recipients };
}

// 消息绑定只保存位置和消息 ID。按已有房间内的留位核对，不另存名单、个人入口或凭据。
export function invitationCleanup<Result>(
  ports: BotPorts<Result>,
  rest: Rest,
  stop: AbortSignal,
  track?: (job: Promise<unknown>) => void,
) {
  const { applicationId: app, guildId, panelDirectory: directory } = ports;
  const active = new Set<Invitation>();
  function slot(item: Place) {
    return panelBinding(directory, app, guildId, rest, undefined, {
      teamId: item.teamId,
      ...(item.parentId ? { parentId: item.parentId } : {}),
      invitation: { source: item.channelId, nonce: item.nonce },
    });
  }
  function forget(item: Invitation) {
    clearTimeout(item.timer);
    active.delete(item);
  }
  function schedule(item: Invitation, ms: number) {
    if (stop.aborted || !active.has(item)) return;
    clearTimeout(item.timer);
    item.timer = setTimeout(() => update(item), Math.max(200, ms));
    item.timer.unref?.();
  }
  async function refresh(item: Invitation) {
    const { id, dest, channelId, parentId, teamId } = item;
    const binding = slot(item);
    const path = `/channels/${dest}/messages/${id}`;
    if (stop.aborted || !ports.allowsGuild(guildId)) return;
    try {
      if (!item.card) {
        const source = readCard(item, await rest("GET", path), app, guildId);
        if (!source) return forget(item);
        item.card = source;
      }
      const { targets, sender } = item.card;
      const revision = ports.entryRevision?.();
      if (revision === null) return schedule(item, 15_000);
      const live: Dispatch[] = [];
      if (ports.recruitAllowed?.(channelId, parentId)) {
        const signal = AbortSignal.any([stop, AbortSignal.timeout(8000)]);
        for (const recipient of targets) {
          const result = await ports.game.request(
            {
              op: "inviteState",
              guildId,
              channelId,
              teamId,
              actorId: app,
              interactionId: app,
              inviteId: recipient.inviteRef,
              ...(parentId ? { parentId } : {}),
              ...(revision === undefined ? {} : { revision }),
            },
            signal,
          );
          signal.throwIfAborted();
          if (!record(result)) throw Error();
          if (["expired", "no_room", "wrong_area", "forbidden"].includes(String(result.status)))
            continue;
          if (
            result.status !== "ok" ||
            result.teamId !== teamId ||
            typeof result.expiresAt !== "number" ||
            !Number.isSafeInteger(result.expiresAt) ||
            !ports.enabledGames.some((g) => g === result.game)
          )
            throw Error();
          const summary = privateInvitation(result);
          if (!summary) throw Error();
          live.push({ ...recipient, summary, expiresAt: result.expiresAt });
        }
      }
      if (stop.aborted || item.dirty || ports.entryRevision?.() !== revision)
        return schedule(item, 1000);
      if (live.length !== targets.length) {
        delete item.verifiedUntil;
        if ((await binding.read(dest)) !== id) return forget(item);
        if (!live.length) {
          await rest("DELETE", path);
          await binding.releaseTemporary(dest, id);
          return forget(item);
        }
        // 私信和单人频道邀请只会整张失效。多人卡移除已回应的目标，不重新通知其余成员。
        if (channelId !== dest || !ports.recruitAllowed?.(channelId, parentId))
          return schedule(item, 1000);
        const { content, embeds, components } = batchCard(live, sender, item.nonce);
        const body = { content, embeds, components, allowed_mentions: { parse: [] } };
        await binding.refresh(dest, id, body);
        item.card = { sender, targets: live };
      }
      // 受邀方在 Discord 回应时立即更新。低频本地核对兜底离桌、网页开局和过期，不向 Discord 轮询。
      const expires = Math.min(...live.map((i) => i.expiresAt)) * 1000;
      if (channelId !== dest) item.verifiedUntil = expires;
      schedule(item, Math.min(30_000, Math.max(1000, expires - Date.now() + 100)));
    } catch (error) {
      if (!(error instanceof MessageNotFound)) throw error;
      await binding.releaseTemporary(dest, id);
      forget(item);
    }
  }
  function update(item: Invitation) {
    if (stop.aborted || !active.has(item)) return;
    if (item.updating) {
      item.dirty = true;
      return;
    }
    clearTimeout(item.timer);
    item.updating = true;
    const job = refresh(item)
      .catch(() => schedule(item, 15_000))
      .finally(() => {
        item.updating = false;
        if (item.dirty) {
          item.dirty = false;
          update(item);
        }
      });
    track?.(job);
  }
  async function restore() {
    if (!ports.recruitAllowed || !ports.allowsGuild(guildId)) return;
    const prefix = `${app}-${guildId}-`;
    for (const file of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (stop.aborted) return;
      if (!file.isFile() || !file.name.startsWith(prefix) || !file.name.endsWith(".invite"))
        continue;
      const match = /^(\d+)-(\d+)-(\d+)-([0-9a-f-]{36})-([1-9]\d{0,19}(?:-[0-6])?)\.invite$/.exec(
        file.name.slice(prefix.length),
      );
      if (!match) continue;
      const [, dest, channelId, parent, teamId, nonce] = match;
      if (
        !isId(dest) ||
        !isId(channelId) ||
        !(parent === "0" || isId(parent)) ||
        !isTeamId(teamId) ||
        !nonce
      )
        continue;
      const place = {
        dest,
        channelId,
        teamId,
        nonce,
        ...(parent !== "0" ? { parentId: parent } : {}),
      };
      const id = await slot(place)
        .read(dest)
        .catch(() => undefined);
      if (!id) continue;
      const item = { ...place, id };
      active.add(item);
      update(item);
    }
  }
  const ready = restore();
  if (ports.recruitAllowed) track?.(ready);
  stop.addEventListener(
    "abort",
    () => {
      for (const item of active) forget(item);
    },
    { once: true },
  );
  const publish: PublishInvite = async (source, dest, teamId, body) => {
    if (stop.aborted || !ports.allowsGuild(guildId) || source.guildId !== guildId || !isId(dest))
      throw Error();
    if (!ports.recruitAllowed) {
      const sent = await rest("POST", `/channels/${dest}/messages`, body);
      if (
        !record(sent) ||
        !isId(sent.id) ||
        sent.channel_id !== dest ||
        !record(sent.author) ||
        sent.author.id !== app
      )
        throw Error();
      return;
    }
    await ready;
    if (
      !isTeamId(teamId) ||
      !ports.recruitAllowed(source.channelId, source.parentId) ||
      stop.aborted
    )
      throw Error();
    const place = {
      teamId,
      channelId: source.channelId,
      dest,
      nonce: body.nonce,
      ...(source.parentId ? { parentId: source.parentId } : {}),
    };
    const binding = slot(place);
    await binding.publish(dest, body.nonce, body);
    const id = await binding.read(dest);
    if (!id) throw Error();
    const item: Invitation = { ...place, id };
    const card = readCard(
      item,
      { ...body, id, author: { id: app }, channel_id: dest },
      app,
      guildId,
    );
    if (card) item.card = card;
    active.add(item);
    update(item);
  };
  return {
    publish,
    // 只读本服已绑定且仍有效的原邀请。换桌确认消息有新 ID，须同时匹配原队伍和引用。
    ownsDirect(direct: NonNullable<ReturnType<typeof directInvite>>, dest: string) {
      if (stop.aborted || direct.channelId === dest) return false;
      for (const item of active) {
        if (
          item.dest !== dest ||
          item.channelId !== direct.channelId ||
          !item.verifiedUntil ||
          item.verifiedUntil <= Date.now()
        )
          continue;
        const target = item.card?.targets[0];
        if (
          target?.targetId === direct.actorId &&
          target.inviteRef === direct.card.inviteRef &&
          (direct.intent ? direct.intent.teamId === item.teamId : direct.card.messageId === item.id)
        )
          return true;
      }
      return false;
    },
    notify: (teamId: string) => {
      for (const item of active) if (item.teamId === teamId) update(item);
    },
  };
}

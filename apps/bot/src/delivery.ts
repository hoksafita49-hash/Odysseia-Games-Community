import { isId } from "./config.js";
import { type Rest, record } from "./discord-rest.js";
import type { PublishInvite } from "./invitation-cleanup.js";
import type { BotPorts, Entry, GameCode, Intent, Message } from "./live-types.js";
import { decodeLobby, games, invitees, isFenghuo, matchesGame } from "./lobby.js";
import { currentRoles, memberProof } from "./proof.js";
import { batchCard, type Dispatch, invitationSender, targeted } from "./target-card.js";

// 多选经用户明确确认后才投递。公开点名只发一张卡；私信失败时绝不改发公开消息。
export async function deliverBatch<Result>(
  ports: BotPorts<Result>,
  rest: Rest,
  actor: Entry,
  action: Intent,
  result: Result,
  interactionId: string,
  signal: AbortSignal,
  revision: string | null | undefined,
  permitted: () => Promise<boolean>,
  publish: PublishInvite,
) {
  const { targetIds, delivery } = action;
  if (
    !ports.cards ||
    !action.game ||
    !invitees(targetIds, games[action.game][2] - 1) ||
    targetIds.includes(actor.actorId) ||
    !record(result) ||
    !matchesGame(result, action.game) ||
    result.status !== "ok" ||
    !Array.isArray(result.invitations) ||
    result.invitations.length !== targetIds.length ||
    !Array.isArray(result.features) ||
    !result.features.includes("friends") ||
    (delivery !== "channel" && delivery !== "dm") ||
    (delivery === "dm" && !result.features.includes("dm"))
  )
    throw Error("请重新确认邀请");
  const source: readonly unknown[] = result.invitations;
  const selected = targetIds.map((targetId) => {
    const invite = source.find((item) => record(item) && item.targetId === targetId);
    if (
      !record(invite) ||
      typeof invite.inviteId !== "string" ||
      !/^[A-Za-z0-9_-]{22}$/.test(invite.inviteId) ||
      typeof invite.expiresAt !== "number" ||
      !Number.isSafeInteger(invite.expiresAt) ||
      invite.expiresAt * 1000 <= Date.now()
    )
      throw Error("邀请已变化");
    return { targetId, inviteRef: invite.inviteId, expiresAt: invite.expiresAt };
  });
  if (new Set(selected.map((item) => item.inviteRef)).size !== selected.length)
    throw Error("请重新选择成员");
  const check = async () => {
    if (
      signal.aborted ||
      revision === null ||
      ports.entryRevision?.() !== revision ||
      !ports.allowsGuild(actor.guildId) ||
      selected.some((item) => item.expiresAt * 1000 <= Date.now()) ||
      !(await permitted())
    )
      throw Error("邀请已过期");
    signal.throwIfAborted();
  };
  await check();
  const transport = ports.cards;
  const invites = await Promise.all(
    selected.map(async (item) => {
      const decision = await transport.request(
        {
          ...actor,
          ...(revision === undefined ? {} : { revision }),
          op: "sendInvite",
          ...(isFenghuo(action.game) ? { game: action.game } : {}),
          inviteRef: item.inviteRef,
          interactionId,
          messageId: interactionId,
        },
        signal,
      );
      if (
        decision.kind !== "send" ||
        decision.targetId !== item.targetId ||
        decision.expiresAt !== item.expiresAt
      )
        throw Error("邀请不可用");
      return { ...item, summary: decision.summary };
    }),
  );
  await check();
  if (delivery === "channel") {
    await publish(
      actor,
      actor.channelId,
      result.teamId,
      batchCard(invites, actor.actorId, interactionId),
    );
    return `💌 已在当前区域发送邀请，等待 ${invites.length} 位好友回应。`;
  }
  const sent = await Promise.all(
    invites.map(async (invite, index) => {
      try {
        const dm = await rest("POST", "/users/@me/channels", { recipient_id: invite.targetId });
        if (
          !record(dm) ||
          !isId(dm.id) ||
          dm.type !== 1 ||
          !Array.isArray(dm.recipients) ||
          dm.recipients.length !== 1 ||
          !record(dm.recipients[0]) ||
          dm.recipients[0].id !== invite.targetId
        )
          return false;
        await check();
        await publish(
          actor,
          dm.id,
          result.teamId,
          privateCard(invite, actor, `${interactionId}-${index}`),
        );
        return true;
      } catch {
        return false;
      }
    }),
  );
  const failed = invites.filter((_, i) => !sent[i]);
  return failed.length
    ? `✉️ 未确认送达 ${failed.map((item) => `<@${item.targetId}>`).join(" ")}。未公开发送。好友也可在原区域点「加入房间」。`
    : `✉️ 已向 ${sent.length} 位好友发送私信。`;
}

function privateCard(invite: Dispatch, actor: Entry, nonce: string) {
  const card = targeted(
    invite.targetId,
    invite.inviteRef,
    invite.summary,
    nonce,
    invite.expiresAt,
    actor.actorId,
  );
  return {
    ...card,
    allowed_mentions: { parse: [] },
    components: card.components.map((row) => ({
      ...row,
      components: row.components.map((button) => ({
        ...button,
        custom_id: `og:dm:${button.style === 1 ? "j" : "d"}:${actor.channelId}:${invite.targetId}:${invite.inviteRef}`,
      })),
    })),
  };
}

// 原换桌按钮已占满 100 字符。把来源和本人放在同一行的保留按钮中，两个按钮必须指向同一邀请。
export function directSwitch(
  personal: Message,
  channel: string,
  actor: string,
  inviteRef: string,
  sender?: string,
): Message | undefined {
  const row = personal.components?.[0];
  if (!record(row) || row.type !== 1 || !Array.isArray(row.components)) return;
  const [confirm, keep] = row.components as unknown[];
  if (
    !record(confirm) ||
    confirm.type !== 2 ||
    typeof confirm.custom_id !== "string" ||
    !/^og:p:(switch|fh[58]):/.test(confirm.custom_id) ||
    !confirm.custom_id.endsWith(`:${inviteRef}`) ||
    !record(keep) ||
    keep.type !== 2 ||
    keep.custom_id !== "og:1:mine"
  )
    return;
  return {
    ...personal,
    content: `邀请来自 <#${channel}>${sender ? `，邀请人 <@${sender}>` : ""}。`,
    components: [
      {
        type: 1,
        components: [
          {
            ...confirm,
            custom_id: confirm.custom_id
              .replace("og:p:switch:", "og:dm:s:")
              .replace("og:p:", "og:dm:"),
          },
          { ...keep, custom_id: `og:dm:k:${channel}:${actor}:${inviteRef}` },
        ],
      },
    ],
  };
}

// 私信只处理由本应用直接投递给本人的邀请。没有来源或跨收件人的消息不提供任何操作。
export function directInvite(
  event: Record<string, unknown>,
  app: string,
  enabled: readonly GameCode[] = [],
) {
  const { data, message, user, channel } = event;
  if (
    event.type !== 3 ||
    event.guild_id !== undefined ||
    event.application_id !== app ||
    (event.context !== undefined && event.context !== 1) ||
    !record(channel) ||
    channel.type !== 1 ||
    channel.guild_id !== undefined ||
    channel.id !== event.channel_id ||
    !isId(channel.id) ||
    !record(user) ||
    user.bot ||
    !isId(user.id) ||
    !record(message) ||
    !isId(message.id) ||
    !record(message.author) ||
    message.author.id !== app ||
    (message.application_id !== undefined && message.application_id !== app) ||
    message.channel_id !== channel.id ||
    message.message_reference ||
    message.guild_id !== undefined ||
    !record(data) ||
    data.guild_id !== undefined ||
    data.component_type !== 2 ||
    typeof data.custom_id !== "string" ||
    data.values !== undefined ||
    !Array.isArray(message.components) ||
    !message.components.some(
      (row: unknown) =>
        record(row) &&
        row.type === 1 &&
        Array.isArray(row.components) &&
        row.components.some(
          (item: unknown) =>
            record(item) && item.type === 2 && !item.disabled && item.custom_id === data.custom_id,
        ),
    )
  )
    return;
  if (/^og:dm:([sk]|fh[58]):/.test(data.custom_id)) {
    const meta = message.interaction_metadata ?? message.interaction;
    const row: unknown = message.components[0];
    if (
      typeof message.flags !== "number" ||
      !(message.flags & 64) ||
      (message.webhook_id !== undefined && message.webhook_id !== app) ||
      !record(meta) ||
      !record(meta.user) ||
      meta.user.id !== user.id ||
      message.components.length !== 1 ||
      !record(row) ||
      row.type !== 1 ||
      !Array.isArray(row.components) ||
      row.components.length !== 2
    )
      return;
    const [confirm, keep] = row.components as unknown[];
    if (
      !record(confirm) ||
      confirm.type !== 2 ||
      typeof confirm.custom_id !== "string" ||
      !/^og:dm:(s|fh[58]):/.test(confirm.custom_id) ||
      !record(keep) ||
      keep.type !== 2 ||
      typeof keep.custom_id !== "string"
    )
      return;
    const source = directButton(keep.custom_id, user.id);
    const intent = decodeLobby(
      {
        component_type: 2,
        custom_id: confirm.custom_id.replace("og:dm:s:", "og:p:switch:").replace("og:dm:", "og:p:"),
      },
      enabled,
    );
    if (
      source?.op !== "keep" ||
      intent?.op !== "join" ||
      !intent.switchFrom ||
      !intent.teamId ||
      intent.inviteId !== source.inviteRef
    )
      return;
    return {
      actorId: user.id,
      channelId: source.channelId,
      card: { op: "join" as const, inviteRef: source.inviteRef, messageId: message.id },
      intent,
      keep: data.custom_id === keep.custom_id,
    };
  }
  if (message.webhook_id || message.content !== `<@${user.id}>`) return;
  const button = directButton(data.custom_id, user.id);
  if (!button || button.op === "keep") return;
  const { channelId, op, inviteRef } = button;
  const embed: unknown = Array.isArray(message.embeds) ? message.embeds[0] : undefined;
  const sender =
    record(embed) && typeof embed.description === "string"
      ? invitationSender(embed.description)
      : undefined;
  return {
    actorId: user.id,
    channelId,
    card: { op, inviteRef, messageId: message.id },
    sender: isId(sender) ? sender : undefined,
  };
}

export function directButton(customId: string, target: string) {
  const match = /^og:dm:([jdk]):([1-9]\d{0,19}):([1-9]\d{0,19}):([A-Za-z0-9_-]{22})$/.exec(
    customId,
  );
  if (!match || match[3] !== target || !isId(match[2]) || !match[4]) return;
  return {
    channelId: match[2],
    op:
      match[1] === "j"
        ? ("join" as const)
        : match[1] === "d"
          ? ("decline" as const)
          : ("keep" as const),
    inviteRef: match[4],
  };
}

export async function directArea(
  rest: Rest,
  guildId: string,
  channelId: string,
  actorId: string,
  signal: AbortSignal,
) {
  const source = await rest("GET", `/channels/${channelId}`);
  if (
    !record(source) ||
    source.guild_id !== guildId ||
    source.id !== channelId ||
    (source.type !== 0 && source.type !== 11 && source.type !== 12) ||
    signal.aborted
  )
    return;
  const parentId = source.type === 0 ? undefined : source.parent_id;
  if (source.type !== 0 && (!isId(parentId) || parentId === channelId || parentId === guildId))
    return;
  const entry = { guildId, channelId, actorId, ...(isId(parentId) ? { parentId } : {}) };
  const proof = await memberProof(rest, entry, source.type, actorId, signal);
  if (!proof || signal.aborted) return;
  const roles = await currentRoles(rest, proof);
  if (!Array.isArray(roles) || !roles.every(isId) || signal.aborted) return;
  return { entry, proof, channelType: source.type, roles };
}

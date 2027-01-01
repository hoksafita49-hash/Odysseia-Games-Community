import { palette } from "./appearance.js";
import { isId } from "./config.js";
import { record } from "./discord-rest.js";
import type { CardRequest, ComponentData, Message } from "./live-types.js";
import { invitees } from "./lobby.js";

type Card = Pick<CardRequest, "op" | "inviteRef" | "messageId"> & { selected?: string };
const prefix = "og:target:1:";
const refPattern = /^[A-Za-z0-9_-]{1,52}$/;
const button = (op: Card["op"], ref: string, label: string, style: number) => ({
  type: 2,
  style,
  label,
  emoji: { name: op === "join" ? "✅" : op === "decline" ? "✋" : "📣" },
  custom_id: `${prefix}${op}:${ref}`,
});

export function offer(body: Message, ref: string, selected: string): Message {
  const rows = body.components ?? [];
  if (!refPattern.test(ref) || rows.length >= 5) return body;
  return {
    ...body,
    components: [
      ...rows,
      {
        type: 1,
        components: [button("sendInvite", `${ref}:${selected}`, "在此公开邀请并提及对方", 2)],
      },
    ],
  };
}

// 单个按钮最多容纳四条完整引用。五至七人共用同一张卡，按提及顺序从原消息的两个按钮读回。
const perButton = 4;
function batchRefs(id: string, message: Record<string, unknown>) {
  if (id[4] !== "7") {
    const refs = id.slice(5).split(".");
    return refs.length <= perButton ? refs : undefined;
  }
  const rows = message.components;
  if (!Array.isArray(rows) || rows.length !== 1 || !record(rows[0]) || rows[0].type !== 1) return;
  const buttons = rows[0].components;
  if (!Array.isArray(buttons) || buttons.length !== 2) return;
  const [join, decline] = buttons;
  if (
    !record(join) ||
    !record(decline) ||
    join.type !== 2 ||
    decline.type !== 2 ||
    join.disabled ||
    decline.disabled
  )
    return;
  const a = join.custom_id,
    b = decline.custom_id;
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    a.length > 100 ||
    b.length > 100 ||
    !a.startsWith("og:j7:") ||
    !b.startsWith("og:d7:") ||
    (id !== a && id !== b)
  )
    return;
  const first = a.slice(6).split(".");
  return first.length === perButton ? [...first, ...b.slice(6).split(".")] : undefined;
}

// 发送只能从房主的本人回执确认，接受和拒绝只能由本应用在本区域明确提及的目标操作。
// 最终身份、发起区域、过期、预留、冷却与幂等仍由服务端按邀请记录判定。
export function cardAction(
  input: ComponentData,
  message: Record<string, unknown>,
  app: string,
  channel: string,
  actor: string,
): Card | null | undefined {
  // 一张频道邀请只含被明确选中的目标。按钮里该目标对应的引用仍须服务端按本人验证。
  if (/^og:[jd]7?:/.test(input.custom_id)) {
    if (
      input.component_type !== 2 ||
      input.custom_id.length > 100 ||
      !isId(message.id) ||
      !record(message.author) ||
      message.author.id !== app ||
      message.channel_id !== channel ||
      message.webhook_id ||
      message.message_reference ||
      typeof message.content !== "string" ||
      (message.flags !== undefined && (typeof message.flags !== "number" || message.flags & 64))
    )
      return null;
    const mentions = message.content.split(" ").map((v) => /^<@([1-9]\d{0,19})>$/.exec(v)?.[1]);
    const refs = batchRefs(input.custom_id, message);
    if (
      !invitees(mentions) ||
      !refs ||
      mentions.length !== refs.length ||
      new Set(refs).size !== refs.length ||
      !refs.every((ref) => /^[A-Za-z0-9_-]{22}$/.test(ref))
    )
      return null;
    const inviteRef = refs[mentions.indexOf(actor)];
    if (!inviteRef) return null;
    return {
      op: input.custom_id.startsWith("og:j") ? "join" : "decline",
      inviteRef,
      messageId: message.id,
    };
  }
  if (!input.custom_id.startsWith(prefix)) return;
  const [op, inviteRef, selected, ...extra] = input.custom_id.slice(prefix.length).split(":");
  if (
    input.component_type !== 2 ||
    !inviteRef ||
    extra.length ||
    !refPattern.test(inviteRef) ||
    !isId(message.id) ||
    !record(message.author) ||
    message.author.id !== app ||
    message.channel_id !== channel ||
    (message.flags !== undefined && typeof message.flags !== "number")
  )
    return null;
  if (op === "sendInvite") {
    const metadata = message.interaction_metadata ?? message.interaction;
    if (
      !isId(selected) ||
      selected === actor ||
      !message.flags ||
      !(message.flags & 64) ||
      !record(metadata) ||
      !record(metadata.user) ||
      metadata.user.id !== actor
    )
      return null;
    return { op, inviteRef, messageId: message.id, selected };
  } else {
    if (
      selected !== undefined ||
      (op !== "join" && op !== "decline") ||
      (message.flags && message.flags & 64) ||
      message.content !== `<@${actor}>`
    )
      return null;
  }
  return { op, inviteRef, messageId: message.id };
}

export type Dispatch = { targetId: string; inviteRef: string; summary: string; expiresAt: number };

// 转让房主后，原邀请仍可用。清理旧邀请时也认原版称谓。
export function invitationSender(description: string) {
  return /^(?:邀请时)?房主 {2}<@(\d+)>/.exec(description)?.[1];
}

export function targeted(
  target: string,
  ref: string,
  summary: string,
  interactionId: string,
  expiresAt?: number,
  sender?: string,
) {
  if (
    !isId(target) ||
    (sender !== undefined && !isId(sender)) ||
    typeof summary !== "string" ||
    !summary.trim() ||
    summary.length > 3950 ||
    /https?:|discord:|locator=|@|<|>/i.test(summary)
  )
    throw Error();
  return {
    content: `<@${target}>`,
    embeds: [
      {
        color: palette.rose,
        title: "💌  好友邀你入座",
        description: [
          sender && `邀请时房主  <@${sender}>`,
          summary,
          expiresAt && Number.isSafeInteger(expiresAt) && `⏳  <t:${expiresAt}:R> 到期`,
        ]
          .filter(Boolean)
          .join("\n"),
        footer: { text: "仅限受邀本人  ·  拒绝后不占座" },
      },
    ],
    components: [
      {
        type: 1,
        components: [button("join", ref, "接受邀请", 1), button("decline", ref, "拒绝邀请", 2)],
      },
    ],
    allowed_mentions: { parse: [], users: [target] },
    nonce: interactionId,
    enforce_nonce: true,
  };
}

// 四人及以下保留原格式，剩余受邀者变化时直接原位重建按钮。
export function batchCard(invites: readonly Dispatch[], sender: string, interactionId: string) {
  const first = invites[0];
  const targets = invites.map((item) => item.targetId);
  const refs = invites.map((item) => item.inviteRef);
  if (
    !first ||
    !invitees(targets) ||
    targets.includes(sender) ||
    new Set(refs).size !== refs.length ||
    !refs.every((ref) => /^[A-Za-z0-9_-]{22}$/.test(ref))
  )
    throw Error("邀请已更新");
  const card = targeted(
    first.targetId,
    first.inviteRef,
    first.summary,
    interactionId,
    Math.min(...invites.map((item) => item.expiresAt)),
    sender,
  );
  if (invites.length === 1) return card;
  return {
    ...card,
    content: targets.map((id) => `<@${id}>`).join(" "),
    components: card.components.map((row) => ({
      ...row,
      components: row.components.map((btn) => {
        const join = btn.custom_id.startsWith(`${prefix}join:`);
        const split = refs.length > perButton;
        const part = !split ? refs : join ? refs.slice(0, perButton) : refs.slice(perButton);
        return { ...btn, custom_id: `og:${join ? "j" : "d"}${split ? "7" : ""}:${part.join(".")}` };
      }),
    })),
    allowed_mentions: { parse: [], users: targets },
  };
}

import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isId } from "./config.js";
import { Declined, MessageNotFound, type Rest, record } from "./discord-rest.js";
import type { Message } from "./live-types.js";

const filename = "panel-banner.png";
const png = [137, 80, 78, 71, 13, 10, 26, 10];

// 只在渲染结果通过链接检查之后组装。刷新也显式列出唯一保留的新附件。
function panelBody(payload: Message, banner: Uint8Array | undefined, nonce?: string) {
  const body = nonce === undefined ? payload : { ...payload, nonce, enforce_nonce: true };
  if (!banner) return body;
  if (banner.byteLength >= 5_000_000 || !png.every((byte, index) => banner[index] === byte))
    throw Error("面板横幅须为小于 5 MB 的 PNG。");
  const embeds = payload.embeds ?? [];
  const first = embeds[0];
  const color = record(first) && typeof first.color === "number" ? first.color : undefined;
  const form = new FormData();
  form.set(
    "payload_json",
    JSON.stringify({
      ...body,
      embeds: [{ image: { url: `attachment://${filename}` }, color }, ...embeds],
      attachments: [{ id: 0, filename }],
      allowed_mentions: { parse: [] },
    }),
  );
  form.set("files[0]", new Blob([new Uint8Array(banner)], { type: "image/png" }), filename);
  return form;
}

// 目录由运行方持久保留。只存本应用在本服这个位置的常驻消息 ID，不存玩家、链接或凭据。
export function panelBinding(
  directory: string,
  app: string,
  guild: string,
  rest: Rest,
  banner?: Uint8Array,
  temporary?: { teamId: string; parentId?: string; invitation?: { source: string; nonce: string } },
) {
  if (
    temporary &&
    (!/^[0-9a-f-]{36}$/.test(temporary.teamId) ||
      (temporary.parentId !== undefined && !isId(temporary.parentId)) ||
      (temporary.invitation &&
        (!isId(temporary.invitation.source) ||
          !/^[1-9]\d{0,19}(?:-[0-6])?$/.test(temporary.invitation.nonce))))
  )
    throw Error("临时消息位置无效");
  const suffix = temporary
    ? temporary.invitation
      ? `-${temporary.invitation.source}-${temporary.parentId ?? "0"}-${temporary.teamId}-${temporary.invitation.nonce}.invite`
      : `-${temporary.parentId ?? "0"}-${temporary.teamId}.recruit`
    : ".panel";
  const file = (channel: string) => join(directory, `${app}-${guild}-${channel}${suffix}`);
  const unknown = () => Error("需核对原面板消息，暂停自动发布。");
  async function read(channel: string) {
    let id: string;
    try {
      id = await readFile(file(channel), "utf8");
    } catch (error) {
      if (record(error) && error.code === "ENOENT") return;
      throw unknown();
    }
    const messageId = id.slice(0, -1);
    if (!id.endsWith("\n") || !isId(messageId)) throw unknown();
    return messageId;
  }
  function verify(message: unknown, channel: string) {
    if (
      !record(message) ||
      !record(message.author) ||
      message.author.id !== app ||
      message.channel_id !== channel ||
      !isId(message.id)
    )
      throw unknown();
    return message.id;
  }
  // 部署刷新只能改原消息。绑定消失、被替换或 Discord 无法确认时不得转成首发。
  async function refresh(channel: string, id: string, payload: Message) {
    if (!isId(channel) || !isId(id) || (await read(channel)) !== id) throw unknown();
    const edited = await rest(
      "PATCH",
      `/channels/${channel}/messages/${id}`,
      panelBody(payload, banner),
    );
    if (verify(edited, channel) !== id) throw unknown();
    return "已刷新原游戏面板。";
  }
  async function publish(
    channel: string,
    nonce: string,
    payload: Message,
    canReplace?: () => Promise<boolean>,
  ) {
    const path = `/channels/${channel}/messages`;
    const id = await read(channel);
    if (id) {
      if (temporary?.invitation) throw unknown();
      try {
        return await refresh(channel, id, payload);
      } catch (error) {
        // 仅管理员主动发布且 Discord 明确报告原消息已删除时补发。部署刷新与临时卡不走这里。
        if (temporary || !canReplace || !(error instanceof MessageNotFound)) throw error;
      }
    }
    const body = panelBody(payload, banner, nonce);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // 先独占占位。只在明确拒绝时释放。进程中断、回执丢失或落盘失败均禁止重发。
    const binding = file(channel);
    const pending = id ? `${binding}.replacing` : binding;
    const reservation = await open(pending, "wx", 0o600);
    let release = true;
    try {
      // 等待 Discord 回执期间可能已经有人补发或撤销本区域授权。
      if (id && ((await read(channel)) !== id || !(await canReplace?.()))) throw unknown();
      release = false;
      const created = await rest("POST", path, body);
      await reservation.writeFile(`${verify(created, channel)}\n`);
      await reservation.sync();
    } catch (error) {
      if (error instanceof Declined) release = true;
      throw error;
    } finally {
      await reservation.close();
      if (release) await unlink(pending);
    }
    if (!id) return "已发布游戏面板。";
    // 新消息及其 ID 都已确认，原子替换旧绑定。回执不明时保留占位，防止重启后重复发布。
    await rename(pending, binding);
    return "原面板已删除，已在这里重新发布。";
  }
  // 仅删除本应用在该频道登记的常驻面板。并发补发与删除共用独占位。
  async function remove(channel: string): Promise<string> {
    if (temporary || !isId(channel)) throw unknown();
    const id = await read(channel);
    if (!id) return "本区没有已绑定的桌游面板。";
    const pending = `${file(channel)}.replacing`;
    const lock = await open(pending, "wx", 0o600);
    try {
      const path = `/channels/${channel}/messages/${id}`;
      if ((await read(channel)) !== id) throw unknown();
      try {
        const message = await rest("GET", path);
        if (
          verify(message, channel) !== id ||
          !record(message) ||
          message.webhook_id ||
          (message.guild_id !== undefined && message.guild_id !== guild) ||
          !Array.isArray(message.components) ||
          !message.components.some(
            (row) =>
              record(row) &&
              row.type === 1 &&
              Array.isArray(row.components) &&
              row.components.some(
                (item) => record(item) && item.type === 3 && item.custom_id === "og:1:game",
              ),
          )
        )
          throw unknown();
        if ((await read(channel)) !== id) throw unknown();
        await rest("DELETE", path);
      } catch (error) {
        if (!(error instanceof MessageNotFound)) throw error;
      }
      if ((await read(channel)) !== id) throw unknown();
      await unlink(file(channel));
      return "已移除本区桌游面板。";
    } finally {
      await lock.close();
      await unlink(pending);
    }
  }
  // 临时消息已确认不存在后才释放对应位置。
  async function releaseTemporary(channel: string, id: string) {
    if (!temporary || !isId(channel) || !isId(id) || (await read(channel)) !== id) throw unknown();
    await unlink(file(channel));
  }
  return { read, publish, refresh, remove, releaseTemporary };
}

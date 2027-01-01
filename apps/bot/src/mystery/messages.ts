import { isId } from "../config.js";
import { MessageNotFound, type Rest, record } from "../discord-rest.js";
import { controls } from "./game-controls.js";
import { gamePanel } from "./game-panels.js";
import type { Room, State } from "./store.js";
export function view(room: Room, streak = 0, losing = 0, channel = room.id) {
  return {
    ...gamePanel(room, streak, losing, channel),
    components: controls(room),
    allowed_mentions: {
      parse: [],
      ...(room.opening && !room.announced ? { users: room.players } : {}),
    },
    nonce: `${room.id}-${room.revision.toString(36)}`,
    enforce_nonce: true,
  };
}

export function messages(state: State, rest: Rest, flush: () => void) {
  async function clean(channel: string) {
    const pending = state.garbage[channel];
    if (!pending) return;
    for (const id of [...pending]) {
      if (!isId(channel) || !isId(id)) throw Error("消息绑定无效");
      try {
        await rest("DELETE", `/channels/${channel}/messages/${id}`);
      } catch (error) {
        if (!(error instanceof MessageNotFound)) break;
      }
      pending.shift();
    }
    if (!pending.length) delete state.garbage[channel];
  }
  async function publish(channel: string, room: Room) {
    const path = `/channels/${channel}/messages`;
    const body = view(
      room,
      room.match?.winner ? state.book.players[room.match.winner]?.[room.game]?.streak : 0,
      room.match?.loser ? state.book.players[room.match.loser]?.[room.game]?.losing : 0,
      channel,
    );
    if (room.opening && !room.announced) room.announced = true;
    // 先落盘本次操作、开局提醒与文案，再请求 Discord，重试时沿用同一文案。
    flush();
    // 只记录本应用在本局得到的消息回执。结算直接编辑最后一张卡片。
    let last = room.messages.at(-1);
    let sent: unknown;
    const edit =
      last && (room.result || !room.match || room.match.done || room.match.display?.replace);
    if (last && edit) {
      try {
        sent = await rest("PATCH", `${path}/${last}`, {
          content: body.content,
          components: body.components,
          embeds: body.embeds,
          allowed_mentions: body.allowed_mentions,
        });
      } catch (e) {
        if (!(e instanceof MessageNotFound)) throw e;
        last = undefined;
      }
    }
    if (!edit || !last) sent = await rest("POST", path, body);
    if (
      !record(sent) ||
      !isId(sent.id) ||
      sent.channel_id !== channel ||
      !record(sent.author) ||
      sent.author.id !== state.app ||
      (edit && last && sent.id !== last)
    )
      throw Error("未确认消息归属");
    if (edit && !last) room.messages.pop();
    if (!edit && last && !room.opening && last !== sent.id) {
      try {
        // 旧局势退为普通播报。跨版本遇到只有面板的旧消息时，编辑可能被拒绝；
        // 只把已绑定的本局旧消息转入清理队列，不让旧按钮继续留在频道。
        await rest("PATCH", `${path}/${last}`, {
          embeds: [],
          components: [],
          allowed_mentions: { parse: [] },
        });
      } catch (error) {
        room.messages.pop();
        if (!(error instanceof MessageNotFound)) {
          state.garbage[channel] ??= [];
          state.garbage[channel].push(last);
        }
      }
    }
    if (!room.messages.includes(sent.id)) room.messages.push(sent.id);
    const cleared = room.messages.splice(
      0,
      Math.max(0, room.messages.length - (room.opening || room.result || room.match?.done ? 1 : 3)),
    );
    if (cleared.length) {
      state.garbage[channel] ??= [];
      state.garbage[channel].push(...cleared);
    }
    delete room.failures;
    delete room.retry;
    delete room.opening;
    delete room.dirty;
    if (room.result) delete state.rooms[channel];
    flush();
    await clean(channel);
  }
  async function discard(channel: string, room: Room) {
    if (room.messages.length) {
      state.garbage[channel] ??= [];
      state.garbage[channel].push(...room.messages);
    }
    delete state.rooms[channel];
    flush();
    await clean(channel);
  }
  return { publish, clean, discard };
}

import { isId } from "../config.js";
import { MessageNotFound, type Rest, record } from "../discord-rest.js";
import { names } from "./commands.js";
import { flavor } from "./flavor.js";
import type { Room, State } from "./store.js";
export function view(room: Room, streak = 0) {
  const m = room.match;
  const over = !!room.result;
  const pressure = room.game === "pressure";
  const buttons = over
    ? []
    : !m
      ? [
          { id: "join", label: room.target ? "接受邀请" : "参加" },
          ...(room.target ? [{ id: "decline", label: "拒绝" }] : []),
          ...(pressure ? [{ id: "leave", label: "退出招募" }] : []),
          { id: "cancel", label: "取消招募" },
        ]
      : m.done
        ? [
            ...(!room.renaming ? [{ id: "silence", label: "选择禁言" }] : []),
            { id: "rename", label: room.renaming ? "重新输入昵称" : "指定昵称" },
          ]
        : [...m.buttons];
  if (!over && !m?.done) buttons.push({ id: "gameinfo", label: "游戏规则" });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5)
    rows.push({
      type: 1,
      components: buttons.slice(i, i + 5).map((b) => ({
        type: 2,
        style: 1,
        custom_id: ["ms", room.id, room.revision, b.id].join(":"),
        label: b.label,
      })),
    });
  const invite = room.target
    ? "等待 <@" + room.target + "> 接受。"
    : pressure
      ? "3 至 6 人，满员自动开始。"
      : "等待一位对手。";
  const notice = pressure ? "中弹禁言，主动退出锁定 🤡 昵称。" : "败者将被禁言或临时改名。";
  const tone =
    room.info.includes("🛡️") || room.result?.includes("🛡️")
      ? "blocked"
      : room.result?.includes("临时改名")
        ? "nickname"
        : m?.done
          ? "end"
          : room.opening
            ? "accepted"
            : m
              ? "turn"
              : "invite";
  const lines = [
    flavor(room, tone, streak),
    room.players.map((u) => "<@" + u + ">").join("　"),
    m?.text ?? (over ? "" : invite + "\n" + notice),
    room.info,
    room.result,
  ];
  if (!over && m?.done)
    lines.push(
      room.renaming ? "已选择改名，逾期不执行惩罚。" : "胜者可选择禁言或指定昵称。超时默认禁言。",
    );
  if (!over) lines.push("截止 <t:" + Math.ceil(room.until / 1000) + ":R>");
  return {
    embeds: [
      {
        title:
          names[room.game] +
          " · " +
          (over ? "结算" : !m ? "招募中" : m.done ? "胜者选择" : "进行中"),
        description: lines.filter(Boolean).join("\n"),
      },
    ],
    components: rows,
    ...(room.opening && !room.announced
      ? { content: room.players.map((u) => "<@" + u + ">").join(" ") }
      : {}),
    allowed_mentions: {
      parse: [],
      ...(room.opening && !room.announced ? { users: room.players } : {}),
    },
    nonce: room.id + "-" + room.revision.toString(36),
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
        await rest("DELETE", "/channels/" + channel + "/messages/" + id);
      } catch (error) {
        if (!(error instanceof MessageNotFound)) break;
      }
      pending.shift();
    }
    if (!pending.length) delete state.garbage[channel];
  }
  async function publish(channel: string, room: Room) {
    const path = "/channels/" + channel + "/messages";
    const body = view(
      room,
      room.match?.winner ? state.book.players[room.match.winner]?.[room.game]?.streak : 0,
    );
    if (room.opening && !room.announced) {
      room.announced = true;
      flush();
    }
    // 只记录本应用在本局得到的消息回执。结算直接编辑最后一张卡片。
    let last = room.messages.at(-1);
    let sent: unknown;
    const edit = last && (room.result || !room.match || room.match.done);
    if (last && edit) {
      try {
        sent = await rest("PATCH", path + "/" + last, {
          content: "",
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
    if (!edit && last && !room.opening && last !== sent.id)
      await rest("PATCH", path + "/" + last, {
        content: "",
        components: [],
        allowed_mentions: { parse: [] },
      }).catch(() => undefined);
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

import { accessArea } from "../access.js";
import { type Authorization, authorization } from "../config/authorization.js";
import { isId } from "../config.js";
import { type Rest, record } from "../discord-rest.js";
import { currentRoles, interactionArea, memberProof } from "../proof.js";
import {
  type AccessArea,
  chargeCooldown,
  cooldownUntil,
  gameOpen,
  mysteryGames,
} from "./access.js";
import { parseMystery } from "./commands.js";
import { effects } from "./effects.js";
import { management } from "./management.js";
import { messages } from "./messages.js";
import { recordPage } from "./records.js";
import { isRecordKind, recordIdentity } from "./records-view.js";
import { rooms } from "./room.js";
import { type AreaStore, byName, settings, type Table } from "./settings.js";
import { soloFailure, soloResult, soloTutorial } from "./solo.js";
import { openStore } from "./store.js";

type Context = {
  id: string;
  token: string;
  channel: string;
  actor: string;
  member: Record<string, unknown>;
  event: Record<string, unknown>;
  data: Record<string, unknown>;
};
function modalText(data: Record<string, unknown>) {
  const row = Array.isArray(data.components) && data.components[0];
  const input = record(row) && Array.isArray(row.components) && row.components[0];
  return record(input) &&
    input.type === 4 &&
    input.custom_id === "nick" &&
    typeof input.value === "string"
    ? input.value.trim()
    : "";
}

// 两类游戏共用部署者的本服身份与角色配置。
export function mysteryPolicy(guild: string) {
  return guild === authorization.guildId ? authorization : undefined;
}
function createMystery(
  directory: string,
  app: string,
  auth: Authorization,
  areas: AreaStore,
  rest: Rest,
  stop: AbortSignal,
  track: ((task: Promise<unknown>) => void) | undefined,
  table: Table,
  enabled: readonly string[],
) {
  const guild = auth.guildId;
  const store = openStore(directory, app, guild);
  const { state, access, flush } = store;
  const fx = effects(state, rest, flush);
  const cards = messages(state, rest, flush);
  function player(roles: unknown) {
    return (
      Array.isArray(roles) &&
      roles.every(isId) &&
      auth.playerRoleIds.some((id) => roles.includes(id))
    );
  }
  async function eligible(user: string, area: AccessArea, type: number) {
    const proof = await memberProof(
      rest,
      {
        guildId: guild,
        actorId: user,
        channelId: area.channelId,
        ...(area.parentId ? { parentId: area.parentId } : {}),
      },
      type,
      user,
      stop,
    ).catch(() => undefined);
    return !!proof && player(await currentRoles(rest, proof));
  }
  const game = rooms(store, fx, cards, eligible);
  const configure = settings(store, areas, rest, stop, table, enabled, async (channel) => {
    const r = state.rooms[channel];
    if (r && !r.match) await cards.discard(channel, r);
  });
  const desk = management(store, areas, rest, configure, table, enabled);
  async function handle(ctx: Context) {
    const { actor: user, channel, event, data, id, member } = ctx;
    const cmd = event.type === 2 ? parseMystery(data) : undefined;
    const v = cmd?.values ?? {};
    const developer = auth.developerId === user;
    const roles = member.roles;
    if (!Array.isArray(roles) || !roles.every(isId) || member.pending) return "无法确认成员身份。";
    const manager = developer || auth.managerRoleIds.some((role) => roles.includes(role));
    const proof = await interactionArea(
      rest,
      guild,
      channel,
      user,
      event.channel,
      member.permissions,
    );
    if (!proof) return "无法确认本区访问权限。";
    const now = Date.now();
    if ((cmd && data.name !== "神秘小游戏") || desk.component(ctx)) {
      const entry = {
        ...proof.entry,
        proof: proof.proof,
        channelType: proof.channelType,
        op: "areas" as const,
        roleIds: roles,
      };
      if (!cmd || cmd.name === "首页") return desk.respond(ctx, entry, manager, developer);
      return configure(entry, id, data.name === "游戏管理", manager, developer, cmd.name, v);
    }
    if (!player(roles)) return "需要本服玩家身份组。";
    const area = accessArea(await areas.read(), channel, proof.proof.ancestorIds[0]);
    const r = state.rooms[channel];
    const key = typeof data.custom_id === "string" ? data.custom_id : "";
    if (event.type === 5) {
      if (
        !r ||
        key !== "mn:" + r.id + ":" + r.revision ||
        !r.match?.done ||
        r.match.winner !== user ||
        (r.game === "duel" && !r.renaming)
      )
        return "裁决已过期。";
      return game.click(user, area, r, "rename", now, modalText(data));
    }
    if (event.type === 3) {
      const msg = event.message;
      if (
        !record(msg) ||
        !record(msg.author) ||
        msg.author.id !== app ||
        msg.channel_id !== channel
      )
        return "卡片已失效。";
      if (key.startsWith("mr:")) {
        const [, viewer, subject, scope, kind, index] = key.split(":");
        if (
          !gameOpen(access, area, "mystery") ||
          viewer !== user ||
          !isId(subject) ||
          typeof msg.flags !== "number" ||
          !(msg.flags & 64) ||
          (scope !== "all" && scope !== "duel" && scope !== "devil" && scope !== "pressure") ||
          !isRecordKind(kind)
        )
          return "此查询不可用。";
        const number = Number(
          data.component_type === 3 && Array.isArray(data.values) ? data.values[0] : index,
        );
        if (!Number.isSafeInteger(number) || number < 0) return "无此页。";
        return recordPage(
          state.book,
          user,
          subject,
          scope,
          kind,
          number,
          recordIdentity(user, subject, member, data, event.message, guild),
        );
      }
      if (!r || msg.id !== r.messages.at(-1) || data.component_type !== 2)
        return "这张卡片已失效。";
      const prefix = "ms:" + r.id + ":" + r.revision + ":";
      if (!key.startsWith(prefix)) return "操作已过期，请使用最新卡片。";
      const action = key.slice(prefix.length);
      if (
        action === "rename" &&
        r.match?.winner === user &&
        r.match.loser &&
        r.match.done &&
        !r.dirty &&
        !r.result &&
        r.until > now
      ) {
        const first = r.game === "duel" && !r.renaming;
        await rest("POST", "/interactions/" + id + "/" + ctx.token + "/callback", {
          type: 9,
          data: {
            custom_id: "mn:" + r.id + ":" + r.revision,
            title: "给败者指定临时昵称",
            components: [
              {
                type: 1,
                components: [
                  {
                    type: 4,
                    custom_id: "nick",
                    label: "昵称",
                    style: 1,
                    required: true,
                    min_length: 1,
                    max_length: 32,
                  },
                ],
              },
            ],
          },
        });
        if (first) {
          r.renaming = true;
          r.until = now + 60000;
          r.dirty = true;
          flush();
          await cards.publish(channel, r);
        }
        return null;
      }
      return game.click(user, area, r, action, now);
    }
    if (!cmd) return "请检查子指令。";
    if (cmd.name === "帮助")
      return "输入 /神秘小游戏 和游戏名即可参加。死斗猜拳和恶魔轮盘由胜者选择禁言或临时改名。加压轮盘中弹禁言，主动退出锁定 🤡，再次参赛完成一局可提前解除。每人和每个频道限一场多人小游戏，正式开局仅发起人进入同款全服冷却。战绩、统计和排行榜仅你可见。帖主或子区创建者可用 /游戏设置。";
    if (["战绩", "排行榜", "统计"].includes(cmd.name)) {
      if (!gameOpen(access, area, "mystery")) return "此处尚未开放神秘小游戏。";
      const subject = v.成员 ?? user;
      if (!isId(subject)) return "请选择本服成员。";
      return recordPage(
        state.book,
        user,
        subject,
        "all",
        cmd.name === "战绩" ? "profile" : cmd.name === "统计" ? "statistics" : "board",
        1,
        recordIdentity(user, subject, member, data, event.message, guild),
      );
    }
    const selected = byName(cmd.name);
    const which = mysteryGames.find((g) => g === selected);
    if (!which || !gameOpen(access, area, which))
      return "本区尚未开放该游戏，请联系本帖创建者或管理组。";
    const until = cooldownUntil(access, user, which, now);
    if (until)
      return (
        "同款全服冷却剩余 " +
        Math.ceil((until - now) / 1000) +
        " 秒，<t:" +
        Math.ceil(until / 1000) +
        ":F> 可再次发起。"
      );
    if (which !== "mute" && which !== "name") {
      if (v.对手 && !isId(v.对手)) return "请选择一名成员。";
      return game.recruit(id, user, area, which, now, proof.channelType, v.对手);
    }
    if (game.occupied(user)) return "请先完成当前小游戏。";
    if (which === "name" && !state.names.length)
      return soloFailure(which, id, user, "昵称库为空，请联系管理组。", true);
    const bit = which === "name" ? 1n << 27n : 1n << 40n;
    if (typeof event.app_permissions === "string" && !(BigInt(event.app_permissions) & bit))
      return soloFailure(which, id, user, "Bot 缺少对应的改名或禁言权限，未扣冷却。");
    const minutes = Number(v.时间 ?? 5);
    const nick = which === "name" ? await fx.randomName(user).catch(() => undefined) : undefined;
    const ok =
      which === "mute" ? await fx.mute(user, minutes * 60, now).catch(() => false) : !!nick;
    if (!ok)
      return soloFailure(which, id, user, "未确认生效，请检查权限、禁言或昵称锁。未扣冷却。");
    chargeCooldown(access, area, user, which, now);
    store.policy();
    const sent = await rest("POST", "/channels/" + channel + "/messages", {
      ...soloResult(user, minutes, now + minutes * 60000, nick, id),
      nonce: id,
      enforce_nonce: true,
    }).catch(() => null);
    return (sent ? "操作成功。" : "操作成功，频道回执未确认。") + (nick ? "\n" + soloTutorial : "");
  }
  // 仅本服小游戏写入串行。没有局、待清消息或限时效果时不保留定时器。
  let tail = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 0;
  function enqueue<T>(task: () => Promise<T>) {
    const result = tail.then(async () => {
      stop.throwIfAborted();
      try {
        return await task();
      } finally {
        flush();
      }
    });
    tail = result
      .then(
        () => {},
        () => {
          retry = Date.now() + 15000;
        },
      )
      .finally(arm);
    return result;
  }
  function arm() {
    clearTimeout(timer);
    if (stop.aborted) return;
    const due = Math.min(
      ...Object.values(state.rooms).map((r) => r.retry ?? (r.dirty ? 0 : r.until)),
      ...Object.values(state.locks).map((l) => l.retry ?? 0),
      ...Object.values(state.mutes).map((m) => m.check),
      Object.keys(state.garbage).length ? state.nextCheck : Infinity,
    );
    if (!Number.isFinite(due)) return;
    timer = setTimeout(
      () => {
        const work = enqueue(tick).catch(() => {});
        track?.(work);
      },
      Math.max(10, Math.max(due, retry) - Date.now()),
    );
    timer.unref();
  }
  async function tick() {
    for (const [channel, r] of Object.entries(state.rooms)) {
      const now = Date.now();
      if ((r.retry ?? 0) > now || (!r.dirty && r.until > now)) continue;
      try {
        const area = accessArea(await areas.read(), channel, r.parentId);
        if (!r.dirty && r.match && !r.match.done) {
          const mid = r.messages.at(-1);
          if (!mid) throw Error("缺失操作卡");
          const visible = await rest("GET", "/channels/" + channel + "/messages/" + mid);
          if (
            !record(visible) ||
            visible.id !== mid ||
            visible.channel_id !== channel ||
            !record(visible.author) ||
            visible.author.id !== app
          )
            throw Error("当前卡片不可用");
          const participants = r.match.pressure?.alive ?? r.players;
          const valid = await Promise.all(
            participants.map((p) => eligible(p, area, r.channelType)),
          );
          if (!valid.every(Boolean)) throw Error("参与资格暂时无法确认");
        }
        await game.timeout(channel, r, area, Date.now());
      } catch {
        r.failures = (r.failures ?? 0) + 1;
        if (r.failures >= 3) {
          state.audit.push([now, channel, "卡片无法恢复，异常结束"].join(" "));
          state.audit = state.audit.slice(-500);
          if (r.result) {
            delete state.rooms[channel];
            flush();
          } else await cards.discard(channel, r);
        } else r.retry = now + 15000;
      }
    }
    const now = Date.now();
    for (const [user, lock] of Object.entries(state.locks))
      if ((lock.retry ?? 0) <= now) await fx.refresh(user, now);
    for (const [user, m] of Object.entries(state.mutes))
      if (m.check <= now) await fx.checkMute(user, now);
    if (state.nextCheck <= now && Object.keys(state.garbage).length) {
      for (const channel of Object.keys(state.garbage)) await cards.clean(channel);
      state.nextCheck = now + 60000;
    }
  }
  stop.addEventListener("abort", () => clearTimeout(timer), { once: true });
  arm();
  function close(channel: string, actorId: string, interactionId: string) {
    return enqueue(async () => {
      const current = await areas.read();
      for (const [cid, r] of Object.entries(state.rooms)) {
        if (
          !r.match &&
          (cid === channel || r.parentId === channel) &&
          !gameOpen(access, accessArea(current, cid, r.parentId), r.game)
        )
          await cards.discard(cid, r);
      }
      await table(actorId, interactionId, accessArea(current, channel), "关闭");
    });
  }
  async function route(ctx: Context) {
    const { token, id, data, event } = ctx;
    const callback = "/interactions/" + id + "/" + token + "/callback";
    const modal =
      event.type === 3 && typeof data.custom_id === "string" && data.custom_id.endsWith(":rename");
    if (desk.component(ctx)) {
      const immediate = desk.check(ctx);
      if (immediate) {
        await rest("POST", callback, immediate);
        return;
      }
    }
    const menu =
      desk.component(ctx) ||
      (event.type === 3 && typeof data.custom_id === "string" && data.custom_id.startsWith("mr:"));
    if (!modal) await rest("POST", callback, menu ? { type: 6 } : { type: 5, data: { flags: 64 } });
    const pending = await enqueue(async () => {
      if (state.recent.includes(id)) return "已收到，请勿重复操作。";
      state.recent.push(id);
      state.recent = state.recent.slice(-512);
      return handle(ctx);
    }).catch(() => "暂时无法确认结果，请核对最新消息。");
    const value =
      typeof pending === "function"
        ? await pending().catch(() => "无法读取最新设置，请重开面板。")
        : pending;
    if (value === null) return;
    const body = {
      ...(typeof value === "string"
        ? { content: value, components: [], ...(menu ? { embeds: [] } : {}) }
        : value),
      allowed_mentions: { parse: [] },
    };
    if (modal) await rest("POST", callback, { type: 4, data: { ...body, flags: 64 } });
    else await rest("PATCH", "/webhooks/" + app + "/" + token + "/messages/@original", body);
  }
  return Object.assign(route, { close });
}

// 既有桌游入口不依赖小游戏存档。不可读时保留原件，拒绝小游戏写入。
export function mystery(...args: Parameters<typeof createMystery>) {
  try {
    return createMystery(...args);
  } catch {
    const rest = args[4];
    process.stderr.write("小游戏存档不可用，小游戏暂停。\n");
    return Object.assign(
      async (ctx: Context) => {
        await rest("POST", "/interactions/" + ctx.id + "/" + ctx.token + "/callback", {
          type: 4,
          data: { flags: 64, content: "小游戏暂时无法读取，请稍后重试。" },
        });
      },
      { close: async (_channel: string, _actor: string, _interaction: string) => {} },
    );
  }
}

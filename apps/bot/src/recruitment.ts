import { readdir } from "node:fs/promises";
import { palette } from "./appearance.js";
import { isId } from "./config.js";
import { MessageNotFound, type Rest, record } from "./discord-rest.js";
import type { BotPorts, ComponentData, Entry, GameCode, Intent } from "./live-types.js";
import { gameMarks, games, matchesGame } from "./lobby.js";
import { panelBinding } from "./panel-binding.js";
import { isTeamId } from "./team-panels.js";

type Place = Pick<Entry, "channelId" | "parentId">;
type Confirm = (state: unknown) => Promise<boolean>;
type Offer = Place & {
  teamId: string;
  message?: string;
  restored?: boolean;
  expires?: number;
  join?: string;
  signature?: string;
  timer?: ReturnType<typeof setTimeout>;
  task?: Promise<void>;
};

export function recruitmentCard(result: unknown, enabled: readonly GameCode[], teamId: string) {
  if (
    !record(result) ||
    !matchesGame(result) ||
    result.status !== "ok" ||
    result.teamId !== teamId ||
    result.siteClosed ||
    !Array.isArray(result.features) ||
    !result.features.includes("recruit")
  )
    return;
  const game = enabled.find((id) => id === result.game);
  const { hostId, members, capacity, publicSlots, recruitUntil, recruitVersion, started } = result;
  if (
    !game ||
    !isId(hostId) ||
    typeof members !== "number" ||
    !Number.isInteger(members) ||
    members < 1 ||
    typeof capacity !== "number" ||
    capacity !== games[game][2] ||
    members > capacity ||
    typeof publicSlots !== "number" ||
    !Number.isInteger(publicSlots) ||
    publicSlots < 0 ||
    publicSlots > capacity - members ||
    typeof recruitUntil !== "number" ||
    !Number.isSafeInteger(recruitUntil) ||
    typeof recruitVersion !== "number" ||
    !Number.isSafeInteger(recruitVersion) ||
    recruitVersion < 1 ||
    (started !== undefined && started !== true)
  )
    return;
  const active = !started && publicSlots > 0;
  const join = active ? `og:r:join:${teamId}:${game}:${recruitVersion}` : "";
  const heading = started ? "已开局" : active ? "公开招募" : "暂无空位";
  const body = {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `${gameMarks[game]}  ${games[game][0]}  ·  ${heading}`,
        description: [
          `👑 房主 <@${hostId}>　·　免费局`,
          `👥 ${members}/${capacity} 人　·　${started ? "已停止加入" : `公开空位 **${publicSlots}** 席`}`,
          !started && `⏳ <t:${recruitUntil}:R> 结束招募`,
        ]
          .filter(Boolean)
          .join("\n"),
        color: active ? palette.jade : palette.iris,
      },
    ],
    components: [
      {
        type: 1,
        components: [
          ...(active
            ? [
                {
                  type: 2,
                  style: 3,
                  label: "加入游戏",
                  emoji: { name: "🪑" },
                  custom_id: join,
                },
              ]
            : []),
          {
            type: 2,
            style: 2,
            label: "游戏规则",
            emoji: { name: "📜" },
            custom_id: `og:r:rules:${teamId}:${game}`,
          },
        ],
      },
    ],
  };
  return { body, join, expires: recruitUntil * 1000, started: !!started };
}

// 复用常驻面板的独占绑定与原位更新，按房间另用 .recruit 文件。只保留位置、消息和房间引用。
// 只在房主明确发布时首发。恢复和后台刷新都不会发送新消息。
export function recruitment<Result>(
  ports: BotPorts<Result>,
  rest: Rest,
  stop: AbortSignal,
  track?: (task: Promise<unknown>) => void,
) {
  const { applicationId: app, guildId, panelDirectory: directory, recruitAllowed } = ports;
  const active = new Map<string, Offer>();
  const allowed = (offer: Offer) =>
    !stop.aborted &&
    ports.allowsGuild(guildId) &&
    !!recruitAllowed?.(offer.channelId, offer.parentId);
  function binding(offer: Offer) {
    return panelBinding(directory, app, guildId, rest, undefined, offer);
  }
  function release(offer: Offer) {
    clearTimeout(offer.timer);
    if (active.get(offer.teamId) === offer) active.delete(offer.teamId);
  }
  async function drop(offer: Offer, missing = false) {
    delete offer.join;
    const { message, channelId } = offer;
    if (message) {
      const slot = binding(offer);
      if ((await slot.read(channelId)) !== message) throw Error("招募卡绑定已变化");
      if (!missing) {
        try {
          await rest("DELETE", `/channels/${channelId}/messages/${message}`);
        } catch (error) {
          if (!(error instanceof MessageNotFound)) throw error;
        }
      }
      await slot.releaseTemporary(channelId, message);
    }
    release(offer);
  }
  function later(offer: Offer, delay: number) {
    clearTimeout(offer.timer);
    if (stop.aborted || active.get(offer.teamId) !== offer) return;
    offer.timer = setTimeout(
      () => {
        void queue(offer);
      },
      Math.max(50, delay),
    );
    offer.timer.unref?.();
  }
  async function refresh(offer: Offer, nonce?: string, confirm?: Confirm) {
    if (stop.aborted || active.get(offer.teamId) !== offer) return;
    const { teamId, channelId, parentId } = offer;
    if (offer.restored && offer.message) {
      // 重启后只认原频道中由本应用发出、且控件仍明确绑定本房间的招募消息。
      const current = await rest("GET", `/channels/${channelId}/messages/${offer.message}`).catch(
        (error) => {
          if (error instanceof MessageNotFound) return null;
          throw error;
        },
      );
      if (current === null) return drop(offer, true);
      if (
        !record(current) ||
        current.id !== offer.message ||
        current.channel_id !== channelId ||
        (current.guild_id !== undefined && current.guild_id !== guildId) ||
        !record(current.author) ||
        current.author.id !== app ||
        current.webhook_id ||
        !Array.isArray(current.components) ||
        !current.components.some(
          (row: unknown) =>
            record(row) &&
            row.type === 1 &&
            Array.isArray(row.components) &&
            row.components.some(
              (item: unknown) =>
                record(item) &&
                item.type === 2 &&
                typeof item.custom_id === "string" &&
                item.custom_id.startsWith(`og:r:rules:${teamId}:`),
            ),
        )
      )
        return release(offer);
      offer.restored = false;
    }
    if (stop.aborted) return;
    if (!allowed(offer)) return drop(offer);
    const revision = ports.entryRevision?.();
    if (revision === null) return drop(offer);
    const signal = AbortSignal.any([stop, AbortSignal.timeout(8000)]);
    const result = await ports.game.request(
      {
        op: "recruitState",
        guildId,
        channelId,
        teamId,
        actorId: app,
        interactionId: app,
        ...(parentId ? { parentId } : {}),
        ...(revision === undefined ? {} : { revision }),
      },
      signal,
    );
    signal.throwIfAborted();
    if (confirm && !(await confirm(result))) throw Error("招募条件已变化。");
    signal.throwIfAborted();
    if (
      !allowed(offer) ||
      ports.entryRevision?.() !== revision ||
      (record(result) &&
        ["no_room", "wrong_area", "forbidden", "expired"].includes(String(result.status)))
    )
      return drop(offer);
    const next = recruitmentCard(result, ports.enabledGames, teamId);
    if (!next) {
      if (offer.expires && offer.expires <= Date.now()) return drop(offer);
      throw Error("暂时无法确认招募状态");
    }
    if (next.expires <= Date.now()) return drop(offer);
    const slot = binding(offer);
    const signature = JSON.stringify(next.body);
    // 即使 Discord 本次编辑暂时失败，旧卡也不能以新一轮招募的名义加入。
    if (next.join !== offer.join) delete offer.join;
    if (!offer.message) {
      if (!nonce || !isId(nonce) || next.started) return release(offer);
      if ((await slot.read(channelId)) !== undefined) throw Error("需核对原招募卡");
      await slot.publish(channelId, nonce, next.body);
      const message = await slot.read(channelId);
      if (!message) throw Error("未能确认招募消息");
      offer.message = message;
    } else if (signature !== offer.signature) {
      try {
        await slot.refresh(channelId, offer.message, next.body);
      } catch (error) {
        if (error instanceof MessageNotFound) return drop(offer, true);
        throw error;
      }
    }
    offer.signature = signature;
    offer.join = next.join;
    offer.expires = next.expires;
    // 成员变化由事件驱动。仅活跃卡周期读取本机房态，兜底网页开局和预留到期。
    later(offer, Math.min(next.started ? 30_000 : 8_000, next.expires - Date.now() + 50));
  }
  function queue(offer: Offer, nonce?: string, confirm?: Confirm) {
    clearTimeout(offer.timer);
    const refreshed = (offer.task ?? Promise.resolve()).then(() => refresh(offer, nonce, confirm));
    const task = refreshed.catch(() => {
      if (!offer.message) release(offer);
      else later(offer, 15_000);
    });
    offer.task = task;
    track?.(task);
    return confirm ? refreshed : task;
  }
  async function restore() {
    if (!recruitAllowed || stop.aborted || !isId(app) || !isId(guildId)) return;
    const prefix = `${app}-${guildId}-`;
    const files = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      if (stop.aborted) break;
      if (!file.isFile() || !file.name.startsWith(prefix) || !file.name.endsWith(".recruit"))
        continue;
      const match = /^(\d+)-(\d+)-([0-9a-f-]{36})\.recruit$/.exec(file.name.slice(prefix.length));
      if (!match || !isId(match[1]) || !(match[2] === "0" || isId(match[2])) || !isTeamId(match[3]))
        continue;
      const channelId = match[1],
        parentId = match[2],
        teamId = match[3];
      if (active.has(teamId)) continue;
      const offer: Offer = { channelId, teamId, ...(parentId !== "0" ? { parentId } : {}) };
      const message = await binding(offer)
        .read(channelId)
        .catch(() => undefined);
      if (!message) continue;
      offer.message = message;
      offer.restored = true;
      active.set(teamId, offer);
      void queue(offer);
    }
  }
  const ready = restore();
  if (recruitAllowed) track?.(ready);
  stop.addEventListener(
    "abort",
    () => {
      for (const offer of active.values()) release(offer);
    },
    { once: true },
  );
  async function update(teamId: string, source: Place, nonce?: string, confirm?: Confirm) {
    await ready;
    if (!isTeamId(teamId) || !isId(source.channelId) || !recruitAllowed || stop.aborted)
      return false;
    let offer = active.get(teamId);
    if (!offer) {
      if (confirm && !nonce) return true;
      if (!nonce || !isId(nonce)) return false;
      offer = {
        teamId,
        channelId: source.channelId,
        ...(source.parentId ? { parentId: source.parentId } : {}),
      };
      active.set(teamId, offer);
    }
    if (offer.channelId !== source.channelId || offer.parentId !== source.parentId) return false;
    await queue(offer, nonce, confirm);
    if (confirm && !nonce) return !active.has(teamId) && !stop.aborted;
    return active.get(teamId) === offer && !!offer.message;
  }
  async function decode(
    input: ComponentData,
    message: Record<string, unknown>,
    channel: string,
  ): Promise<Intent | undefined> {
    if (
      input.component_type !== 2 ||
      !record(message.author) ||
      message.author.id !== app ||
      message.channel_id !== channel ||
      !isId(message.id) ||
      message.webhook_id ||
      message.message_reference ||
      (message.flags !== undefined && (typeof message.flags !== "number" || message.flags & 64))
    )
      return;
    const [prefix, scope, op, teamId, code, version, ...extra] = input.custom_id.split(":");
    if (prefix !== "og" || scope !== "r" || extra.length || !isTeamId(teamId)) return;
    await ready;
    const offer = active.get(teamId);
    const game = ports.enabledGames.find((id) => id === code);
    if (
      !offer ||
      offer.message !== message.id ||
      offer.channelId !== channel ||
      !game ||
      !allowed(offer)
    )
      return;
    if (
      op === "join" &&
      offer.join === input.custom_id &&
      offer.expires &&
      Date.now() < offer.expires
    )
      return { op: "publicJoin", teamId, game, recruitVersion: Number(version) };
    if (op === "rules" && version === undefined) return { op, game };
    return;
  }
  async function refreshArea(source: Place, includeChildren: boolean) {
    await ready;
    for (const offer of active.values()) {
      if (
        (offer.channelId === source.channelId &&
          (offer.parentId === source.parentId || (includeChildren && !source.parentId))) ||
        (includeChildren &&
          !source.parentId &&
          (source.channelId === guildId || offer.parentId === source.channelId))
      )
        void queue(offer);
    }
  }
  return { decode, update, refreshArea };
}

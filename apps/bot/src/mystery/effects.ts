import { randomInt } from "node:crypto";
import {
  applyGameEffect,
  Declined,
  MemberNotFound,
  type Rest,
  RetryLater,
  record,
} from "../discord-rest.js";
import { recordPenalty } from "./records.js";
import type { Room, State } from "./store.js";

export function validNick(value?: string): value is string {
  return (
    !!value &&
    value === value.trim() &&
    [...value].length <= 32 &&
    !/[\p{Cc}\p{Cf}<>@]/u.test(value)
  );
}

class Unconfirmed extends Error {}
export function effects(state: State, rest: Rest, flush: () => void) {
  const guild = state.guild;
  async function member(user: string) {
    const row = await rest("GET", "/guilds/" + guild + "/members/" + user);
    if (!record(row) || !record(row.user) || row.user.id !== user || row.user.bot || row.pending)
      throw Error("无法确认成员");
    return row;
  }
  async function change(user: string, value: Date | string | null) {
    let result: unknown;
    try {
      result = await applyGameEffect(rest, guild, user, value);
    } catch (error) {
      if (error instanceof Declined) throw error;
      // 写回执丢失时先核对同一成员及原目标，不重复发起效果。
      const observed = await member(user).catch(() => null);
      if (!observed) throw new Unconfirmed();
      const confirmed =
        value instanceof Date
          ? typeof observed.communication_disabled_until === "string" &&
            Math.abs(Date.parse(observed.communication_disabled_until) - value.getTime()) < 1000
          : (observed.nick ?? null) === value;
      if (!confirmed) throw new RetryLater();
      return true;
    }
    if (!record(result) || !record(result.user) || result.user.id !== user) throw new Unconfirmed();
    return value instanceof Date
      ? typeof result.communication_disabled_until === "string" &&
          Math.abs(Date.parse(result.communication_disabled_until) - value.getTime()) < 1000
      : (result.nick ?? null) === value;
  }
  function commit(room: Room) {
    for (const t of room.pendingMutes ?? [])
      recordPenalty(state.book, t.id, "pressure", t.user, "mute", t.seconds, undefined, {
        segment: t.segment,
      });
    for (const m of Object.values(state.mutes)) if (m.pending === room.id) delete m.pending;
    delete room.pendingMutes;
  }
  async function unchanged(user: string, nick: string) {
    return (await member(user).catch(() => null))?.nick === nick;
  }
  async function checkMute(user: string, now: number) {
    const m = state.mutes[user];
    if (!m) return;
    let active: boolean;
    try {
      const raw = (await member(user)).communication_disabled_until;
      active = typeof raw === "string" && Math.abs(Date.parse(raw) - m.until) < 1000;
    } catch (error) {
      if (error instanceof MemberNotFound) delete state.mutes[user];
      else m.check = now + 30000;
      return;
    }
    // 若外部管理操作提前结束或覆盖，只累计至最后一次确认本游戏禁言仍在的时刻。
    if (active || (now >= m.until && m.until - m.through <= 1200 && now - m.until < 2000)) {
      const end = Math.min(now, m.until);
      if (end > m.through) {
        const seconds = (end - m.through) / 1000;
        const segment = ++m.segment;
        if (m.pending) {
          const current = Object.values(state.rooms).find((r) => r.id === m.pending);
          if (current) {
            current.pendingMutes ??= [];
            current.pendingMutes.push({ user, id: m.id, seconds, segment });
          }
        } else
          recordPenalty(state.book, m.id, m.game, user, "mute", seconds, m.actor, {
            auto: m.auto,
            segment,
          });
        m.through = end;
      }
    }
    if (!active || now >= m.until) delete state.mutes[user];
    else m.check = Math.min(now + 30000, now < m.until - 1000 ? m.until - 1000 : m.until);
  }
  async function randomName(user: string) {
    if (state.locks[user]) return undefined;
    const m = await member(user);
    const pool = state.names.filter((n) => n !== m.nick);
    const nick = pool.length ? pool[randomInt(pool.length)] : undefined;
    if (nick && (await change(user, nick))) return nick;
    return undefined;
  }
  async function mute(user: string, seconds: number, now: number) {
    if (state.mutes[user]) await checkMute(user, now);
    const old = (await member(user)).communication_disabled_until;
    if (typeof old === "string" && Date.parse(old) > now) return false;
    return change(user, new Date(now + seconds * 1000));
  }
  async function rename(user: string, value: string, seconds: number, clown: boolean, now: number) {
    const prior = state.locks[user];
    if (prior?.pending) throw new RetryLater();
    if (prior && (!seconds || (!clown && prior.clown))) return false;
    const m = await member(user);
    const original = typeof m.nick === "string" ? m.nick : null;
    const base = prior ? prior.original : original;
    const label =
      base ?? (record(m.user) && typeof m.user.username === "string" ? m.user.username : "玩家");
    const nick = clown ? "🤡 " + [...label].slice(0, 28).join("") : value;
    if (!seconds) return original !== nick && change(user, nick);
    // 先记还原目标。即使进程在 Discord 回执前停止，也能在到期后收尾。
    const pending = { prior: prior ?? null };
    state.locks[user] = {
      pending,
      original: prior ? prior.original : original,
      nick,
      until: now + seconds * 1000,
      retry: now + Math.min(seconds, 60) * 1000,
      clown,
    };
    flush();
    let failure: unknown;
    try {
      if ((clown && original === nick) || (original !== nick && (await change(user, nick)))) {
        delete state.locks[user].pending;
        return true;
      }
    } catch (e) {
      if (e instanceof Unconfirmed) throw e;
      failure = e;
    }
    if (prior) state.locks[user] = prior;
    else delete state.locks[user];
    flush();
    if (failure) throw failure;
    return false;
  }
  async function refresh(user: string, now: number) {
    const lock = state.locks[user];
    if (!lock) return;
    const expired = lock.until <= now;
    const wanted = expired ? lock.original : lock.nick;
    try {
      const current = (await member(user)).nick ?? null;
      // 不明回执只回读。未见新昵称就撤销预留，不能把原本失败的改名重新施加给成员。
      if (lock.pending) {
        const { prior, receipt } = lock.pending;
        if (current !== lock.nick) {
          if (prior) state.locks[user] = prior;
          else delete state.locks[user];
          return;
        }
        if (receipt)
          recordPenalty(
            state.book,
            receipt.id,
            receipt.game,
            user,
            "rename",
            receipt.seconds,
            receipt.actor,
          );
        delete lock.pending;
      }
      // 到期后只还原仍由本次惩罚设置的昵称，保留离线期间已更改或清空的昵称。
      if (expired && current !== lock.nick) {
        delete state.locks[user];
        return;
      }
      if (current !== wanted && !(await change(user, wanted))) throw Error();
      if (expired) delete state.locks[user];
      else lock.retry = Math.min(lock.until, now + 60000);
    } catch (error) {
      if (error instanceof MemberNotFound) delete state.locks[user];
      else lock.retry = now + 60000;
    }
  }
  async function apply(
    room: Room,
    user: string,
    kind: "mute" | "rename" | "clown",
    seconds: number,
    now: number,
    nick = "",
    auto = false,
  ) {
    const id = [room.id, room.revision, user, kind].join(":");
    const actor = room.game === "pressure" ? undefined : room.match?.winner;
    const ok = await (kind === "mute"
      ? mute(user, seconds, now)
      : rename(user, nick, seconds, kind === "clown", now)
    ).catch((e: unknown) => {
      if (e instanceof Unconfirmed) {
        const lock = state.locks[user];
        if (kind === "rename" && actor && lock?.pending)
          lock.pending.receipt = { id, actor, game: room.game, seconds };
        return false;
      }
      if (
        room.game !== "pressure" &&
        !auto &&
        Date.now() < room.until &&
        (e instanceof RetryLater || !(e instanceof Declined))
      )
        throw new RetryLater();
      return false;
    });
    if (!ok) return "🛡️ 神秘力量挡下了惩罚，未确认生效。";
    if (kind === "mute") {
      const until = now + seconds * 1000;
      state.mutes[user] = {
        id,
        game: room.game,
        auto,
        segment: 0,
        through: now,
        until,
        check: Math.min(now + 30000, Math.max(now + 1000, until - 1000)),
        ...(actor ? { actor } : {}),
      };
      if (room.game === "pressure" && !room.match?.done) {
        const m = state.mutes[user];
        if (m) m.pending = room.id;
        room.pendingMutes ??= [];
        room.pendingMutes.push({ user, id, seconds: 0, segment: 0 });
      } else recordPenalty(state.book, id, room.game, user, "mute", 0, actor, { auto, segment: 0 });
    } else if (kind !== "clown" || room.match?.done)
      recordPenalty(state.book, id, room.game, user, "rename", seconds, actor);
    flush();
    return (
      "<@" +
      user +
      "> " +
      (kind === "mute" ? "禁言" : kind === "clown" ? "🤡 昵称锁定" : "临时改名") +
      " " +
      seconds +
      " 秒。"
    );
  }
  return { commit, unchanged, rename, mute, apply, refresh, checkMute, randomName };
}

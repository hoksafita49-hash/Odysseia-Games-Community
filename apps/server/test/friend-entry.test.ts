import { createHash, randomUUID } from "node:crypto";
import type { RoomJournal, RoomRecord } from "@odysseia/database/rooms";
import { describe, expect, it } from "vitest";
import { friendEntry } from "../src/friend-entry.js";
import type { FreeFactory } from "../src/realtime.js";
import { entryMemory, gate } from "./entry-memory.js";

const guildId = "200000000000000001";
const channelId = "200000000000000002";
const host = "200000000000000003";
const guest = "200000000000000004";
const other = "200000000000000005";
const origin = "https://test.invalid";
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
function digest(link: string | undefined) {
  if (!link) throw Error("缺少个人链接");
  return hash(new URL(link).hash.slice("#locator=".length));
}
async function fixture() {
  let now = 1000_000;
  let n = 0;
  let allowed = true;
  const ids = new Map<string, string>();
  const store = entryMemory(
    () => now,
    async (id, guild) => {
      if (guild && !ids.has(id)) ids.set(id, randomUUID());
      return ids.get(id) ?? null;
    },
  );
  const records = new Map<string, RoomRecord>();
  const journal: RoomJournal = {
    async load() {
      return structuredClone([...records.values()]);
    },
    async receipt() {
      return null;
    },
    async save({ record, members }) {
      if (members.length) records.set(record.id, structuredClone(record));
      else records.delete(record.id);
    },
  };
  // 只在等待阶段操作，必须完全不触发开局核验、发牌和游戏计时。
  const runtime = "../four/runtime.mjs";
  const { launchCollection } = await import(runtime);
  const factory: FreeFactory = launchCollection(
    [
      { game: "x1", count: 2 },
      { game: "d1", count: 3 },
    ].map((plan) => ({ plan, port: { game: plan.game } })),
  );
  async function launch() {
    const rooms = factory(
      journal,
      () => now,
      async () => false,
      true,
    );
    await rooms.start();
    const directory = rooms.directory?.(() => 0);
    if (!directory) throw Error("未装配目录");
    return { rooms, directory };
  }
  let live = await launch();
  let revision: string | null = "normal";
  const entry = friendEntry({
    store,
    origin,
    guildId,
    now: () => now,
    allowed: () => allowed,
    entryRevision: () => revision,
  });
  const request = (op: string, actorId: string, opts: Record<string, unknown> = {}) =>
    entry.request(
      { op, guildId, channelId, actorId, interactionId: String(++n), ...opts },
      live.directory,
    );
  async function enterLink(actor: string, link: string | undefined) {
    const id = ids.get(actor);
    const ticket = await entry.take(digest(link), actor);
    if (!ticket || !id) return false;
    return live.directory.claim({ id, displayName: "已登录" }, ticket, () =>
      entry.valid(ticket, actor),
    );
  }
  return {
    request,
    entry,
    store,
    ids,
    records,
    enterLink,
    get rooms() {
      return live.rooms;
    },
    async restart() {
      await live.rooms.pause();
      live = await launch();
    },
    stop: () => {
      revision = null;
    },
    reopen: () => {
      revision = "resumed";
    },
    assigned: () => request("create", host, { game: "x1" }),
    advance: (ms: number) => {
      now += ms;
    },
    revoke: () => {
      allowed = false;
    },
  };
}
describe("私服到原房间的短期入口", () => {
  it("运行多日后可以组队并签发个人入口，维护时仍可看规则且不发新链接", async () => {
    const f = await fixture();
    f.advance(7 * 86400_000);
    const r = await f.request("create", host, { game: "x1" });
    expect(r.expiresAt).toBe(1000 + 7 * 86400 + 1800);
    f.advance(1800_000);
    await f.rooms.pulse();
    expect(await f.entry.take(digest(r.link), host)).toBeNull();
    const fresh = await f.request("create", host, { game: "x1" });
    expect(fresh.status).toBe("ok");
    f.stop();
    expect(await f.entry.take(digest(fresh.link), host)).toBeNull();
    expect(await f.request("panel", host)).toMatchObject({
      games: ["x1", "d1"],
      status: "ok",
      siteClosed: true,
    });
    expect((await f.request("rules", host, { game: "x1" })).status).toBe("ok");
    for (const op of ["create", "join", "mine", "invite", "sendInvite"]) {
      const result = await f.request(op, host, { game: "x1" });
      expect(result.status).toBe("paused");
      expect(result.link).toBeUndefined();
    }
  });
  it.each(["entry:", "offer:", "last:", "account"] as const)(
    "在 %s 等待期间开始维护，不发失效链接、成功回执或维护后可见的旧邀请",
    async (step) => {
      const f = await fixture();
      const { put, account } = f.store;
      f.store.put = async (...args) => {
        const done = await put(...args);
        if (args[0].startsWith(step)) f.stop();
        return done;
      };
      f.store.account = async (id, guild) => {
        const found = await account(id, guild);
        if (step === "account") f.stop();
        return found;
      };
      if (step === "offer:" || step === "last:") await f.assigned();
      const op = step === "account" ? "mine" : step === "entry:" ? "create" : "invite";
      const reply = await f.request(op, host, { game: "x1", targetId: guest });
      expect(reply.status).toBe("paused");
      expect(reply.link).toBeUndefined();
      expect(reply.inviteId).toBeUndefined();
      f.store.account = account;
      f.reopen();
      expect((await f.request("join", guest)).link).toBeUndefined();
    },
  );

  it("维护前的个人入口在恢复后仍失效", async () => {
    const f = await fixture();
    const r = await f.request("create", host, { game: "x1" });
    f.stop();
    f.reopen();
    expect(await f.entry.take(digest(r.link), host)).toBeNull();
    const fresh = await f.request("mine", host);
    expect((await f.entry.take(digest(fresh.link), host))?.kind).toBe("seat");
  });

  it("复核选人期间切过维护，旧操作不占冷却也不生成邀请", async () => {
    const f = await fixture();
    await f.assigned();
    f.reopen();
    const old = await f.request("invite", host, { targetId: guest, revision: "normal" });
    expect(old.status).toBe("paused");
    expect((await f.request("join", guest)).link).toBeUndefined();
    expect((await f.request("invite", host, { targetId: guest })).status).toBe("invited");
  });

  it("无游戏或无目标的斜杠指令只打开个人选择器，不占用邀请次数", async () => {
    const f = await fixture();
    const picker = await f.request("create", host);
    expect(picker.status).toBe("ok");
    expect(picker.games).toEqual(["x1", "d1"]);
    expect((await f.request("create", host, { game: "m2" })).status).toBe("forbidden");
    expect(picker.link).toBeUndefined();
    await f.assigned();
    expect(await f.request("invite", host)).toMatchObject({
      status: "ok",
      game: "x1",
      members: 1,
      capacity: 2,
    });
    expect((await f.request("invite", host, { targetId: guest })).status).toBe("invited");
  });
  it("本人创建后只能按原桌恢复，异服、转发、旧直链和并发重读不能建第二房", async () => {
    const f = await fixture();
    expect((await f.request("create", host, { game: "x1", guildId: other })).status).toBe(
      "forbidden",
    );
    expect((await f.request("create", host, { game: "bogus" })).link).toBeUndefined();
    const r = await f.request("create", host, { game: "x1" });
    expect(r.link?.startsWith(origin + "/invite#locator=")).toBe(true);
    expect(await f.entry.take(hash("room"), host)).toBeNull();
    const key = digest(r.link);
    expect(await f.entry.take(key, guest)).toBeNull();
    const finals = await Promise.all([f.entry.take(key, host), f.entry.take(key, host)]);
    expect(finals.filter(Boolean)).toEqual([expect.objectContaining({ kind: "seat", game: "x1" })]);
    expect(await f.enterLink(host, (await f.request("mine", host)).link)).toBe(true);
    expect((await f.request("create", host, { game: "x1" })).status).toBe("occupied");
    expect((await f.request("mine", host)).link).toBe(origin + "/");
  });
  it("邀请卡不含定位信息，同区指定本人取短链，到期前仅一次生效", async () => {
    const f = await fixture();
    await f.assigned();
    const invite = await f.request("invite", host, { targetId: guest });
    expect(invite).toMatchObject({ status: "invited", expiresAt: 1300, game: "x1" });
    expect(JSON.stringify(invite)).not.toMatch(/locator|digest|roomId/);
    expect((await f.request("invite", host, { targetId: guest })).status).toBe("cooldown");
    expect((await f.request("join", other)).link).toBeUndefined();
    expect((await f.request("join", guest, { channelId: other })).link).toBeUndefined();
    const a = await f.request("join", guest);
    expect((await f.request("join", guest)).link).toBeUndefined();
    f.advance(299999);
    expect(await f.entry.take(digest(a.link), other)).toBeNull();
    const seats = await Promise.all([a, a].map((r) => f.entry.take(digest(r.link), guest)));
    expect(seats.filter(Boolean)).toEqual([
      expect.objectContaining({ kind: "seat", roomId: invite.teamId }),
    ]);
    expect((await f.request("join", guest)).link).toBeUndefined();
  });
  it("房间只在建房区域邀请，同服其他已开放帖子不能替代原区域，也不占邀请冷却", async () => {
    const f = await fixture();
    await f.assigned();
    expect((await f.request("invite", host, { channelId: other, targetId: guest })).status).toBe(
      "wrong_area",
    );
    expect((await f.request("invite", host, { parentId: other })).status).toBe("wrong_area");
    expect((await f.request("invite", host, { targetId: guest })).status).toBe("invited");
  });
  it("房主在原处确认后只能投递一次，拒绝后原卡片立即失效", async () => {
    const f = await fixture();
    await f.assigned();
    const { inviteId } = await f.request("invite", host, { targetId: guest });
    expect((await f.request("sendInvite", other, { inviteId })).targetId).toBeUndefined();
    expect(
      (await f.request("sendInvite", host, { channelId: other, inviteId })).targetId,
    ).toBeUndefined();
    expect((await f.request("sendInvite", host, {})).targetId).toBeUndefined();
    const attempts = await Promise.all(
      [0, 1].map(() => f.request("sendInvite", host, { inviteId })),
    );
    expect(attempts.filter((x) => x.status === "ok")).toEqual([
      expect.objectContaining({
        targetId: guest,
        game: "x1",
        members: 1,
        capacity: 2,
        expiresAt: 1300,
      }),
    ]);
    expect(attempts.every((x) => !x.link)).toBe(true);
    expect((await f.request("decline", other, { inviteId })).status).toBe("forbidden");
    expect((await f.request("decline", guest, { inviteId })).status).toBe("ok");
    expect((await f.request("join", guest, { inviteId })).status).toBe("expired");
  });
  it("拒绝、失效或撤权不会保留空名额，停用与换房后的老按钮不再生效", async () => {
    const f = await fixture();
    const { teamId } = await f.assigned();
    const offer = await f.request("invite", host, { teamId, targetId: guest });
    expect((await f.request("team", host, { teamId })).team?.pending).toEqual([
      { id: guest, inviteId: offer.inviteId, expiresAt: offer.expiresAt },
    ]);
    f.advance(300000);
    expect((await f.request("join", guest, { inviteId: offer.inviteId })).status).toBe("expired");
    expect((await f.request("join", guest)).status).toBe("no_room");
    expect((await f.request("team", host, { teamId })).team?.pending).toEqual([]);
    expect(f.ids.has(guest)).toBe(false);
    expect((await f.request("teamDisband", host, { teamId })).status).toBe("ok");
    expect(f.records.size).toBe(0);
    const next = await f.assigned();
    expect((await f.request("teamDisband", host, { teamId })).status).toBe("expired");
    expect((await f.request("invite", host, { teamId, targetId: guest })).status).toBe("expired");
    expect((await f.request("mine", host)).teamId).toBe(next.teamId);
    f.revoke();
    expect(await f.enterLink(host, next.link)).toBe(false);
  });
  it("两人均未登录时已组齐，旁路上线不算到场，停启与原邀请过期后仍可进入", async () => {
    const f = await fixture();
    const open = await f.assigned();
    expect(open.team?.memberIds).toEqual([host]);
    const invite = await f.request("invite", host, { targetId: guest });
    const joined = await f.request("join", guest, { inviteId: invite.inviteId });
    expect(joined.team).toMatchObject({ id: open.teamId, memberIds: [host, guest], hostId: host });
    expect(await f.request("mine", host)).toMatchObject({ members: 2, online: 0, playing: 0 });
    const owner = f.ids.get(host) ?? "";
    await f.rooms.presence(owner, true);
    expect(f.rooms.view(owner)).toBeNull();
    await f.restart();
    f.advance(310000);
    await f.rooms.pulse();
    expect(await f.enterLink(guest, open.link)).toBe(false);
    expect(await f.enterLink(host, open.link)).toBe(true);
    const waiting = f.rooms.view(owner);
    expect(waiting).toMatchObject({
      members: [{ online: true }, { online: false, reserved: true }],
    });
    expect(JSON.stringify(waiting)).not.toMatch(/reservation|memberIds|channelId|guildId/);
    expect(await f.enterLink(guest, joined.link)).toBe(true);
    const room = f.rooms.view(owner);
    expect(room).toMatchObject({
      phase: "waiting",
      gameId: null,
      members: [
        { online: true, ready: false },
        { online: true, ready: false },
      ],
    });
    expect(JSON.stringify(room)).not.toMatch(/reservation|memberIds|channelId|guildId/);
    await f.rooms.presence(owner, false);
    f.advance(119999);
    await f.rooms.pulse();
    expect((await f.request("mine", guest)).team?.hostId).toBe(host);
    f.advance(1);
    await f.rooms.pulse();
    expect((await f.request("mine", guest)).team?.hostId).toBe(guest);
  });
  it("两个邀请并发只留一个预留，已占席者不能再建或加入第二房", async () => {
    const f = await fixture();
    const { teamId } = await f.assigned();
    const users = [guest, other];
    const offers = await Promise.all(
      users.map((targetId) => f.request("invite", host, { targetId })),
    );
    expect(offers.map((o) => o.status).sort()).toEqual(["full", "invited"]);
    const results = await Promise.all(users.map((actor) => f.request("join", actor)));
    expect(results.filter((r) => r.status === "ok")).toHaveLength(1);
    const winner = results[0]?.status === "ok" ? guest : other;
    const secondHost = winner === guest ? other : guest;
    expect((await f.request("create", winner, { game: "d1" })).status).toBe("occupied");
    expect((await f.request("create", secondHost, { game: "d1" })).status).toBe("ok");
    expect((await f.request("invite", secondHost, { targetId: winner })).status).toBe("invited");
    expect((await f.request("join", winner)).status).toBe("occupied");
    expect((await f.request("teamDisband", winner, { teamId })).status).toBe("not_host");
    expect((await f.request("teamLeave", host, { teamId })).status).toBe("ok");
    expect((await f.request("team", winner, { teamId })).team?.hostId).toBe(winner);
    expect((await f.request("teamLeave", winner, { teamId })).status).toBe("ok");
    expect(f.records.size).toBe(1);
  });
  it("退队后即使重新加入同一房也不能用原入口再次到场", async () => {
    const f = await fixture();
    const { teamId } = await f.assigned();
    await f.request("invite", host, { targetId: guest });
    const first = await f.request("join", guest);
    expect((await f.request("teamLeave", guest, { teamId })).status).toBe("ok");
    f.advance(60000);
    await f.request("invite", host, { targetId: guest });
    const next = await f.request("join", guest);
    expect(await f.enterLink(guest, first.link)).toBe(false);
    expect(await f.enterLink(guest, next.link)).toBe(true);
  });
  it("首次建档恰好先占用公开席时，滞后的邀请不得为同一人再预留名额", async () => {
    const f = await fixture();
    const game = "d1";
    const { teamId } = await f.request("create", host, { game, recruit: true });
    const { put } = f.store;
    f.store.put = async (...args) => {
      if (args[0].startsWith("offer:")) {
        expect(f.ids.has(guest)).toBe(false);
        expect((await f.request("publicJoin", guest, { teamId, game })).status).toBe("ok");
      }
      return put(...args);
    };
    expect((await f.request("invite", host, { teamId, targetId: guest })).status).not.toBe(
      "invited",
    );
    f.store.put = put;
    expect((await f.request("mine", host)).team).toMatchObject({
      memberIds: [host, guest],
      publicSlots: 1,
      pending: [],
    });
    expect((await f.request("publicJoin", other, { teamId, game })).status).toBe("ok");
    expect((await f.request("mine", host)).team?.memberIds).toEqual([host, guest, other]);
  });
  it.each(["mine", "join", "inviteState", "invite"] as const)(
    "单条邀请缓存丢失后由 %s 发现，按原引用释放，冷却结束后可再次邀请",
    async (op) => {
      const f = await fixture();
      const { teamId } = await f.assigned();
      const offer = () => f.request("invite", host, { teamId, targetId: guest });
      const first = await offer();
      expect(first.status).toBe("invited");
      await f.store.consume("offer:" + first.inviteId);
      if (op === "invite") f.advance(60_000);
      const reply =
        op === "invite"
          ? await offer()
          : op === "mine"
            ? await f.request("mine", host)
            : await f.request(op, guest, { inviteId: first.inviteId });
      if (op === "mine")
        expect(reply).toMatchObject({
          remaining: 1,
          team: { pending: [], mode: "friends", publicSlots: 0 },
        });
      else if (op !== "invite") expect(reply.status).toBe("expired");
      if (op !== "invite") {
        expect(f.records.get(teamId ?? "")?.snapshot).toMatchObject({ offers: [] });
        expect((await offer()).status).toBe("cooldown");
        f.advance(60_000);
      }
      const fresh = op === "invite" ? reply : await offer();
      expect(fresh.status).toBe("invited");
      expect(fresh.inviteId).not.toBe(first.inviteId);
      expect((await f.request("join", guest, { inviteId: fresh.inviteId })).status).toBe("ok");
    },
  );
  it("邀请缓存超时不释放预留，不泄露异常，延迟的缺失结果不能清除重发的邀请", async () => {
    const f = await fixture();
    const { teamId } = await f.request("create", host, { game: "x1", recruit: true });
    const offer = () => f.request("invite", host, { teamId, targetId: guest });
    const first = await offer();
    const args = { teamId, inviteId: first.inviteId };
    const { read } = f.store;
    const key = "offer:" + first.inviteId;
    f.store.read = async (k) => {
      if (k === key) throw Error("合成缓存超时");
      return read(k);
    };
    expect((await f.request("join", guest, args)).status).toBe("unavailable");
    expect((await f.request("publicJoin", other, { teamId, game: "x1" })).status).toBe("full");
    const started = gate();
    const released = gate();
    f.store.read = async (k) => {
      if (k !== key) return read(k);
      started.resolve();
      await released.promise;
      return null;
    };
    const late = f.request("join", guest, args);
    await started.promise;
    f.store.read = read;
    expect((await f.request("cancelInvite", host, args)).status).toBe("ok");
    f.advance(60_000);
    const fresh = await offer();
    expect(fresh.status).toBe("invited");
    released.resolve();
    expect((await late).status).toBe("expired");
    expect((await f.request("publicJoin", other, { teamId, game: "x1" })).status).toBe("full");
    expect((await f.request("join", guest, { inviteId: fresh.inviteId })).status).toBe("ok");
  });
  it("同一好友再次受邀，旧面板取消与旧卡拒绝都不能撤掉新预留", async () => {
    const f = await fixture();
    const { teamId } = await f.assigned();
    const offer = () => f.request("invite", host, { teamId, targetId: guest });
    const first = await offer();
    const old = { teamId, inviteId: first.inviteId };
    const state = await f.request("inviteState", other, { inviteId: first.inviteId });
    expect(state).toMatchObject({
      status: "ok",
      teamId,
      expiresAt: first.expiresAt,
      game: "x1",
      capacity: 2,
      members: 1,
      mode: "friends",
      publicSlots: 0,
    });
    expect(JSON.stringify(state)).not.toMatch(/inviteId|targetId|hostId|memberIds|link|senderId/);
    expect(
      (await f.request("inviteState", other, { inviteId: first.inviteId, parentId: "1" })).status,
    ).not.toBe("ok");
    expect(f.ids.has(other)).toBe(false);
    expect((await f.request("cancelInvite", host, old)).status).toBe("ok");
    expect((await f.request("inviteState", other, old)).status).toBe("expired");
    f.advance(60000);
    const fresh = await offer();
    expect(fresh.status).toBe("invited");
    expect(fresh.inviteId).not.toBe(first.inviteId);
    expect((await f.request("cancelInvite", host, old)).status).not.toBe("ok");
    expect((await f.request("cancelInvite", host, { teamId, targetId: guest })).status).not.toBe(
      "ok",
    );
    expect((await f.request("decline", guest, old)).status).not.toBe("ok");
    expect((await f.request("join", guest, { inviteId: fresh.inviteId })).status).toBe("ok");
    expect((await f.request("inviteState", other, { inviteId: fresh.inviteId })).status).toBe(
      "expired",
    );
  });
  it("转让只给在队可接任的成员，不撤消留座，移出仅限房主且原入口立即失效", async () => {
    const f = await fixture();
    const { teamId } = await f.request("create", host, { game: "d1" });
    const toGuest = { teamId, targetId: guest };
    await f.request("invite", host, toGuest);
    const joined = await f.request("join", guest);
    const pending = await f.request("invite", host, { teamId, targetId: other });
    expect((await f.request("transfer", guest, { teamId, targetId: host })).status).toBe(
      "not_host",
    );
    expect((await f.request("transfer", host, { teamId, targetId: other })).status).not.toBe("ok");
    const transferred = await f.request("transfer", host, toGuest);
    expect(transferred.team).toMatchObject({ hostId: guest, pending: [] });
    expect((await f.request("mine", guest)).team?.pending).toEqual([
      { id: other, inviteId: pending.inviteId, expiresAt: pending.expiresAt },
    ]);
    expect((await f.request("kick", host, toGuest)).status).toBe("not_host");
    expect((await f.request("kick", guest, toGuest)).status).not.toBe("ok");
    expect(await f.enterLink(guest, joined.link)).toBe(true);
    expect((await f.request("kick", guest, { teamId, targetId: host })).status).toBe("ok");
    expect((await f.request("mine", host)).status).toBe("no_room");
    const accepted = await f.request("join", other, { inviteId: pending.inviteId });
    expect(accepted.team?.memberIds).toEqual([guest, other]);
    expect((await f.request("kick", guest, { teamId, targetId: other })).status).toBe("ok");
    expect(await f.enterLink(other, accepted.link)).toBe(false);
    expect((await f.request("create", other, { game: "x1" })).status).toBe("ok");
  });
  it("等待房只有实际操作续期，点击刷新不会永远占席", async () => {
    const f = await fixture();
    const { teamId } = await f.assigned();
    f.advance(900000);
    await f.request("invite", host, { targetId: guest });
    f.advance(1799999);
    await f.rooms.pulse();
    expect((await f.request("team", host, { teamId })).status).toBe("ok");
    f.advance(1);
    await f.rooms.pulse();
    expect(f.records.size).toBe(0);
    expect((await f.request("mine", host)).status).toBe("no_room");
  });
});

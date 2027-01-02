import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { type AreaRules, allowsGuild, areaAllowed, authorize } from "../src/access.js";
import { createFriendCards, type FriendResult } from "../src/cards.js";
import type { Rest } from "../src/discord-rest.js";
import type { PublishInvite } from "../src/invitation-cleanup.js";
import type { BotPorts, GameRequest } from "../src/live-types.js";
import { createWebBridge, type WebInvitation } from "../src/web-bridge.js";
import { dispatchWeb } from "../src/web-socket.js";

vi.mock("../src/config/authorization.js", () => ({
  botApplicationId: "10",
  authorization: {
    developerId: "59",
    guildId: "20",
    playerRoleIds: ["60"],
    managerRoleIds: [],
  },
}));
const signal = new AbortController().signal;
const teamId = "11111111-2222-4333-8444-000000000000";
const invite: WebInvitation = {
  actorId: "51",
  targetId: "52",
  delivery: "dm",
  guildId: "20",
  channelId: "31",
  parentId: "30",
  inviteId: "a".repeat(22),
  teamId,
  revision: "normal",
  interactionId: "91",
};
function setup(isolated?: "fh5" | "fh8") {
  const routes = ["x1", "fh5", "fh8"] as const;
  const recipients = new Map<string, string>();
  const state = {
    rules: {
      guildId: "20",
      allowedIds: ["31", "32", "33", "35"],
      textIds: ["30"],
      excludedIds: ["34"],
    } as AreaRules,
    revision: "normal",
    targetRole: true,
    threadMember: true,
    visible: true,
    blockChess: false,
    dm: true,
    fail: false,
    expire: false,
    change: false,
    target: "52",
    parent: "30",
    serverTeam: teamId,
    sentTeam: teamId,
    revokeAfterSend: false,
    host: "51",
    withdrawn: false,
  };
  const requests: GameRequest[] = [];
  const issued = new Set<string>();
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + 300;
  const lookup: Record<string, { guild_id: string; type: number; parent_id?: string }> = {
    "30": { guild_id: "20", type: 0 },
    "31": { guild_id: "20", type: 12, parent_id: "30" },
    "32": { guild_id: "20", type: 15 },
    "33": { guild_id: "20", type: 11, parent_id: "32" },
    "35": { guild_id: "21", type: 0 },
  };
  const calls: string[] = [];
  const rest: Rest = async (method, path, body) => {
    calls.push(`${method} ${path}`);
    const [, kind, id, action] = path.split("/");
    if (method === "GET" && kind === "channels" && id) {
      if (!action)
        return {
          id,
          name: `位置${id}`,
          ...lookup[id],
          ...(id === "31" ? { parent_id: state.parent } : {}),
        };
      if (action === "permissions") return { permissions: state.visible ? "1024" : "0" };
      if (action === "thread-members")
        return { id, user_id: state.threadMember ? path.split("/").at(-1) : "55" };
    }
    if (method === "GET" && path.startsWith("/guilds/20/members/")) {
      const actor = path.split("/").at(-1);
      return { user: { id: actor }, roles: actor !== "52" || state.targetRole ? ["60"] : [] };
    }
    if (method === "POST" && path === "/users/@me/channels") {
      expect(body).toEqual({ recipient_id: "52" });
      if (state.fail) throw Error("私信不可用");
      if (state.change) state.rules = { ...state.rules, excludedIds: ["31"] };
      return { type: 1, id: "40", recipients: [{ id: "52" }] };
    }
    throw Error("非预期调用");
  };
  const origin = "https://game.example.invalid";
  const ports: BotPorts<FriendResult> = {
    ...createFriendCards(isolated ? routes : ["x1"], origin),
    guildId: "20",
    applicationId: "10",
    origin,
    panelDirectory: resolve("memory"),
    allowsGuild,
    authorize: (entry) => authorize({ ...entry, areas: state.rules }),
    recruitAllowed: (id, parent, game) =>
      !(state.blockChess && game === "x1") &&
      areaAllowed(state.rules, parent ? [id, parent] : [id]),
    entryRevision: () => state.revision,
    game: {
      async request(req) {
        requests.push(req);
        if (req.op !== "inviteState") throw Error("禁止代办游戏操作");
        return {
          status: "ok",
          features: state.dm ? ["friends", "dm"] : ["friends"],
          online: 1,
          waiting: 1,
          playing: 0,
          teamId: state.serverTeam,
          game: isolated ?? "x1",
          ...(isolated ? { games: routes } : {}),
          capacity: isolated === "fh8" ? 8 : isolated === "fh5" ? 5 : 2,
          members: 1,
          expiresAt: state.expire ? now - 1 : expiresAt,
        };
      },
    },
    cards: {
      reference: () => undefined,
      async request(req) {
        if (
          req.op !== "sendInvite" ||
          req.actorId !== "51" ||
          req.guildId !== "20" ||
          req.channelId !== "31" ||
          req.parentId !== "30" ||
          req.revision !== state.revision ||
          (isolated
            ? !recipients.has(req.inviteRef) || req.game !== isolated
            : req.inviteRef !== invite.inviteId) ||
          issued.has(req.inviteRef)
        )
          return { kind: "unavailable" };
        issued.add(req.inviteRef);
        if (state.revokeAfterSend) state.targetRole = false;
        return {
          kind: "send",
          teamId: state.sentTeam,
          targetId: recipients.get(req.inviteRef) ?? state.target,
          expiresAt,
          summary: "中国象棋 · 免费私人房",
        };
      },
    },
  };
  const publish = vi.fn<PublishInvite>(async () => {});
  const update = vi.fn(
    async (
      _team: string,
      _entry: unknown,
      _nonce?: string,
      confirm?: (raw: unknown) => Promise<boolean>,
    ) =>
      !!confirm &&
      confirm(
        state.withdrawn
          ? { status: "no_room" }
          : {
              status: "ok",
              hostId: state.host,
              teamId,
              game: "x1",
              publicSlots: 1,
              recruitVersion: 8,
            },
      ),
  );
  const bridge = createWebBridge(ports, rest, {
    read: async () => state.rules,
    known: () => [
      { guildId: "20", channelId: "31", parentId: "30" },
      { guildId: "21", channelId: "39", parentId: "30" },
    ],
    publish,
    recruit: update,
  });
  return { bridge, state, calls, requests, publish, issued, update, expiresAt, recipients };
}
const source = { guildId: "20", channelId: "31", parentId: "30" };
const envelope = { source, actorId: "51", revision: "normal", game: "x1", teamId };
it("仅服务端已发招募可以补回关闭区，复查真实父级、成员资格与可见性，不恢复发起权", async () => {
  const f = setup();
  f.state.rules = { guildId: "20", allowedIds: [], excludedIds: ["30"] };
  const query = { guildId: "20", actorId: "52" };
  const existing = [{ channelId: "31", parentId: "30" }];
  const list = (areas: unknown) =>
    dispatchWeb(f.bridge, "20", "/areas", { ...query, existing: areas }, signal);
  expect(await list([])).toEqual({ ok: true, areas: [] });
  expect(await list(existing)).toMatchObject({ ok: true, areas: [{ id: "31", parentId: "30" }] });
  expect(await list([{ channelId: "31" }])).toEqual({ ok: true, areas: [] });
  expect(await list([{ channelId: "31", parentId: "32" }])).toEqual({ ok: true, areas: [] });
  expect(await list([{ ...existing[0], canView: true }])).toEqual({ ok: false });
  expect(await list(Array(33).fill(existing[0]))).toEqual({ ok: false });
  expect(await list(null)).toEqual({ ok: false });
  expect(await dispatchWeb(f.bridge, "20", "/proof", { actorId: "52", source }, signal)).toEqual({
    ok: false,
  });
  expect(
    await dispatchWeb(
      f.bridge,
      "20",
      "/recruit",
      { ...envelope, type: "recruit", recruitVersion: 8 },
      signal,
    ),
  ).toEqual({ ok: false });
  expect(f.update).not.toHaveBeenCalled();
  f.state.withdrawn = true;
  expect(
    await dispatchWeb(
      f.bridge,
      "20",
      "/recruit",
      { ...envelope, type: "withdraw", recruitVersion: 8 },
      signal,
    ),
  ).toEqual({ ok: true });
  for (const key of ["targetRole", "threadMember", "visible"] as const) {
    f.state[key] = false;
    expect(await list(existing)).toEqual({ ok: true, areas: [] });
    f.state[key] = true;
  }
});
function batch(expiresAt: number, via: string) {
  return {
    ...envelope,
    via,
    invitations: [{ targetId: "52", inviteId: invite.inviteId, expiresAt: expiresAt * 1000 }],
  };
}
it("网页只列自助开放的本帖，论坛普通授权不能代替帖主，关闭或排除立即拒绝新证明", async () => {
  const f = setup();
  const query = { actorId: "51", source: { guildId: "20", channelId: "33", parentId: "32" } };
  const proof = () => dispatchWeb(f.bridge, "20", "/proof", query, signal);
  const list = async () => (await f.bridge.getVisibleAreas("51", signal)).map((a) => a.id);
  const base = { guildId: "20", allowedIds: ["32"], excludedIds: [] };
  f.state.rules = base;
  expect(await list()).toEqual([]);
  expect(await proof()).toEqual({ ok: false });
  f.state.rules = { ...base, ownerIds: ["33"] };
  expect(await list()).toEqual(["33"]);
  expect(await proof()).toMatchObject({ ok: true, area: { id: "33" } });
  f.state.rules = { ...base, allowedIds: [], ownerIds: ["33"], excludedIds: ["32"] };
  expect(await list()).toEqual([]);
  expect(await proof()).toEqual({ ok: false });
  f.state.rules = base;
  expect(await proof()).toEqual({ ok: false });
});
it("本机列表和证明只返回区域，目标撤组、客户端自报身份字段和跨服位置拒绝", async () => {
  const f = setup();
  const list = await dispatchWeb(
    f.bridge,
    "20",
    "/areas",
    { guildId: "20", actorId: "51" },
    signal,
  );
  expect(list).toMatchObject({ ok: true, areas: expect.any(Array) });
  expect(JSON.stringify(list)).not.toMatch(/actorId|roleIds|ancestorIds|inviteId/);
  const query = { source, actorId: "51", targetId: "52" };
  expect(await dispatchWeb(f.bridge, "20", "/proof", query, signal)).toMatchObject({
    ok: true,
    area: { id: "31" },
  });
  f.state.targetRole = false;
  expect(await dispatchWeb(f.bridge, "20", "/proof", query, signal)).toEqual({ ok: false });
  f.calls.length = 0;
  for (const input of [
    { ...query, roleIds: ["60"] },
    { ...query, source: { ...source, guildId: "21" } },
    { ...query, actorId: 51 },
    { ...query, source: { ...source, canView: true } },
  ]) {
    expect(await dispatchWeb(f.bridge, "20", "/proof", input, signal)).toEqual({ ok: false });
  }
  expect(f.calls).toEqual([]);
});
it.each(["channel", "dm"])("显式 %s 走原邀请记录，秒毫秒不混用且不接受任意正文", async (via) => {
  const f = setup();
  const input = batch(f.expiresAt, via);
  for (const data of [
    batch(0, via),
    batch(f.expiresAt, "web"),
    { ...input, content: "自报" },
    { ...input, token: "不应接收" },
    { ...input, via: undefined },
  ]) {
    expect(await dispatchWeb(f.bridge, "20", "/invite", data, signal)).toEqual({ ok: false });
  }
  expect(f.calls).toEqual([]);
  expect(
    await dispatchWeb(
      f.bridge,
      "20",
      "/invite",
      {
        ...input,
        invitations: [{ ...input.invitations[0], expiresAt: f.expiresAt * 1000 + 1000 }],
      },
      signal,
    ),
  ).toEqual({ ok: false });
  expect(f.issued.size).toBe(0);
  expect(await dispatchWeb(f.bridge, "20", "/invite", input, signal)).toEqual({ ok: true });
  expect(f.publish).toHaveBeenCalledTimes(1);
  const args = f.publish.mock.calls[0];
  expect(args?.[1]).toBe(via === "dm" ? "40" : "31");
  expect(args?.[3]).toMatchObject({
    allowed_mentions: via === "dm" ? { parse: [] } : { parse: [], users: ["52"] },
  });
  expect(f.calls.filter((c) => c.startsWith("POST"))).toHaveLength(via === "dm" ? 1 : 0);
});
it.each(["fh5", "fh8"] as const)(
  "%s 仅隔离目录接受整批网页邀请，过量和六款入口不投递",
  async (game) => {
    const f = setup(game);
    const legacy = setup();
    const invitations = Array.from({ length: game === "fh5" ? 4 : 7 }, (_, i) => {
      const targetId = String(i + 52);
      const inviteId = String(i + 1).repeat(22);
      f.recipients.set(inviteId, targetId);
      return { targetId, inviteId, expiresAt: f.expiresAt * 1000 };
    });
    const data = { ...envelope, game, via: "channel", invitations };
    expect(await dispatchWeb(legacy.bridge, "20", "/invite", data, signal)).toEqual({ ok: false });
    expect(legacy.requests).toHaveLength(0);
    expect(
      await dispatchWeb(
        f.bridge,
        "20",
        "/invite",
        {
          ...data,
          invitations: [
            ...invitations,
            { targetId: "60", inviteId: "A".repeat(22), expiresAt: f.expiresAt * 1000 },
          ],
        },
        signal,
      ),
    ).toEqual({ ok: false });
    expect(f.requests).toHaveLength(0);
    expect(await dispatchWeb(f.bridge, "20", "/invite", data, signal)).toEqual({ ok: true });
    expect(f.issued.size).toBe(invitations.length);
    expect(f.publish).toHaveBeenCalledTimes(1);
    expect(f.publish.mock.calls[0]?.[3]).toMatchObject({
      allowed_mentions: { parse: [], users: invitations.map((v) => v.targetId) },
    });
  },
);
it("频道确认与真正提及之间失去目标玩家组不得发卡", async () => {
  const f = setup();
  f.state.revokeAfterSend = true;
  expect(
    await dispatchWeb(f.bridge, "20", "/invite", batch(f.expiresAt, "channel"), signal),
  ).toEqual({ ok: false });
  expect(f.publish).not.toHaveBeenCalled();
});
it("本机招募和撤回都必须携带有效版本，且按原值交给桥接层", async () => {
  const f = setup();
  const recruit = vi.spyOn(f.bridge, "recruit").mockResolvedValue(true);
  for (const type of ["recruit", "withdraw"] as const) {
    const input = { ...envelope, type };
    for (const patch of [
      {},
      { recruitVersion: 0 },
      { recruitVersion: Number.MAX_SAFE_INTEGER + 1 },
    ])
      expect(await dispatchWeb(f.bridge, "20", "/recruit", { ...input, ...patch }, signal)).toEqual(
        { ok: false },
      );
    const recruitVersion = type === "recruit" ? 1 : Number.MAX_SAFE_INTEGER;
    expect(
      await dispatchWeb(f.bridge, "20", "/recruit", { ...input, recruitVersion }, signal),
    ).toEqual({ ok: true });
  }
  const versions: number[] = recruit.mock.calls.map(([input]) => input.recruitVersion);
  expect(versions).toEqual([1, Number.MAX_SAFE_INTEGER]);
  expect(f.calls).toEqual([]);
});
it("招募必须由原房主显式请求，撤回不能携带首发 nonce", async () => {
  const f = setup();
  const act = (type: string, recruitVersion: unknown = 8) =>
    dispatchWeb(f.bridge, "20", "/recruit", { ...envelope, type, recruitVersion }, signal);
  for (const stale of [7, 9, 0, null, "8", 8.1]) {
    expect(await act("recruit", stale)).toEqual({ ok: false });
  }
  expect(
    await dispatchWeb(f.bridge, "20", "/recruit", { ...envelope, type: "recruit" }, signal),
  ).toEqual({ ok: false });
  expect(await act("join")).toEqual({ ok: false });
  f.state.host = "53";
  expect(await act("recruit")).toEqual({ ok: false });
  f.state.host = "51";
  expect(await act("recruit")).toEqual({ ok: true });
  expect(f.update.mock.calls.at(-1)?.[2]).toMatch(/^\d+$/);
  expect(await act("withdraw")).toEqual({ ok: false });
  f.state.withdrawn = true;
  expect(await act("withdraw")).toEqual({ ok: true });
  expect(f.update.mock.calls.at(-1)?.[2]).toBeUndefined();
  expect(f.publish).not.toHaveBeenCalled();
});
it("只列本人可用的直接位置和已知子区，论坛本身不作桌位，单次查询复用角色与父级", async () => {
  const f = setup();
  const areas = await f.bridge.getVisibleAreas("51", signal);
  expect(areas.map((a) => a.id).sort()).toEqual(["30", "31", "33"]);
  expect(areas.find((a) => a.id === "33")).toEqual({
    guildId: "20",
    id: "33",
    parentId: "32",
    kind: "post",
    name: "位置33",
  });
  expect(f.calls.filter((c) => c === "GET /guilds/20/members/51")).toHaveLength(1);
  expect(f.calls.filter((c) => c === "GET /channels/30")).toHaveLength(1);
  expect(f.calls.join(" ")).not.toMatch(/channels\/(34|39)|members\/52|POST/);
  expect(f.requests).toEqual([]);
  expect(f.publish).not.toHaveBeenCalled();
});
it("未登记、已排除、跨服或维护中的目标不启动成员查询；本人权限缺失、退组及私有线程错人拒绝", async () => {
  const f = setup();
  for (const id of ["34", "39", "99"])
    expect(await f.bridge.memberProof("51", id, signal)).toBeUndefined();
  expect(f.calls).toEqual([]);
  expect(await f.bridge.memberProof("51", "31", signal)).toEqual({
    guildId: "20",
    id: "31",
    parentId: "30",
    name: "位置31",
    kind: "thread",
  });
  f.state.threadMember = false;
  expect(await f.bridge.memberProof("51", "31", signal)).toBeUndefined();
  f.state.targetRole = false;
  expect(await f.bridge.memberProof("52", "30", signal)).toBeUndefined();
  f.state.visible = false;
  expect(await f.bridge.memberProof("51", "30", signal)).toBeUndefined();
  f.calls.length = 0;
  f.state.revision = "";
  expect(await f.bridge.getVisibleAreas("51", signal)).toEqual([]);
  expect(f.calls).toEqual([]);
});
it("同一邀请并发转发仍由原服务决定一次，私信使用原区域控件和原投递记录", async () => {
  const f = setup();
  const result = await Promise.all([
    f.bridge.forwardInvite(invite, signal),
    f.bridge.forwardInvite(invite, signal),
  ]);
  expect(result.sort()).toEqual(["sent", "unconfirmed"]);
  expect(f.calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /users/@me/channels"]);
  expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.publish).toHaveBeenCalledWith(
    { actorId: "51", guildId: "20", channelId: "31", parentId: "30" },
    "40",
    teamId,
    expect.objectContaining({ content: "<@52>", allowed_mentions: { parse: [] } }),
  );
  expect(JSON.stringify(f.publish.mock.calls)).toContain("og:dm:j:31:52:");
  expect(JSON.stringify(f.publish.mock.calls)).not.toMatch(/https:|locator=|roleIds|ancestorIds/);
  expect(
    f.requests.every((r) => r.op === "inviteState" && r.teamId === teamId && r.guildId === "20"),
  ).toBe(true);
});
it("拒绝公开发送、跨服、原位置变更和过期，拒绝时没有投递", async () => {
  const f = setup();
  for (const patch of [
    { guildId: "21" },
    { targetId: "51" },
    { revision: "old" },
    { delivery: "channel" },
    { inviteId: "x" },
  ]) {
    expect(await f.bridge.forwardInvite({ ...invite, ...patch } as WebInvitation, signal)).toBe(
      "denied",
    );
  }
  expect(f.calls).toEqual([]);
  f.state.parent = "32";
  expect(await f.bridge.forwardInvite(invite, signal)).toBe("denied");
  f.state.parent = "30";
  f.state.expire = true;
  expect(await f.bridge.forwardInvite(invite, signal)).toBe("denied");
  f.state.expire = false;
  f.state.serverTeam = teamId.replace("11111111", "22222222");
  expect(await f.bridge.forwardInvite(invite, signal)).toBe("denied");
  expect(f.issued.size).toBe(0);
  expect(f.publish).not.toHaveBeenCalled();
});
it.each(["targetRole", "threadMember", "dm"] as const)(
  "关闭 %s 时不消费邀请、不投递",
  async (key) => {
    const f = setup();
    f.state[key] = false;
    expect(await f.bridge.forwardInvite(invite, signal)).toBe("denied");
    expect(f.issued.size).toBe(0);
    expect(f.publish).not.toHaveBeenCalled();
  },
);
it.each([
  { fail: true },
  { change: true },
  { target: "53" },
  { sentTeam: teamId.replace("11111111", "22222222") },
])("私信不可达、发送前排除、队伍或收件人不符均不补发、不公开 %o", async (patch) => {
  const f = setup();
  Object.assign(f.state, patch);
  expect(await f.bridge.forwardInvite(invite, signal)).toBe("unconfirmed");
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.calls.filter((c) => c.startsWith("POST") && c !== "POST /users/@me/channels")).toEqual(
    [],
  );
});

it("已有面板或父频道普通授权不让新子区自动出现在网页，保留父频道入口", async () => {
  const f = setup();
  f.state.rules = { guildId: "20", allowedIds: ["30"], excludedIds: [] };
  expect((await f.bridge.getVisibleAreas("51", signal)).map((a) => a.id)).toEqual(["30"]);
  expect(await f.bridge.memberProof("51", "31", signal)).toBeUndefined();
  expect(f.publish).not.toHaveBeenCalled();
});

it("区域仍有其他桌游时，对已禁止的游戏拒绝网页新招募及邀请，允许撤回原招募", async () => {
  const f = setup();
  f.state.blockChess = true;
  expect(await f.bridge.memberProof("51", "31", signal)).toMatchObject({ id: "31" });
  const act = (type: string) =>
    dispatchWeb(f.bridge, "20", "/recruit", { ...envelope, type, recruitVersion: 8 }, signal);
  expect(await act("recruit")).toEqual({ ok: false });
  expect(await f.bridge.forwardInvite(invite, signal)).toBe("denied");
  expect(
    await dispatchWeb(f.bridge, "20", "/invite", batch(f.expiresAt, "channel"), signal),
  ).toEqual({ ok: false });
  f.state.withdrawn = true;
  expect(await act("withdraw")).toEqual({ ok: true });
  expect(f.publish).not.toHaveBeenCalled();
});

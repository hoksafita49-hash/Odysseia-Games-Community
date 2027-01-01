// 合成 Gateway 与 Discord REST。只接测试服、本轮成员和内存消息，所有未知请求均拒绝。
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFriendCards, friendGames, privateInvitation } from "../apps/bot/dist/cards.js";
import { MessageNotFound } from "../apps/bot/dist/discord-rest.js";
import { liveInteractions, payload } from "../apps/bot/dist/live-interactions.js";
import { panelBinding } from "../apps/bot/dist/panel-binding.js";
import { friendEntry } from "../apps/server/dist/friend-entry.js";
import { entryMemory } from "../apps/server/test/entry-memory.ts";
import { fixtureGuildId as guildId, need } from "../tests/free-v2-01/fixture-four.mjs";

const origin = "https://game.invalid";
const app = "7800000000000001";
const channelId = "7800000000000002";
const otherChannel = "7800000000000003";
const allowed = (id, parent) => !parent && (id === channelId || id === otherChannel);
const cards = createFriendCards(friendGames, origin);
const actions = (card) => (card.components ?? []).flatMap((row) => row.components);
const links = (card) => actions(card).filter((item) => item.url);
const has = (card, label) => actions(card).some((item) => item.label === label);
const privateReply = (card) => card.flags === 64 && !card.allowed_mentions.parse.length;
export const identities = (plan) => plan.identities.map((p) => p.id);

// 模拟原进程间通道。重启仅继承短期存储和合成账户映射，房间目录由新实例重建。
export function friendService() {
  let store, request;
  let sequence = 1000;
  const serial = () => String(++sequence);
  const friend = (_auth, account) => {
    need(process.env.NODE_ENV === "test" && typeof account === "function", "缺少隔离账号映射");
    store ??= entryMemory(Date.now, account);
    const entry = friendEntry({ origin, guildId, allowed, store });
    return {
      entry,
      async listen(index) {
        need(!request, "旧入口没有停用");
        request = (input) => entry.request(input, index);
        return async () => {
          request = undefined;
        };
      },
    };
  };
  const dispatch = (actorId, op, data = {}) =>
    request({ guildId, channelId, actorId, op, interactionId: serial(), ...data });
  return {
    friend,
    dispatch,
    serial,
    request: (input) => request(input),
    checkClosed: () => need(!request, "结束后回收入口"),
  };
}

function locatorOf(card) {
  const buttons = links(card);
  need(
    privateReply(card) && buttons.length === 1 && buttons[0].label === "进入游戏",
    "个人入口数量",
  );
  const url = new URL(buttons[0].url);
  need(
    url.origin === origin &&
      url.pathname === "/invite" &&
      !url.username &&
      !url.password &&
      !url.search &&
      /^#locator=[\w-]{43}$/.test(url.hash),
    "个人入口与回调站点不一致",
  );
  return url.hash.slice("#locator=".length);
}

// 测试侧沿用 friendPorts 的卡片决定，省去线上配置及进程间 HTTP，不导入真实凭据。
function cardPort(request) {
  return {
    reference: (r) => (r.status === "invited" ? r.inviteId : undefined),
    async request({ inviteRef, messageId: _message, ...entry }) {
      const result = await request({ ...entry, inviteId: inviteRef });
      if (entry.op === "join") return { kind: "join", result };
      if (result.status !== "ok") return { kind: "unavailable" };
      if (entry.op === "decline") return { kind: "declined", teamId: result.teamId };
      const summary = privateInvitation(result);
      need(summary && result.targetId && result.expiresAt, "缺少邀请摘要");
      return {
        kind: "send",
        summary,
        targetId: result.targetId,
        expiresAt: result.expiresAt,
        ...(result.teamId ? { teamId: result.teamId } : {}),
      };
    },
  };
}

export async function withTeamBot(lab, service, run) {
  need(process.env.NODE_ENV === "test" && lab.viaDiscord, "仅限隔离合成身份");
  const { serial, dispatch } = service;
  const members = new Set(lab.plans.flatMap(identities));
  const state = await dispatch([...members][0], "panel");
  const home = cards.render({ op: "publish" }, state);
  const menu = actions(home).find((item) => item.type === 3);
  need(
    state.status === "ok" &&
      state.games?.length === lab.plans.length &&
      [4, 6].includes(lab.plans.length) &&
      menu?.options.length === 6 &&
      lab.plans.every(
        (plan) =>
          state.games.includes(plan.game) && menu.options.some((item) => item.value === plan.game),
      ) &&
      ["fuse", "fog"]
        .filter((id) => !state.games.includes(id))
        .every((id) =>
          menu.options.some(
            (item) => item.value === `preview:${id}` && item.label.endsWith("开发中"),
          ),
        ) &&
      ["friends", "public", "mixed", "browse", "recruit"].every((key) =>
        state.features?.includes(key),
      ),
    "菜单或组队能力与实际装配不一致",
  );

  const messages = new Map(),
    interactions = new Map(),
    linkOwners = new Map();
  const tasks = [];
  const stats = { clicks: 0, reads: 0, invites: 0, recruits: 0, recruitClicks: 0 };
  const stop = new AbortController();
  const temp = await mkdtempDisposable(join(tmpdir(), "odysseia-team-test-"));
  const member = (id) => ({ user: { id }, roles: ["202"], permissions: "1024" });
  async function rest(method, path, body) {
    const pathFor = `/channels/${channelId}/messages`;
    const id = path.split("/").at(-1);
    if (path === `${pathFor}/${id}` && /^\d+$/.test(id)) {
      if (!messages.has(id)) throw new MessageNotFound();
      if (method === "GET") return structuredClone(messages.get(id));
      if (method === "DELETE") {
        messages.delete(id);
        return {};
      }
    }
    if (method === "GET") {
      stats.reads++;
      const actor = path.split("/").at(-1);
      need(members.has(actor), "非本轮成员");
      if (path === `/guilds/${guildId}/members/${actor}`) return member(actor);
      if (path === `/channels/${channelId}/permissions/member/${actor}`)
        return { permissions: "1024" };
    }
    const callback = /^\/interactions\/(\d+)\/case(\d+)\/callback$/.exec(path);
    if (method === "POST" && callback && callback[1] === callback[2]) {
      const call = interactions.get(callback[1]);
      need(call && !call.ack, "交互回执重复");
      call.ack = body.type;
      need(
        (body.type === 5 && body.data?.flags === 64) ||
          (body.type === 6 &&
            call.message.flags === 64 &&
            call.message.interaction_metadata?.user?.id === call.actor),
        "仅本人可收私密卡或原位编辑",
      );
      return {};
    }
    const edit = /^\/webhooks\/(\d+)\/case(\d+)\/messages\/@original$/.exec(path);
    if (method === "PATCH" && edit?.[1] === app) {
      const call = interactions.get(edit[2]);
      need(call?.ack && !body.allowed_mentions.parse.length, "个人卡片只能私密回复");
      const urls = links(body);
      need(
        urls.length < 2 && urls.every((item) => linkOwners.get(item.url)?.has(call.actor)),
        "卡片带出其他人的入口",
      );
      call.card ??=
        call.ack === 6
          ? call.message
          : {
              id: serial(),
              channel_id: channelId,
              author: { id: app },
              flags: 64,
              interaction_metadata: { user: { id: call.actor } },
            };
      Object.assign(call.card, body);
      return call.card;
    }
    if (
      (method === "POST" && path === pathFor) ||
      (method === "PATCH" && path === `${pathFor}/${id}` && messages.has(id))
    ) {
      need(
        !body.flags && !/locator=|https?:/.test(JSON.stringify(body)),
        "公开消息不得携带个人入口",
      );
      const post = method === "POST";
      const message = post
        ? { id: serial(), channel_id: channelId, author: { id: app }, flags: 0 }
        : messages.get(id);
      if (post) {
        need(body.enforce_nonce === true && body.nonce, "首发缺少去重标志");
        if (has(body, "接受邀请")) stats.invites++;
        if (has(body, "加入游戏")) stats.recruits++;
      }
      Object.assign(message, body);
      messages.set(message.id, message);
      return message;
    }
    throw Error("拒绝未知的合成 Discord 请求");
  }
  async function request(input) {
    need(
      input.guildId === guildId &&
        input.channelId === channelId &&
        (members.has(input.actorId) ||
          (input.actorId === app && ["recruitState", "inviteState"].includes(input.op))) &&
        !["token", "roles", "proof", "locator", "messageId"].some((field) => field in input),
      "交互与房间业务应隔离",
    );
    if (input.op === "publicJoin") {
      need(state.games.includes(input.game), "公开加入须指定所见玩法");
      if (input.recruitVersion !== undefined) {
        need(
          Number.isSafeInteger(input.recruitVersion) && input.recruitVersion > 0,
          "招募代次无效",
        );
        stats.recruitClicks++;
      }
    }
    const response = await service.request(input);
    if (response.link) {
      if (input.op === "watch") {
        const { watchEntry } = await import("../apps/bot/dist/watch.js");
        need(
          lab.plans.length === 6 &&
            state.features.includes("watch") &&
            watchEntry(input, response, state.games, origin)?.link === response.link &&
            cards.privateLink(response) === response.link,
          "观战只允许六款装配中与本人选择相符的独立入口",
        );
      } else {
        need(
          cards.privateLink(response) === response.link &&
            response.team?.memberIds.includes(input.actorId),
          "入口只交给队内本人",
        );
      }
      const owners = linkOwners.get(response.link) ?? new Set();
      linkOwners.set(response.link, owners);
      owners.add(input.actorId);
      need(response.link === `${origin}/` || owners.size === 1, "个人链接跨账号");
    }
    return response;
  }
  const drain = async () => {
    while (tasks.length) await Promise.all(tasks.splice(0));
  };
  try {
    const route = liveInteractions(
      {
        ...cards,
        guildId,
        applicationId: app,
        origin,
        panelDirectory: temp.path,
        allowsGuild: (id) => id === guildId,
        recruitAllowed: allowed,
        authorize: (entry) =>
          entry.guildId === guildId &&
          entry.channelId === channelId &&
          members.has(entry.actorId) &&
          entry.roleIds.includes("202") &&
          entry.proof.actorId === entry.actorId &&
          entry.proof.canView,
        game: { request },
        cards: cardPort(request),
      },
      rest,
      new Map(),
      stop.signal,
      (task) => tasks.push(task),
    );
    // 实际的绑定文件仅在本次临时目录内，内容只含合成消息号。
    await panelBinding(temp.path, app, guildId, rest).publish(
      channelId,
      serial(),
      payload(home, origin),
    );
    const panel = [...messages.values()][0];
    const initial = JSON.stringify(panel);

    async function press(actor, message, control, values, repeat = false) {
      const item = actions(message).find((item) => item.type === control || item.label === control);
      need(
        item?.custom_id && !item.disabled && members.has(actor),
        `缺少合成玩家可用控件 · ${control}`,
      );
      const id = serial();
      const call = { actor, message };
      interactions.set(id, call);
      const resolved =
        item.type === 5
          ? {
              users: Object.fromEntries(values.map((v) => [v, { id: v }])),
              members: Object.fromEntries(values.map((v) => [v, member(v)])),
            }
          : undefined;
      const event = {
        application_id: app,
        guild_id: guildId,
        channel_id: channelId,
        channel: { id: channelId, type: 0 },
        id,
        token: `case${id}`,
        type: 3,
        member: member(actor),
        message: structuredClone(message),
        data: {
          custom_id: item.custom_id,
          component_type: item.type,
          ...(values ? { values } : {}),
          ...(resolved ? { resolved } : {}),
        },
      };
      stats.clicks++;
      await route(event);
      if (repeat) await route(event);
      await drain();
      need(call.card && privateReply(call.card), `缺少本人回执 · ${control}`);
      need(JSON.stringify(panel) === initial, "私下操作改变了常驻面板");
      return call.card;
    }
    const result = await run({ panel, messages, press, dispatch, stats });
    await drain();
    return result;
  } finally {
    stop.abort();
    try {
      await drain();
    } finally {
      await temp.remove();
    }
  }
}

export { actions, has, links, locatorOf, otherChannel };

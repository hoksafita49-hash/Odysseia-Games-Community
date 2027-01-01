import { expect, it } from "vitest";
import {
  createFriendCards,
  type FriendResult,
  privateInvitation,
  friendGames as publicGames,
} from "../src/cards.js";
import type { Intent } from "../src/live-types.js";
import { panelBinding } from "../src/panel-binding.js";
import { recruitmentCard } from "../src/recruitment.js";
import { batchCard, cardAction } from "../src/target-card.js";

const friendGames = [...publicGames, "fh5", "fh8"] as const;
const origin = "https://play.example.invalid";
const cards = createFriendCards(friendGames, origin);
const six = ["x1", "d1", "m1", "m2", "fuse", "fog"] as const;
const state = {
  status: "ok",
  online: 2,
  waiting: 1,
  playing: 0,
  features: ["friends", "public", "mixed", "recruit", "browse", "switch", "watch", "dm"],
} as const;
const open = { ...state, games: [...six, "fh5", "fh8"] } as const;
const teamId = "11111111-2222-4333-8444-000000000000";
const other = "11111111-2222-4333-8444-000000000001";
const link = `${origin}/invite#locator=${"x".repeat(43)}`;
const fixtures = [
  ["fh5", 5],
  ["fh8", 8],
] as const;
type View = ReturnType<typeof cards.render>;
const controls = (c: View) => c.components.flatMap((r) => r.components);
function press(c: View, label: string, value?: string): Intent {
  const button = controls(c).find((i) =>
    i.type === 2 ? i.label === label : i.type === 3 && i.custom_id === label,
  );
  if (!button || !("custom_id" in button)) throw Error(`缺少控件 ${label}`);
  expect(button.custom_id.length).toBeLessThanOrEqual(100);
  const intent = cards.decode({
    component_type: button.type,
    custom_id: button.custom_id,
    ...(value ? { values: [value] } : {}),
  });
  if (!intent) throw Error(`无法解析 ${label}`);
  return intent;
}
function menu(c: View) {
  const selector = controls(c).find((i) => i.type === 3);
  if (!selector) throw Error("缺少游戏菜单");
  const entries = selector.options.filter((o) => o.label.includes("烽火三国"));
  expect(entries).toHaveLength(1);
  return press(c, selector.custom_id, entries[0]?.value);
}

it("旧目录、半开与缺目录都不新增入口或泄露私密回执", () => {
  expect(publicGames).toEqual(six);
  const legacy = createFriendCards(publicGames, origin);
  expect(JSON.stringify(legacy.render({ op: "panel" }, open))).not.toMatch(/烽火三国|fh[58]/);
  for (const [game, capacity] of fixtures) {
    expect(legacy.privateLink({ ...open, game, capacity, members: 1, link })).toBeUndefined();
    expect(legacy.decode({ component_type: 2, custom_id: `og:p:game:${game}` })).toBeUndefined();
  }
  for (const games of [undefined, six, [...six, "fh5"] as const, [...six, "fh8"] as const]) {
    const result = { ...state, ...(games ? { games } : {}) };
    for (const op of ["publish", "panel", "create", "help"]) {
      const view = cards.render({ op }, result);
      expect(view).toEqual(legacy.render({ op }, result));
      expect(JSON.stringify(view)).not.toMatch(/烽火三国|fh[58]/);
    }
    for (const [game, capacity] of fixtures) {
      const data = { ...result, game, capacity, members: 1, link };
      expect(cards.privateLink(data)).toBeUndefined();
      expect(privateInvitation(data)).toBeUndefined();
      expect(JSON.stringify(cards.render({ op: "game", game }, data))).not.toMatch(
        /烽火三国|fh[58]|locator/,
      );
      expect(
        JSON.stringify(
          cards.render(
            { op: "browse" },
            {
              ...result,
              page: 1,
              pages: 1,
              rooms: [
                {
                  game,
                  teamId,
                  mode: "public",
                  hostId: "51",
                  members: 1,
                  capacity,
                  publicSlots: 1,
                },
              ],
            },
          ),
        ),
      ).not.toMatch(/烽火三国|fh[58]/);
    }
  }
});
it.each(fixtures)(
  "%s 同一入口先选人数，创建、规则、选人、浏览与快速加入均携带原规格",
  (game, capacity) => {
    const first = menu(cards.render({ op: "publish" }, open));
    expect(first.game).toBeUndefined();
    const choose = cards.render(first, open);
    expect(choose.flags).toBe(64);
    const selected = press(choose, `${capacity} 人`);
    expect(selected).toEqual({ op: "game", game });
    const view = cards.render(selected, { ...open, game });
    expect(press(view, "创建房间")).toEqual({ op: "create", game });
    expect(press(view, "快速加入")).toEqual({ op: "quick", game });
    expect(press(view, "浏览房间")).toEqual({ op: "browse", game, page: 1 });
    const rules = cards.render(press(view, "游戏规则"), { ...open, game });
    expect(rules.embeds[0]?.description).toContain(capacity === 5 ? "2 名反贼" : "4 名反贼");
    const friends = press(view, "和好友玩");
    const pick = cards.render(friends, { ...open, game, remaining: capacity - 1 }, "51");
    expect(controls(pick)[0]).toMatchObject({ type: 5, max_values: capacity - 1 });
    expect(
      cards.decode({
        component_type: 5,
        custom_id: `og:p:pick:${game}:`,
        values: Array.from({ length: capacity }, (_, i) => String(52 + i)),
      }),
    ).toBeUndefined();
    expect(
      controls(cards.render(friends, { ...open, game, remaining: 2, teamId }, "51"))[0],
    ).toMatchObject({ type: 5, max_values: 2 });
    const conflict = cards.render(
      friends,
      { ...open, game, members: capacity - 1, remaining: 2, teamId },
      "51",
    );
    expect(controls(conflict).some((item) => item.type === 5)).toBe(false);
  },
);
it.each(fixtures)(
  "%s 招募和规则同规格，满员或停止开放后不能加入，不展示个人链接",
  (game, capacity) => {
    const offer = {
      ...open,
      game,
      capacity,
      teamId,
      hostId: "51",
      members: 1,
      publicSlots: 1,
      recruitUntil: 2_000_000_000,
      recruitVersion: 9,
      link,
    };
    const card = recruitmentCard(offer, friendGames, teamId);
    expect(card?.join).toBe(`og:r:join:${teamId}:${game}:9`);
    expect(card?.body.embeds[0]?.title).toContain(`烽火三国 · ${capacity} 人`);
    expect(JSON.stringify(card?.body)).toContain(`og:r:rules:${teamId}:${game}`);
    expect(JSON.stringify(card?.body)).not.toContain("locator");
    expect(recruitmentCard({ ...offer, publicSlots: 0 }, friendGames, teamId)?.join).toBe("");
    expect(recruitmentCard({ ...offer, games: [game] }, friendGames, teamId)).toBeUndefined();
    expect(
      recruitmentCard({ ...offer, capacity: capacity === 8 ? 5 : 8 }, friendGames, teamId),
    ).toBeUndefined();
    expect(
      privateInvitation({ ...offer, mode: "mixed", publicSlots: capacity - 1 }),
    ).toBeUndefined();
  },
);
it.each(fixtures)("%s 招募、筛选和换桌绑定规格，混合名额与锁房分开", (game, capacity) => {
  const pick = menu(cards.render({ op: "panel", view: "recruit" }, open));
  expect(press(cards.render(pick, open), `${capacity} 人`)).toEqual({
    op: "create",
    game,
    recruit: true,
  });
  const row = {
    teamId,
    game,
    capacity,
    members: 2,
    mode: "mixed",
    publicSlots: 1,
    hostId: "51",
  } as const;
  const data = { ...open, page: 1, pages: 1, rooms: [row, { ...row, capacity: 6, teamId: other }] };
  const filter = menu(cards.render({ op: "browse" }, data));
  const browse = press(cards.render(filter, open), `${capacity} 人`);
  expect(browse).toEqual({ op: "browse", game, page: 1 });
  const view = cards.render(browse, data);
  expect(JSON.stringify(view)).not.toContain(other);
  const next = press(view, "加入 1");
  expect(next).toEqual({ op: "publicJoin", teamId, page: 1, game });
  const switchResult = {
    ...open,
    game,
    teamId,
    switchFrom: other,
    status: "confirm_switch",
  } as const;
  const dialog = cards.render(next, switchResult);
  expect(dialog.embeds[0]?.description).toContain(`${capacity} 人`);
  expect(press(dialog, "确认换桌")).toEqual({ ...next, switchFrom: other });
  const inviteId = "i".repeat(22);
  const confirm = cards.render({ op: "join" }, { ...switchResult, inviteId });
  expect(press(confirm, "确认换桌")).toEqual({
    op: "join",
    game,
    teamId,
    switchFrom: other,
    inviteId,
  });
  expect(
    JSON.stringify(cards.render(next, { ...switchResult, game: capacity === 5 ? "fh8" : "fh5" })),
  ).not.toContain("确认换桌");
  const team = {
    id: teamId,
    hostId: "51",
    revision: 1,
    memberIds: ["51", "52"],
    pending: [{ id: "53", expiresAt: Math.floor(Date.now() / 1000) + 60 }],
    mode: "mixed",
    publicSlots: capacity - 3,
  } as const;
  const reply = {
    ...open,
    game,
    teamId,
    capacity,
    members: 2,
    team,
    remaining: capacity - 3,
    link,
  };
  const room = cards.render({ op: "mine" }, reply, "51");
  expect(press(room, "刷新")).toEqual({ op: "team", teamId, game });
  expect(room.embeds[0]?.description).toContain(`公开空位 ${capacity - 3}`);
  expect(privateInvitation({ ...reply, mode: "mixed", publicSlots: capacity - 3 })).toContain(
    `公开空位 ${capacity - 3}`,
  );
  const more = cards.render(press(room, "更多"), reply, "51");
  expect(press(more, "锁定房间")).toEqual({ op: "lock", game, teamId });
  const locked = cards.render(
    { op: "team", teamId },
    { ...reply, team: { ...team, locked: true, publicSlots: 0 } },
    "51",
  );
  expect(JSON.stringify(locked)).not.toMatch(/公开招人|公开空位/);
  expect(press(locked, "邀请好友")).toEqual({ op: "friends", game, teamId });
});

it.each(fixtures)("%s 满员未准备、进行中回桌、结算再开，各状态不混席", (game, capacity) => {
  const memberIds = Array.from({ length: capacity }, (_, i) => String(51 + i));
  const team = {
    id: teamId,
    hostId: "51",
    memberIds,
    pending: [],
    revision: 2,
    seats: memberIds.map((id) => ({ id, status: "reserved" as const })),
  };
  const result = { ...open, game, teamId, members: capacity, capacity, team, link };
  const full = cards.render({ op: "mine" }, result, "51");
  expect(full.embeds[0]?.description).toContain(`${capacity}/${capacity} 人`);
  expect(full.embeds[0]?.description).toContain("准备");
  expect(JSON.stringify(full)).not.toMatch(/已开局|邀请好友|公开招人/);
  const active = cards.render(
    { op: "team", teamId },
    { ...result, team: { ...team, playing: true } },
    "52",
  );
  expect(active.embeds[0]?.description).toContain("返回原桌");
  expect(controls(active)[0]).toMatchObject({ url: link });
  const end = cards.render(
    { op: "mine" },
    { ...result, team: { ...team, playing: true, finished: true } },
    "51",
  );
  expect(end.embeds[0]?.description).toContain("再来一局");
  const mismatch: FriendResult = { ...result, capacity: capacity === 8 ? 5 : 8 };
  expect(JSON.stringify(cards.render({ op: "mine" }, mismatch, "51"))).not.toMatch(/locator|<@/);
  expect(cards.privateLink(mismatch)).toBeUndefined();
});

it.each(fixtures)("%s 观战人数和邀请留位不能借用另一规格", (game, capacity) => {
  const row = { teamId, game, count: capacity, ref: "k".repeat(22) };
  const data = { ...open, page: 1, pages: 1, spectating: [row] };
  const filter = menu(cards.render({ op: "watchList" }, data, "51"));
  const intent = press(cards.render(filter, open, "51"), `${capacity} 人`);
  expect(intent).toEqual({ op: "watchList", game, page: 1 });
  const list = cards.render(intent, data, "51");
  expect(press(list, "观战 1")).toMatchObject({ op: "watch", game, teamId });
  for (const reply of [
    { ...data, games: [game] },
    { ...data, spectating: [{ ...row, count: capacity === 8 ? 5 : 8 }] },
  ]) {
    expect(JSON.stringify(cards.render(intent, reply, "51"))).not.toContain("观战 1");
  }
  const host = { ...open, game, capacity, members: 1, teamId, link };
  const pending = Array.from({ length: capacity - 1 }, (_, i) => ({
    id: String(52 + i),
    inviteId: String(i + 1).repeat(22),
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  }));
  const team = {
    id: teamId,
    revision: 3,
    hostId: "51",
    memberIds: ["51"],
    pending,
    mode: "mixed",
    publicSlots: 0,
  } as const;
  const result = { ...host, team, remaining: 0 };
  const room = cards.render({ op: "mine" }, result, "51");
  expect(JSON.stringify(room)).not.toMatch(/邀请好友|公开招人|人员已齐/);
  const more = cards.render(press(room, "更多"), result, "51");
  const last = pending.at(-1)?.inviteId;
  expect(press(more, `og:p:cancel:${teamId}:${game}`, last)).toEqual({
    op: "cancelInvite",
    game,
    teamId,
    inviteId: last,
  });
  const wrong = cards.render(
    { op: "mine" },
    { ...result, team: { ...team, publicSlots: 1 } },
    "51",
  );
  expect(JSON.stringify(wrong)).not.toMatch(/locator|公开空位 1/);
});

it.each([5, 6, 7])("同一频道卡为 %i 人保留各自独立的接受与拒绝引用，缺少另一按钮时拒绝", (n) => {
  const invites = Array.from({ length: n }, (_, i) => ({
    targetId: String(52 + i),
    inviteRef: String(1 + i).repeat(22),
    summary: "烽火三国 · 8 人",
    expiresAt: 2_000_000_000,
  }));
  const card = batchCard(invites, "51", "100");
  const raw = { ...card, id: "40", author: { id: "10" }, channel_id: "30" };
  const buttons = card.components[0]?.components;
  expect(buttons).toHaveLength(2);
  for (const button of buttons ?? []) {
    expect(button.custom_id.length).toBeLessThanOrEqual(100);
    const input = { custom_id: button.custom_id, component_type: 2 as const };
    for (const invite of invites)
      expect(cardAction(input, raw, "10", "30", invite.targetId)).toEqual({
        op: button.style === 1 ? "join" : "decline",
        messageId: "40",
        inviteRef: invite.inviteRef,
      });
    expect(cardAction(input, { ...raw, components: [] }, "10", "30", "52")).toBeNull();
    expect(cardAction(input, raw, "10", "30", "99")).toBeNull();
  }
});
it("七人私信绑定允许第七张的序号，拒绝第八张，不写盘", () => {
  const bind = (index: number) =>
    panelBinding(
      "memory",
      "10",
      "20",
      async () => {
        throw Error();
      },
      undefined,
      { teamId, invitation: { source: "30", nonce: `100-${index}` } },
    );
  expect(() => bind(6)).not.toThrow();
  expect(() => bind(7)).toThrow();
});

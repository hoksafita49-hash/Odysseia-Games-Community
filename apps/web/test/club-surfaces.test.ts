import type { WebLobbySeat, WebLobbyState } from "@odysseia/core/web-lobby";
import { expect, it, vi } from "vitest";
import { createRenderer, createSSRApp, h, nextTick, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import ClubLobby from "../src/ClubLobby.vue";
import ClubTeam from "../src/ClubTeam.vue";
import { clubLobby } from "../src/club-lobby.js";
import { lobbyView } from "../src/club-view.js";
import FenghuoCatalog from "../src/fenghuo/FenghuoCatalog.vue";
import { type FreeRoom, fenghuoCatalogKey, fenghuoCoverKey } from "../src/free-room.js";
import { freeGames } from "../src/free-rooms.js";
import type { LobbyState } from "../src/lobby/lobby.js";
import type { SocialFeed } from "../src/social/contract.js";
import SocialDrawer from "../src/social/SocialDrawer.vue";

const counts = { online: 24, waiting: 4, playing: 7, available: 2, watching: 1 };
const areas = [
  { id: "east", name: "东区", guild: "甲服" },
  { id: "west", name: "西区", guild: "乙服" },
];
const state: WebLobbyState = {
  scope: "不可展示的范围",
  now: 1000,
  games: freeGames.map(({ id, seats }) => ({
    game: id.toLowerCase() as WebLobbySeat["game"],
    capacity: typeof seats === "number" ? seats : 5,
    ...counts,
  })),
  counts,
  page: 1,
  pages: 3,
  rooms: [
    {
      roomId: "公开桌键",
      game: "x1",
      owner: "公开房主",
      mode: "mixed",
      members: 1,
      capacity: 2,
      publicSlots: 1,
    },
    {
      roomId: "隐藏桌键",
      game: "x1",
      owner: "隐身房主",
      mode: "friends",
      members: 1,
      capacity: 2,
      publicSlots: 0,
    },
  ],
  spectating: [{ roomId: "观战桌键", game: "x1", count: 2, watchId: "观战私用句柄" }],
  seat: null,
  via: ["web"],
  canRecruit: false,
  inbox: [],
};
const seat: WebLobbySeat = {
  roomId: "本人桌",
  game: "fuse",
  owner: "玩家",
  mode: "friends",
  members: 2,
  capacity: 5,
  publicSlots: 0,
  host: true,
  locked: false,
  reserved: false,
  watchable: false,
  enabled: true,
  phase: "waiting",
  revision: 3,
  seats: [
    { id: "本人键", name: "玩家", self: true, host: true, status: "online" },
    { id: "好友键", name: "好友", self: false, host: false, status: "online" },
  ],
};
const room = {
  roomId: "本人桌",
  game: "fuse",
  gameId: null,
  socialEnabled: true,
  phase: "waiting",
  host: 0,
  self: 0,
  mode: "free",
  timing: "标准",
  epoch: 1,
  version: 3,
  readyEpoch: 1,
  locator: null,
  members: [
    { seat: 0, displayName: "玩家", online: true, ready: false, reconnectUntil: null },
    { seat: 1, displayName: "好友", online: true, ready: false, reconnectUntil: null },
  ],
} as const satisfies FreeRoom;
function clientFor(data: WebLobbyState | null) {
  const client = clubLobby({ room: () => null, watching: () => false, sync: () => {} });
  client.areas.value = areas;
  client.selected.value = data ? "east" : "";
  client.enabled.value = true;
  client.state.value = data;
  client.now.value = data?.now ?? 0;
  return client;
}
function renderLobby(data: WebLobbyState | null, model?: LobbyState) {
  const client = clientFor(data);
  return renderToString(
    createSSRApp({
      render: () =>
        h(ClubLobby, {
          client,
          user: { displayName: "测试用户", avatarUrl: null },
          muted: true,
          pending: false,
          offline: false,
          error: "",
          ...(model ? { state: model } : {}),
        }),
    }),
  );
}
it("无已选证明只列允许的服区，有证明后按服务端统计展示六款与原席", async () => {
  const picker = await renderLobby(null);
  for (const key of ["选择游戏区域", "甲服", "乙服", "东区", "西区"]) expect(picker).toContain(key);
  expect(picker).not.toContain("快速加入");
  const html = await renderLobby({ ...state, seat: { ...seat, host: false, reserved: true } });
  for (const { name } of freeGames) expect(html).toContain(name);
  for (const text of [
    "测试用户",
    "返回房间",
    "退出队伍",
    "快速加入",
    "和好友玩",
    "创建房间",
    "在线 24",
    "对局中 7",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("不可展示的范围");
  expect(html).not.toContain("隐身房主");
});
it.each(["fh5", "fh8"] as const)(
  "仅七款大厅展示获准的 %s 桌型、封面及图鉴入口",
  async (selected) => {
    expect(await renderLobby(state)).not.toContain("烽火三国");
    const client = clientFor({
      ...state,
      games: [
        ...state.games,
        { game: "fh5", capacity: 5, ...counts },
        { game: "fh8", capacity: 8, ...counts },
      ],
    });
    const app = createSSRApp(ClubLobby, {
      client,
      user: { displayName: "测试用户", avatarUrl: null },
      muted: true,
      pending: false,
      offline: false,
      error: "",
      state: {
        region: "east",
        view: "games",
        selected,
        game: "all",
        filter: "all",
        page: 1,
        gamesTop: 0,
        roomsTop: 0,
      },
    });
    app.provide(fenghuoCoverKey, "/cover.webp");
    app.provide(fenghuoCatalogKey, FenghuoCatalog);
    const html = await renderToString(app);
    for (const name of [
      "烽火三国 · 5人",
      "烽火三国 · 8人",
      "图鉴与规则",
      "创建房间",
      selected === "fh5" ? "5人操作" : "8人操作",
    ])
      expect(html).toContain(name);
    expect(html.match(/src="\/cover\.webp"/g)).toHaveLength(2);
  },
);

it("单款已关时仍展示有效招募，只可浏览加入，不能创建或快速开桌", async () => {
  const closed = { ...state, games: [], spectating: [] };
  const model: LobbyState = {
    region: "east",
    view: "rooms",
    selected: "x1",
    game: "all",
    filter: "all",
    page: 1,
    gamesTop: 0,
    roomsTop: 0,
  };
  const html = await renderLobby(closed, model);
  expect(html).toContain("加入中国象棋");
  expect(html).not.toContain("隐身房主");
  const main = await renderLobby(closed, { ...model, view: "games" });
  expect(main).toContain("浏览");
  expect(main).not.toMatch(/创建房间|和好友玩|快速加入/);
  expect(lobbyView({ ...closed, rooms: [] }, areas, "east").games).toEqual([]);
});

it("浏览只见公开房主和获准观战的桌，列表不附观战句柄及未公开资料", async () => {
  const view = lobbyView(state, areas, "east");
  expect(view.rooms.map((r) => [r.mode, r.joinable, r.watchable])).toEqual([
    ["mixed", true, false],
    ["watch", false, true],
  ]);
  expect(JSON.stringify(view)).not.toContain("观战私用句柄");
  const html = await renderLobby(state, {
    region: "east",
    view: "rooms",
    selected: "x1",
    game: "all",
    filter: "all",
    page: 1,
    gamesTop: 0,
    roomsTop: 0,
  });
  expect(html).toContain("公开房主");
  expect(html).not.toContain("隐身房主");
  expect(html).not.toContain("观战私用句柄");
  expect(html).toContain("观战中国象棋");
  expect(html).toContain("房间分页");
});
// 默认任务使用服务端模板。以 --environment ./apps/web/test/social-client.mjs 单跑本文件时，
// 使用同一套投影和真实客户端模板，在内存中检查点击事件与父子组件绑定。
if (!import.meta.env.SSR)
  it("真实大厅翻页只读取一次，点击加入或观战才从本席投影取对应句柄", async () => {
    const client = clientFor(state);
    const browse = vi.spyOn(client, "browse").mockResolvedValue(undefined);
    const request = vi.spyOn(client, "request").mockResolvedValue(undefined);
    const cursor = ref<LobbyState>({
      region: "east",
      view: "rooms",
      selected: "x1",
      game: "x1",
      filter: "all",
      page: 1,
      gamesTop: 0,
      roomsTop: 0,
    });
    const controls: Record<string, unknown>[] = [];
    type Stub = Record<string, unknown> & { parent?: Stub | null; children?: Stub[] };
    function remove(n: Stub) {
      const siblings = n.parent?.children;
      if (siblings?.includes(n)) siblings.splice(siblings.indexOf(n), 1);
      n.parent = null;
    }
    function insert(node: Stub, parent: Stub, anchor?: Stub | null) {
      remove(node);
      node.parent = parent;
      parent.children ??= [];
      const children = parent.children;
      children.splice(anchor ? children.indexOf(anchor) : children.length, 0, node);
    }
    const { createApp } = createRenderer<Stub, Stub>({
      createElement(tag) {
        const node = { focus() {}, scrollTop: 0 };
        if (tag === "button") controls.push(node);
        return node;
      },
      createText: () => ({}),
      createComment: () => ({}),
      insertStaticContent(_html, parent, anchor) {
        const n = {};
        insert(n, parent, anchor);
        return [n, n];
      },
      insert,
      remove,
      setText() {},
      setElementText(node, text) {
        node.text = text;
      },
      patchProp(node, key, _, value) {
        node[key] = value;
      },
      parentNode: (n) => n.parent ?? null,
      nextSibling: (n) => n.parent?.children?.[n.parent.children.indexOf(n) + 1] ?? null,
    });
    const app = createApp({
      render: () =>
        h(ClubLobby, {
          client,
          user: { displayName: "测试用户", avatarUrl: null },
          muted: true,
          pending: false,
          offline: false,
          error: "",
          state: cursor.value,
          "onUpdate:state": (next: LobbyState | undefined) => {
            if (next === undefined) throw Error("大厅更新时缺少分页状态");
            cursor.value = next;
          },
        }),
    });
    function click(label: string) {
      const node = controls.find(
        (n) => n.text === label || String(n["aria-label"]).startsWith(label),
      );
      if (!node || node.disabled || typeof node.onClick !== "function")
        throw Error(`未找到可用控件 ${label}`);
      node.onClick();
    }
    app.mount({});
    try {
      click("下一页");
      await nextTick();
      expect(cursor.value.page).toBe(2);
      expect(browse.mock.calls).toEqual([["x1", 2]]);
      client.state.value = { ...state, page: 2 };
      await nextTick();
      click("加入中国象棋");
      click("加入中国象棋");
      await nextTick();
      click("观战中国象棋");
      expect(request.mock.calls).toEqual([
        [{ type: "join", roomId: "公开桌键", game: "x1" }],
        [{ type: "watch", roomId: "观战桌键", game: "x1", watchId: "观战私用句柄" }],
      ]);
      request.mockClear();
      client.state.value = { ...state, page: 2, games: [], spectating: [] };
      await nextTick();
      click("加入中国象棋");
      expect(request.mock.calls).toEqual([[{ type: "join", roomId: "公开桌键", game: "x1" }]]);
    } finally {
      app.unmount();
    }
  });

it("房主和正式席位双重匹配才有管理操作，邀请按准许方式展示", async () => {
  const client = clientFor({ ...state, seat, slots: 3 });
  const render = (current: FreeRoom) =>
    renderToString(
      createSSRApp({ render: () => h(ClubTeam, { client, room: current, pending: false }) }),
    );
  const owned = await render(room);
  for (const key of ["好友桌", "移交房主", "仅游戏内", "公开补位", "可邀请 3 人", "关闭局内互动"])
    expect(owned).toContain(key);
  for (const key of ["频道点名", "私信", "发布招募", "好友键"]) expect(owned).not.toContain(key);
  const changed = await render({ ...room, host: 1 });
  for (const key of ["移交房主", "公开补位", "邀请玩家"]) expect(changed).not.toContain(key);
  const other = await render({ ...room, roomId: "旁桌" });
  expect(other).not.toContain("好友桌");
  expect(other).not.toContain("好友");
});
it("终局房主可移交但不可移出或解散，旁席和过期大厅名单没有管理入口", async () => {
  const client = clientFor({ ...state, seat: { ...seat, phase: "finished" } });
  const finished = { ...room, phase: "finished", gameId: "局一", summary: "本局已结束" } as const;
  const render = (current: FreeRoom) =>
    renderToString(
      createSSRApp({ render: () => h(ClubTeam, { client, room: current, pending: false }) }),
    );
  const html = await render(finished);
  expect(html).toContain("移交房主");
  for (const name of ["移出", "解散房间", "允许局内互动", "关闭局内互动", "公开补位", "邀请玩家"])
    expect(html).not.toContain(name);
  expect(await render({ ...finished, self: 1 })).not.toContain("移交房主");
  client.state.value = { ...state, seat };
  expect(await render(finished)).not.toContain("移交房主");
});
it("输入时限优先收起互动，未打开面板不显示历史内容或个人发送键", async () => {
  const feed: SocialFeed = {
    scope: "当前受众",
    self: 0,
    context: {
      phase: "waiting",
      game: "x1",
      mode: "friends",
      free: true,
      role: "player",
      quick: true,
    },
    messages: [
      {
        id: "一",
        seat: 1,
        senderKey: "发送人键",
        nick: "邻座",
        owner: false,
        at: 1000,
        avatar: null,
        input: { type: "text", text: "历史消息" },
      },
    ],
    records: [],
    canText: true,
    canInteract: false,
    allowedPhrases: [],
    allowedEmojis: [],
  };
  const render = (urgent: boolean) =>
    renderToString(
      createSSRApp({
        render: () => h(SocialDrawer, { feed, urgent, send: async () => ({ ok: true }) }),
      }),
    );
  const html = await render(false);
  expect(html).toContain("打开聊天与对局记录");
  expect(html).not.toContain("历史消息");
  expect(html).not.toContain("发送人键");
  expect(await render(true)).not.toContain("打开聊天");
});

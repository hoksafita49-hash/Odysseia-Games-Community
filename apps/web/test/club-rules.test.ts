import type { WebLobbyGame } from "@odysseia/core/web-lobby";
import { expect, it, vi } from "vitest";
import { createRenderer, createSSRApp, h, markRaw, nextTick, ref, shallowRef } from "vue";
import { renderToString } from "vue/server-renderer";
import { lobbyView } from "../src/club-view.js";
import { freeGames } from "../src/free-rooms.js";
import Lobby from "../src/lobby/Lobby.vue";
import { initialState, type LobbyState } from "../src/lobby/lobby.js";

const counts = { online: 12, waiting: 3, playing: 1, available: 2, watching: 0 };
const area = { id: "a", name: "东区", guild: "合成服" };
const lobby = lobbyView(
  {
    scope: "合成大厅",
    now: 1000,
    games: freeGames.map(({ id, seats }) => ({
      game: id.toLowerCase() as WebLobbyGame,
      capacity: typeof seats === "number" ? seats : 5,
      ...counts,
    })),
    counts,
    page: 2,
    pages: 3,
    rooms: [],
    spectating: [],
    seat: null,
    via: ["web"],
    canRecruit: false,
    inbox: [],
  },
  [area],
  area.id,
);

// 挂载真实大厅和公共对话框，只替代 DOM 节点及原生 dialog 的开合回调。
class NodeStub {
  parent: NodeStub | null = null;
  children: NodeStub[] = [];
  props: Record<string, unknown> = {};
  scrollTop = 0;
  focus = vi.fn();
  showModal = vi.fn();
  close() {
    if (typeof this.props.onClose === "function") this.props.onClose();
  }
  tag: string;
  text: string;
  constructor(tag: string, text = "") {
    this.tag = tag;
    this.text = text;
    markRaw(this);
  }
  get content(): string {
    return this.text + this.children.map((child) => child.content).join("");
  }
  all(tag: string): NodeStub[] {
    return [
      ...(this.tag === tag ? [this] : []),
      ...this.children.flatMap((child) => child.all(tag)),
    ];
  }
  async click() {
    if (this.props.disabled || typeof this.props.onClick !== "function")
      throw Error("按钮无法点击");
    this.props.onClick();
    await nextTick();
  }
}
function remove(n: NodeStub) {
  if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1);
  n.parent = null;
}
function insert(n: NodeStub, parent: NodeStub, anchor?: NodeStub | null) {
  remove(n);
  n.parent = parent;
  parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, n);
}
const { createApp } = createRenderer<NodeStub, NodeStub>({
  createElement: (tag) => new NodeStub(tag),
  createText: (text) => new NodeStub("text", text),
  createComment: () => new NodeStub("comment"),
  insertStaticContent(html, parent, anchor) {
    const n = new NodeStub("static", html);
    insert(n, parent, anchor);
    return [n, n];
  },
  insert,
  remove,
  parentNode: (n) => n.parent,
  nextSibling: (n) => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  setText(n, value) {
    n.text = value;
  },
  setElementText(n, value) {
    n.text = value;
  },
  patchProp(n, key, _, value) {
    n.props[key] = value;
  },
});

const user = { displayName: "测试玩家", avatarUrl: null };
if (import.meta.env.SSR) {
  it("区域内六款各有一个规则入口，未打开时不展示弹窗", async () => {
    for (const { game } of lobby.games) {
      const state = { ...initialState(lobby), selected: game };
      const html = await renderToString(createSSRApp(() => h(Lobby, { user, lobby, state })));
      expect(html.match(/规则<\/button>/g) ?? []).toHaveLength(1);
      expect(html).not.toContain("<dialog");
    }
  });
} else {
  // 按 club-surfaces.test.ts 的方式以 --environment ./apps/web/test/social-client.mjs 验证真实点击。
  it("六张卡片的规则在本地打开，关闭或返回均保留选项、分页和滚动位置", async () => {
    const state = ref<LobbyState>({
      ...initialState(lobby),
      filter: "watchable",
      game: "x1",
      gamesTop: 143,
      roomsTop: 74,
    });
    const view = shallowRef(lobby);
    const request = vi.fn();
    const root = new NodeStub("root");
    const app = createApp({
      render: () =>
        h(Lobby, {
          user,
          lobby: view.value,
          state: state.value,
          "onUpdate:state": (next: LobbyState | undefined) => {
            if (next === undefined) throw Error("大厅更新时缺少选择状态");
            state.value = next;
          },
          onAction: request,
          onBrowse: request,
        }),
    });
    function button(label: string) {
      const node = root
        .all("button")
        .find((n) => n.props["aria-label"] === label || n.content.startsWith(label));
      if (!node) throw Error(`缺少按钮 ${label}`);
      return node;
    }
    const words = { D1: "地主", X1: "困毙", M1: "下家", M2: "定缺", FUSE: "拆除", FOG: "魔术师" };
    app.mount(root);
    try {
      for (const [i, { id, name }] of freeGames.entries()) {
        await button(name).click();
        const before = { ...state.value };
        expect(before.selected).toBe(id.toLowerCase());
        await button("规则").click();
        const [dialog] = root.all("dialog");
        if (!dialog) throw Error("规则未打开");
        expect(dialog.showModal).toHaveBeenCalledOnce();
        expect(dialog.props["aria-label"]).toContain(name);
        expect(dialog.content).toContain(words[id]);
        await button(i % 2 ? "返回大厅" : "关闭").click();
        expect(root.all("dialog")).toHaveLength(0);
        expect(state.value).toEqual(before);
        expect(root.all("div").find((n) => n.props.class === "og-lobby")?.scrollTop).toBe(143);
      }
      await button("规则").click();
      const opened = root.all("dialog")[0];
      view.value = { ...lobby, games: lobby.games.map((g) => ({ ...g, counts: { online: 17 } })) };
      await nextTick();
      expect(root.all("dialog")[0]).toBe(opened);
      view.value = { ...lobby, games: lobby.games.map((g) => ({ ...g, actions: ["browse"] })) };
      await nextTick();
      expect(root.all("dialog")).toHaveLength(0);
      expect(root.all("button").some((n) => n.content === "规则")).toBe(false);
      view.value = lobby;
      await nextTick();
      expect(root.all("dialog")).toHaveLength(0);
      await button("规则").click();
      view.value = { ...lobby, region: "b", regions: [{ ...area, id: "b" }] };
      await nextTick();
      expect(root.all("dialog")).toHaveLength(0);
      expect(state.value.region).toBe("b");
      expect(request).not.toHaveBeenCalled();
    } finally {
      app.unmount();
    }
  });
}

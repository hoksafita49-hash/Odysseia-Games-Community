import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";

const site = "https://games.example.invalid";
const other = "https://example.invalid";
const local = "http://127.0.0.1:5173";
const discord = "https://discord.com/oauth2/authorize";
const callback = "/api/v1/auth/discord/callback";

afterEach(() => {
  vi.doUnmock("../src/launch-main.js");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("正式入口只允许固定来源，网址和片段不能指定挂载站点", async () => {
  const mountSixClub = vi.fn();
  vi.doMock("../src/launch-main.js", () => ({ mountSixClub }));
  const replaceChildren = vi.fn();
  vi.stubGlobal("document", { getElementById: () => ({ replaceChildren }) });
  for (const origin of [other, local, `${site}.invalid`, `${site}:8443`, "null"]) {
    vi.stubGlobal("location", { origin, search: `?origin=${site}`, hash: `#origin=${site}` });
    await import("../src/six-main.js");
    expect(mountSixClub).not.toHaveBeenCalled();
    expect(replaceChildren).toHaveBeenCalledWith(expect.stringContaining("入口与当前站点不符"));
    vi.resetModules();
  }
  vi.stubGlobal("location", { origin: site });
  await import("../src/six-main.js");
  expect(mountSixClub).toHaveBeenCalledTimes(1);
});

it("授权地址只允许一次完整本站回调，不接受外站、本机或缺少回调", async () => {
  vi.stubGlobal("location", { origin: site, search: `?origin=${other}` });
  const { authorizationUrl } = await import("../src/gateway.js");
  const url = new URL(discord);
  expect(() => authorizationUrl(url.href)).toThrow();
  url.searchParams.set("redirect_uri", site + callback);
  expect(authorizationUrl(url.href)).toBe(url.href);
  url.searchParams.append("redirect_uri", site + callback);
  expect(() => authorizationUrl(url.href)).toThrow();
  for (const invalid of [
    other + callback,
    local + callback,
    `${site}/`,
    `${site + callback}?foo=1`,
    `${site + callback}#other`,
  ]) {
    url.searchParams.set("redirect_uri", invalid);
    expect(() => authorizationUrl(url.href)).toThrow();
  }
  vi.stubGlobal("location", { origin: local });
  url.searchParams.set("redirect_uri", `http://127.0.0.1:3000${callback}`);
  expect(() => authorizationUrl(url.href)).toThrow();
});

it("离线验收只接受本机服务回调，不向正式站转交", async () => {
  vi.stubEnv("ODYSSEIA_LOOPBACK", "yes");
  vi.stubGlobal("location", { origin: local });
  const { acceptsWebOrigin } = await import("../src/web-site.js");
  const { authorizationUrl } = await import("../src/gateway.js");
  expect(acceptsWebOrigin(local)).toBe(true);
  expect(acceptsWebOrigin(other)).toBe(false);
  expect(acceptsWebOrigin(site)).toBe(false);
  const url = new URL(discord);
  url.searchParams.set("redirect_uri", `http://127.0.0.1:3000${callback}`);
  expect(authorizationUrl(url.href)).toBe(url.href);
  url.searchParams.set("redirect_uri", site + callback);
  expect(() => authorizationUrl(url.href)).toThrow();
});

it("独立部署后只认本部署来源和完整回调，不能沿用示例站点", async () => {
  const own = "https://play.example.org";
  vi.stubEnv("ODYSSEIA_ORIGIN", own);
  vi.stubGlobal("location", { origin: own });
  const { acceptsWebOrigin, acceptsCallback } = await import("../src/web-site.js");
  expect(acceptsWebOrigin(own)).toBe(true);
  expect(acceptsWebOrigin(site)).toBe(false);
  const url = new URL(discord);
  url.searchParams.set("redirect_uri", site + callback);
  expect(acceptsCallback(url)).toBe(false);
  url.searchParams.set("redirect_uri", own + callback);
  expect(acceptsCallback(url)).toBe(true);
  vi.stubGlobal("location", { origin: site });
  expect(acceptsCallback(url)).toBe(false);
});

it("正式入口只显示六款和实际授权条件", async () => {
  const { words } = await import("../src/access.js");
  expect(words.communityClosed[0]).toBe("正式服暂未开放");
  expect(words.UNAUTHORIZED[1]).toMatch(/Discord.*身份组/);
  const { default: Club } = await import("../src/Club.vue");
  const { freeGames, freeRoomKey } = await import("../src/free-rooms.js");
  const app = createSSRApp(() =>
    h(Club, {
      scene: { kind: "lobby" },
      user: { displayName: "合成玩家", avatarUrl: null },
      viaDiscord: true,
      muted: true,
      pending: false,
      offline: false,
      error: "",
    }),
  );
  app.provide(freeRoomKey, { available: freeGames.map((g) => g.id), open: async () => "declined" });
  const html = await renderToString(app);
  expect(html).toContain("正式服大厅");
  expect(html).toContain("我的房间");
  expect(html.match(/class="free-entry"/g)).toHaveLength(6);
  const names = ["斗地主", "中国象棋", "大众麻将", "四川麻将", "炸弹猫", "骗子酒馆"];
  expect(freeGames.map((g) => g.name)).toEqual(names);
  for (const name of names) expect(html).toContain(name);
  expect(html).not.toMatch(/内测|本地预览/);
});

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { webPaths } from "@odysseia/core";
import { withTable } from "../free-v2-01/fixture.mjs";
import { withFour } from "../free-v2-01/fixture-four.mjs";
import { api, loopback as serve, site } from "../phase1/loopback.mjs";
import { roomUpgrade } from "../y03/socket-proxy.mjs";
import { forGame } from "./four-table.mjs";
import { clientSize, orientationChecks } from "./orientation.mjs";
import { withFreeWeb } from "./web.mjs";

const authorize = "https://discord.com/oauth2/authorize";

function serveSix(app, observe, upgrade) {
  const root = fileURLToPath(new URL("../../apps/web/.cache/six-client", import.meta.url));
  return serve(app, observe, upgrade, root);
}

async function login(browser, table, i, errors, screen = i, signal, switching = false) {
  const size = screen === null ? null : clientSize(table.plan.game, screen);
  const mobile = size?.mobile ?? false;
  const ctx = await browser.newContext({
    ...(size
      ? { viewport: { width: size.width, height: size.height }, hasTouch: mobile, isMobile: mobile }
      : { viewport: null, acceptDownloads: false }),
    serviceWorkers: "block",
  });
  signal?.throwIfAborted();
  ctx.setDefaultTimeout(12000);
  const back = mobile && table.retryMobileLogin;
  let redirects = 0;
  const steps = [];
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site || url.origin === api) {
      if (back && [webPaths.locate, webPaths.begin, webPaths.restore].includes(url.pathname))
        steps.push(url.pathname);
      return route.continue();
    }
    if (url.origin + url.pathname !== authorize) return route.abort();
    redirects++;
    if (back && redirects === 1)
      return route.fulfill({
        status: 503,
        contentType: "text/html; charset=utf-8",
        body: "<h1>Temporary Network Error</h1>",
      });
    return route.fulfill({ contentType: "text/html", body: "<title>合成上游</title>" });
  });
  signal?.throwIfAborted();
  const page = await ctx.newPage();
  page.on("pageerror", () => errors.add(i));
  signal?.throwIfAborted();
  const locator = await table.friend?.(i);
  if (table.friend)
    assert(!switching && typeof locator === "string" && /^[\w-]{43}$/.test(locator));
  signal?.throwIfAborted();
  await page.goto(locator ? `${site}/invite#locator=${locator}` : site);
  signal?.throwIfAborted();
  const button = page.getByRole("button", { name: "使用 Discord 登录", exact: true });
  if (mobile) await button.tap();
  else await button.press("Enter");
  signal?.throwIfAborted();
  await page.waitForURL(`${authorize}**`);
  signal?.throwIfAborted();
  if (back) {
    // 手机从未授权的外页后退。登录须本人点一次，不重取入口或提前提交入席。
    await page.getByRole("heading", { name: "Temporary Network Error" }).waitFor();
    await page.goBack();
    await page.getByRole("heading", { name: "登录未完成" }).waitFor();
    assert(page.url() === `${site}/invite`);
    assert.deepEqual(steps, [webPaths.locate, webPaths.begin]);
    await page.getByRole("button", { name: "在外部浏览器打开" }).tap();
    const help = page.getByRole("dialog");
    await help.getByText(/我的房间.*进入游戏/).waitFor();
    assert.equal(await help.locator("input").count(), 0);
    await help.getByRole("button", { name: "知道了" }).tap();
    await page.getByRole("button", { name: "重新登录", exact: true }).tap();
    await page.waitForURL(`${authorize}**`);
    assert.deepEqual(steps, [webPaths.locate, webPaths.begin, webPaths.begin]);
    console.log("合成授权页受阻后手机后退，一次点击继续，同一入口未提前入席");
  }
  const callback = new URL(table.issue(i, page.url()));
  assert(callback.origin + callback.pathname === api + webPaths.callback);
  table.observe?.(page, i);
  const response = await page.goto(callback.href);
  assert.equal((await response.request().redirectedFrom().response()).status(), 303);
  assert.equal(redirects, back ? 2 : 1);
  const name = table.plan.identities[i].username;
  if (locator) {
    // 入席推送可能先于兑换回执。核对本人的席位，并等页面自行清理邀请地址。
    const room = page.locator("main.waiting");
    const seat = room.locator(".chairs li").nth(i).locator("strong bdi");
    await seat.waitFor();
    assert((await seat.textContent()) === name);
    await page.waitForURL(`${site}/`);
    if (table.team) {
      const roster = room.locator(".chairs li");
      const n = table.plan.count;
      await room.getByText(`已入座 ${i + 1} / ${table.capacity}`, { exact: false }).waitFor();
      assert.equal(await roster.count(), table.capacity);
      assert.equal(await roster.locator("strong").count(), n);
      for (let j = 0; j < n; j++) {
        const mark = (await roster.nth(j).locator("small").innerText()).trim();
        assert.equal(mark.includes("房主"), j === 0);
        assert(mark.endsWith(j <= i ? "未准备" : "待入座"));
        if (j > i) assert(mark.includes("已入队") && !mark.includes("离线"));
      }
      assert.equal(await page.locator(".club.playing, main.catalog").count(), 0);
    } else if (i === 0) await room.getByText(/在原 Discord 面板打开「我的房间」/).waitFor();
    assert.equal(await room.locator("input.club-field, .invite-copy").count(), 0);
  }
  assert(page.url() === `${site}/`);
  // 换端核验成功后直接显示接管确认框，尚未进入带昵称的大厅。
  if (switching)
    await page.getByRole("dialog", { name: "原席已在其他端连接", exact: true }).waitFor();
  else if (!locator) {
    const nick = page.getByText(name, { exact: true }).first();
    await nick.waitFor({ state: "attached" });
    // 竖屏大厅仅显示头像，昵称保留在个人资料入口。仍需验证登录人的身份。
    if (mobile && !(await nick.isVisible())) {
      const profile = page.getByRole("button", { name: "个人资料", exact: true });
      await profile.waitFor();
      assert.equal(await profile.locator("bdi").textContent(), name);
    } else await nick.waitFor();
  }
  signal?.throwIfAborted();
  const session = await ctx.request.get(table.front.target + webPaths.session, { maxRedirects: 0 });
  assert.equal(session.status(), 200);
  assert((await session.json()).user.displayName === name);
  return page;
}

// 由本地独验入口串行调用。每席单独持有合成会话，测试只接收页面和公开信息。
async function play(table, run, channel, options = {}) {
  const { x1Phone = false, six = false, desk = false, signal } = options;
  if (desk) {
    const { game, count } = table.plan;
    assert(
      !x1Phone &&
        ((game === "x1" && count === 2) ||
          (game === "d1" && count === 3) ||
          (game === "fuse" && count >= 2 && count <= 5) ||
          (game === "fog" && count === 4) ||
          ((game === "m1" || game === "m2") && count === 4)),
    );
  }
  signal?.throwIfAborted();
  const browser = await table.front.launch(channel, desk ? `${table.plan.game}-local` : undefined);
  const pages = [];
  const errors = new Set();
  try {
    for (let i = 0; i < table.plan.count; i++) {
      try {
        signal?.throwIfAborted();
        pages.push(await login(browser, table, i, errors, desk ? null : i, signal));
      } catch (error) {
        if (signal?.aborted && error === signal.reason) throw error;
        const where = error?.stack?.match(/players\.mjs:(\d+):/)?.[1] ?? "未知";
        throw Error(`第 ${i + 1} 席合成登录或会话核验失败，行 ${where}`);
      }
    }
    signal?.throwIfAborted();
    // 仅返回首局的开局时刻。超时、暗选都会推进记录，不能只查公开版。
    function openingAt() {
      const { kind, gameId, seq, at } = table.changes.at(-1).event;
      assert(kind === "ready" && gameId && seq === 1);
      return at;
    }
    const context = (clients) => ({
      game: table.plan.game,
      pages: clients,
      site,
      ...(six ? { six: true } : {}),
      ...(table.friend ? { fromDiscord: true } : {}),
      ...orientationChecks(clients.slice(), table),
      ...(desk ? { isTouchPage: () => false } : {}),
      ...(desk && table.plan.game === "d1" ? { firstCallAt: openingAt } : {}),
      openingAt,
      checkpoint: table.checkpoint,
      beginRematch: table.beginRematch,
    });
    let opened = false;
    const openPhone = async () => {
      assert(x1Phone && !opened && table.plan.game === "x1");
      opened = true;
      const phone = await login(browser, table, 0, errors, 1, signal, true);
      assert(!pages.some((page) => page.context() === phone.context()));
      const next = context([phone, pages[1]]);
      const touch = next.isTouchPage;
      next.isTouchPage = (page) => page === phone || touch(page);
      return next;
    };
    const result = x1Phone ? await run(context(pages), openPhone) : await run(context(pages));
    assert.equal(opened, x1Phone);
    assert.equal(errors.size, 0, "页面出现运行错误");
    return result;
  } finally {
    await browser.close();
  }
}

// 各席在 OAuth 之前分别领取本人的入口。只把已入席的独立页面交给后续验收。
export function playFriends(host, game, friend, run, { retryMobileLogin = false } = {}) {
  assert(
    host.viaDiscord === true && typeof friend === "function" && process.env.NODE_ENV === "test",
  );
  const table = forGame(host, game);
  table.friend = friend;
  table.retryMobileLogin = retryMobileLogin;
  table.team = true;
  table.capacity = table.plan.count;
  return play(table, run);
}

export async function withPlayers(game, run, channel) {
  assert.equal(typeof run, "function");
  assert(["x1", "d1", "m1", "m2"].includes(game));
  return withFreeWeb(game, (loopback) =>
    withTable(game, (table) => play(table, run, channel), { loopback, roomUpgrade }),
  );
}

// 独立换端用例默认沿用四款。指定六款时只挂同版现成网页，换端前后沿用同一目录。
export async function withX1Phone(run, channel, six = false) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(typeof six, "boolean");
  const enter = (loopback) =>
    withFour(
      async (host) => {
        assert.equal(host.offers.length, six ? 6 : 4);
        const result = await play(forGame(host, "x1"), run, channel, { x1Phone: true, six });
        assert.equal(host.logs.size, 1);
        return result;
      },
      { loopback, roomUpgrade, x1Phone: true, six },
    );
  return six ? enter(serveSix) : withFreeWeb("four", enter);
}

// 大厅和后端仅装配一次，按款释放浏览器。最多同时开启四个独立页面。
export async function withFourPlayers(games, run, channel, { mahjongDeal, observe } = {}) {
  if (mahjongDeal || observe)
    assert(process.env.NODE_ENV === "test" && games.length === 1 && games[0] === mahjongDeal?.game);
  assert.equal(typeof run, "function");
  assert(Array.isArray(games) && games.length > 0 && new Set(games).size === games.length);
  assert(games.every((g) => ["x1", "d1", "m1", "m2"].includes(g)));
  return withFreeWeb("four", (loopback) =>
    withFour(
      async (host) => {
        const results = [];
        for (const game of games) {
          const table = forGame(host, game);
          table.observe = observe;
          results.push(await play(table, run, channel));
        }
        assert.equal(host.logs.size, games.length, "实建房数不符");
        return results;
      },
      { loopback, roomUpgrade, mahjongDeal },
    ),
  );
}

// 复用同一次六款构建。和首发页一样，浏览器只访问隔离代理及内核分配的回环端口。
export function withSixPlayers(
  game,
  run,
  { seats, desk = false, signal, friend, tableCards, withTeam } = {},
) {
  assert(process.env.NODE_ENV === "test" && ["x1", "d1", "m1", "m2", "fog", "fuse"].includes(game));
  assert(
    (friend === undefined && tableCards === undefined && withTeam === undefined) ||
      (!desk &&
        typeof friend === "function" &&
        ((typeof tableCards === "function" && withTeam === undefined) ||
          (typeof withTeam === "function" && tableCards === undefined))),
    "好友房须同时提供合成入口和个人卡片，且仅限自动验收",
  );
  signal?.throwIfAborted();
  // 上述独立上下文逐席完成合成登录。只持有本次回环代理的传输，不接触登录字段。
  const streams = new Set();
  function upgrade(proxy, port, origin) {
    const forward = roomUpgrade(proxy, port, origin);
    return (req, socket, head) => {
      if (req.url === new URL(origin).host) {
        streams.add(socket);
        socket.once("close", () => streams.delete(socket));
      }
      return forward(req, socket, head);
    };
  }
  return withFour(
    async (host) => {
      const table = forGame(host, game, seats);
      if (desk) return play(table, run, undefined, { desk: true, signal });
      const capacity = host.plans.find((p) => p.game === game).count;
      if (withTeam) return withTeam(host, { ...table.plan, capacity }, enter);
      return enter(tableCards?.(host, table.plan, capacity));
      async function enter(cards) {
        if (friend) {
          table.friend = cards;
          table.team = !!withTeam;
          table.capacity = capacity;
          assert(host.viaDiscord && typeof table.friend === "function", "缺少个人入口");
        }
        const result = await play(
          table,
          async (ctx) => {
            const baseline = host.requests();
            const result = await run({
              ...ctx,
              six: true,
              dropPhone() {
                assert.equal(streams.size, ctx.pages.length);
                const phone = [...streams][1];
                assert(ctx.isTouchPage(ctx.pages[1]) && !phone.destroyed);
                phone.destroy();
              },
            });
            assert.equal(host.requests(), baseline, "有效登录后出现额外上游访问");
            return result;
          },
          undefined,
          { signal },
        );
        assert.equal(host.logs.size, 1);
        return result;
      }
    },
    {
      six: true,
      friend,
      roomUpgrade: desk ? roomUpgrade : upgrade,
      loopback: serveSix,
    },
  );
}

// 首发四款的可见窗口沿用四桌构建、合成授权和回环代理。
export function withX1Desk(run, signal) {
  return withDesk("x1", run, signal);
}

export function withD1Desk(run, signal) {
  return withDesk("d1", run, signal);
}

export async function withMahjongDesk(game, run, signal) {
  assert(game === "m1" || game === "m2");
  return withDesk(game, run, signal);
}

async function withDesk(game, run, signal) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(typeof run, "function");
  try {
    signal?.throwIfAborted();
    return await withFreeWeb("four", (loopback) => {
      signal?.throwIfAborted();
      return withFour((host) => play(forGame(host, game), run, undefined, { desk: true, signal }), {
        loopback: (...args) => {
          signal?.throwIfAborted();
          return loopback(...args);
        },
        roomUpgrade,
      });
    });
  } catch (error) {
    // 仅消费本次主动停止，装配或回收失败仍须交给外层。
    if (!signal?.aborted || error !== signal.reason) throw error;
  }
}

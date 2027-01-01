// 只验一个真实房主页面，其余真人位置由独立合成登录及 Socket.IO 客户端占用。
import { randomUUID } from "node:crypto";
import { webPaths } from "@odysseia/core";
import { forGame } from "../free-v2-00/four-table.mjs";
import { withFreeWeb } from "../free-v2-00/web.mjs";
import { api, site } from "../phase1/loopback.mjs";
import { roomUpgrade } from "../y03/socket-proxy.mjs";
import { need, withFour } from "./fixture-four.mjs";
import { peer } from "./play-four.mjs";

// 外层专项只接收本文件的固定步骤，不传播浏览器异常或邀请、登录和牌局数据。
class HostFailure extends Error {}
export const hostStep = (error) => (error instanceof HostFailure ? error.message : null);
const titles = { d1: "斗地主", m1: "大众麻将", m2: "四川麻将" };
const valid = (game) => Object.hasOwn(titles, game);
const visible = (node) => node.waitFor({ state: "visible" });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const enabled = (page, root, name) => button(root, name).and(page.locator("button:enabled"));
const authorize = "https://discord.com/oauth2/authorize";

// 沿用 players.mjs 的合成回调。原多页宿主保持不变。
async function login(ctx, table, observe) {
  let visits = 0;
  await ctx.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site || url.origin === api) return route.continue();
    if (url.origin + url.pathname !== authorize) return route.abort();
    visits++;
    return route.fulfill({ contentType: "text/html", body: "<title>合成上游</title>" });
  });
  const page = await ctx.newPage();
  let failed = false;
  page.on("pageerror", () => {
    failed = true;
  });
  ctx.on("page", () => {
    failed = true;
  });
  await page.goto(site);
  await button(page, "使用 Discord 登录").press("Enter");
  await page.waitForURL(authorize + "**");
  const callback = new URL(table.issue(0, page.url()));
  need(callback.origin + callback.pathname === api + webPaths.callback, "回调地址");
  // 回调返回后页面会自动连入房间，必须在导航前挂接被动观测。
  await observe?.(page);
  const res = await page.goto(callback.href);
  need(
    visits === 1 &&
      (await res.request().redirectedFrom().response()).status() === 303 &&
      page.url() === site + "/",
    "回调跳转",
  );
  const name = table.plan.identities[0].username;
  await visible(page.getByText(name, { exact: true }).first());
  const session = await ctx.request.get(table.front.target + webPaths.session, { maxRedirects: 0 });
  need(session.status() === 200 && (await session.json()).user.displayName === name, "本人会话");
  return { page, clean: () => !failed && ctx.pages().length === 1 };
}

function locatorFrom(value) {
  const url = new URL(value);
  need(
    url.href === value &&
      url.origin === site &&
      !url.username &&
      !url.password &&
      url.pathname === "/invite" &&
      !url.search &&
      /^#locator=[a-zA-Z0-9_-]{22,128}$/.test(url.hash),
    "邀请地址",
  );
  need(value === site + "/invite" + url.hash, "非标准邀请");
  return url.hash.slice("#locator=".length);
}

async function create(page, game, step) {
  const catalog = page.locator("main.catalog"),
    enter = button(page, "进入大厅");
  await visible(enter.or(catalog).first());
  if (await enter.isVisible()) await enter.press("Enter");
  await visible(catalog.getByRole("heading", { name: "首发游戏", exact: true }));
  step("共用大厅四项建房权限");
  for (const title of ["中国象棋", ...Object.values(titles)])
    await visible(enabled(page, catalog, title + "创建房间"));
  need((await catalog.locator("article.free-entry").count()) === 4, "四款大厅");
  await button(catalog, titles[game] + "创建房间").press("Enter");
  step("建房确认及邀请选区");
  const dialog = page.getByRole("dialog", { name: "创建私人房间", exact: true });
  await visible(dialog);
  need(
    await dialog.locator('input[name="free-game"][value="' + game.toUpperCase() + '"]').isChecked(),
    "建房玩法",
  );
  await button(dialog, "创建免费房间").press("Enter");
  const field = page.locator("main.waiting input.club-field[readonly]");
  await visible(field);
  // 正式输入框聚焦后全选。只复制实际选区到本次内存，绝不访问系统剪贴板。
  await field.focus();
  return locatorFrom(
    await field.evaluate((el) =>
      document.activeElement === el &&
      el.selectionStart === 0 &&
      el.selectionEnd === el.value.length
        ? el.value.slice(el.selectionStart, el.selectionEnd)
        : "",
    ),
  );
}

async function board(page, game, active, step) {
  const d = game === "d1",
    exchange = game === "m2";
  const club = page.locator(".club.playing");
  await visible(club.locator(".club-bar").getByText(titles[game] + " · 免费私房", { exact: true }));
  await visible(enabled(page, club, "离开"));
  const root = club.locator(
    d ? ".dv-root" : exchange ? '.m-sichuan[data-stage="exchange"]' : '.m-table[data-stage="turn"]',
  );
  const near = d ? ".dv-seat.near" : ".m-seat.mj-pos-0";
  step("房主本席与公开座次");
  await visible(root.locator(near + ' .v-seat-button[aria-label^="查看座位资料，1 号位，"]'));
  need((await root.locator(".v-seat-button").count()) === (d ? 3 : 4), "桌面人数");
  const hint = exchange
    ? "换三张 · 同门 0 / 3"
    : !active
      ? "等待其他玩家"
      : d
        ? "轮到你叫地主"
        : "请选择操作";
  step("首窗提示与手牌数量");
  await visible(root.getByRole("status").filter({ hasText: hint }).first());
  const hand = root.locator(d ? ".d-hand" : ".m-hand");
  await visible(hand);
  need((await hand.locator("button").count()) === (d ? 17 : active ? 14 : 13), "起手张数");
  step("首窗可用动作与遮挡");
  if (d) {
    need((await hand.locator("button:disabled").count()) === 17, "叫地主阶段");
    if (active) for (const label of ["叫地主", "不叫"]) await visible(enabled(page, root, label));
    else need((await root.locator(".d-controls .moves button").count()) === 0, "旁席不得叫地主");
  } else {
    await visible(root.locator(".mj-dial time"));
    need((await hand.locator("button:enabled").count()) > 0 === (exchange || active), "麻将操作区");
  }
  need(
    (await page.locator("main.waiting, main.catalog, .club [role=alert], dialog[open]").count()) ===
      0,
    "桌面遮挡",
  );
}

export async function checkHost(host, game, { observe, play } = {}) {
  need(process.env.NODE_ENV === "test" && valid(game) && host.origin === site, "仅限本地隔离大厅");
  const table = forGame(host, game),
    { plan } = table,
    { count } = plan;
  const sockets = [],
    guests = [];
  let stage = "Chrome";
  const step = (value) => {
    stage = value;
  };
  const browser = await host.front.launch("chrome");
  try {
    stage = "单页房主登录";
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    });
    ctx.setDefaultTimeout(12000);
    const { page, clean } = await login(ctx, table, observe);
    stage = "共用大厅建房及复制邀请";
    const locator = await create(page, game, step);
    const room = page.locator("main.waiting"),
      chairs = room.locator(".chairs li");
    await visible(room.getByRole("heading", { name: titles[game], exact: true }));
    const first = table.changes[0],
      roomId = first.record.id;
    need(
      first.event.kind === "create" && first.members.length === 1 && first.members[0].seat === 0,
      "房主首写",
    );
    for (let i = 1; i < count; i++) {
      stage = "第 " + (i + 1) + " 席独立登录与入座";
      const guest = await peer({ ...host, plan }, i, sockets);
      guests.push(guest);
      await guest.join(locator);
      await visible(room.locator("p").filter({ hasText: "已入座 " + (i + 1) + " / " + count }));
    }
    stage = "满员与邀请收起";
    await visible(
      chairs
        .locator("small")
        .filter({ hasText: /未准备$/ })
        .nth(count - 1),
    );
    need(
      (await chairs.count()) === count && (await room.locator("input.club-field").count()) === 0,
      "满员",
    );
    for (const [i, u] of plan.identities.entries())
      need(
        (await chairs.nth(i).locator("strong").textContent()) === u.username + (i ? "" : "（我）"),
        "等候席次",
      );
    const sync = { type: "sync" };
    const full = await Promise.all(guests.map((g) => g.send(sync)));
    need(
      full.every(
        (r, j) =>
          r.roomId === roomId &&
          r.self === j + 1 &&
          r.host === 0 &&
          r.phase === "waiting" &&
          r.game === game &&
          r.gameId === null &&
          r.readyEpoch === full[0].readyEpoch &&
          r.locator === null &&
          r.members.length === count &&
          r.members.every((m) => m.online && !m.ready),
      ),
      "受邀席满员同步",
    );
    stage = "房主及受邀席逐一准备";
    await enabled(page, room, "准备").press("Enter");
    await visible(button(room, "取消准备"));
    for (const [j, g] of guests.entries()) {
      await visible(
        chairs
          .nth(j)
          .locator("small")
          .filter({ hasText: /已准备$/ }),
      );
      need(
        (await chairs
          .locator("small")
          .filter({ hasText: /已准备$/ })
          .count()) ===
          j + 1,
        "逐席确认数",
      );
      const r = await g.send({
        type: "ready",
        actionId: randomUUID(),
        roomId,
        gameId: null,
        readyEpoch: full[j].readyEpoch,
        ready: true,
      });
      need(r.phase === (j === guests.length - 1 ? "playing" : "waiting"), "仅末席触发开局");
    }
    stage = "同房同局与房主桌面";
    const verify = table.checkpoint();
    const rows = table.changes,
      gameId = rows.at(-1).event.gameId;
    const confirmations = rows.filter((r) => r.event.kind === "ready");
    need(
      confirmations.length === count &&
        confirmations.every(
          (r, i) =>
            r.record.id === roomId &&
            r.event.gameId === (i === count - 1 ? gameId : null) &&
            r.receipts.length === 1 &&
            r.receipts[0].owner === host.accounts.get(plan.identities[i].id).accountId,
        ),
      "准备回执",
    );
    const views = await Promise.all(guests.map((g) => g.send(sync)));
    const start = confirmations.at(-1).event.at;
    const duration = { d1: 8000, m1: 15000, m2: 20000 }[game];
    need(
      Number.isSafeInteger(start) &&
        views.every((r, j) => {
          const { clock, view } = r.frame;
          return (
            r.game === game &&
            r.phase === "playing" &&
            r.roomId === roomId &&
            r.gameId === gameId &&
            r.self === j + 1 &&
            view.viewerSeat === r.self &&
            Number.isSafeInteger(clock.now) &&
            clock.now >= start &&
            Number.isSafeInteger(clock.deadline) &&
            clock.deadline === start + duration &&
            clock.deadline > clock.now &&
            Number.isSafeInteger(r.stateVersion) &&
            clock.version === r.stateVersion &&
            view.version === r.stateVersion &&
            view.seconds === Math.ceil((clock.deadline - clock.now) / 1000)
          );
        }),
      "受邀席开局同步与首窗截止",
    );
    const view = views[0].frame.view;
    const lead = game === "d1" ? view.actor : view.dealer;
    need(
      Number.isInteger(lead) && lead >= 0 && lead < count && host.logs.size === 1,
      "首席或房间数",
    );
    stage = "房主牌桌导航";
    await board(page, game, lead === 0, step);
    stage = "房主开局后房间核对";
    verify();
    need(
      clean() &&
        sockets.every((s) => s.connected) &&
        !rows.some((r) => ["act", "boundary"].includes(r.event.kind)),
      "额外页面、掉线或非预期动作",
    );
    if (play) {
      stage = "房主开局后专项";
      await play({ page, guests, views, table, clean });
    }
    return count;
  } catch {
    throw new HostFailure(stage);
  } finally {
    try {
      for (const socket of sockets) socket.disconnect();
    } finally {
      await browser.close();
    }
  }
}

if (import.meta.main) {
  const games = process.argv.slice(2);
  if (
    process.env.NODE_ENV !== "test" ||
    !games.length ||
    !games.every(valid) ||
    new Set(games).size !== games.length
  ) {
    console.error("仅限隔离测试，指定 d1、m1、m2，可按顺序各指定一次");
    process.exitCode = 2;
  } else {
    let stage = "构建共用大厅";
    try {
      await withFreeWeb("four", async (loopback) => {
        for (const game of games) {
          stage = game + " 混合开局";
          const seats = await withFour((host) => checkHost(host, game), { loopback, roomUpgrade });
          console.log(
            game,
            "混合开局通过，1 个 Chrome 房主页面 +",
            seats - 1,
            "个独立 Socket.IO 受邀席",
          );
        }
      });
    } catch (error) {
      console.error(stage, error instanceof HostFailure ? error.message : "", "未通过");
      process.exitCode = 1;
    }
  }
}

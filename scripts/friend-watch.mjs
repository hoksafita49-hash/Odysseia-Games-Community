// NODE_ENV=test，先按同版构建 Bot、服务端和 six-client。每次只跑一桌，一个独立观战页。
// 只读合成本人回执和公开局面。日志不记录网页内容、入口、身份、手牌或 Socket.IO 原文。
import { registerHooks } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { webPaths } from "../packages/core/dist/index.js";
import { playFriends } from "../tests/free-v2-00/players.mjs";
import { rematch } from "../tests/free-v2-00/rematch.mjs";
import { need, withFour } from "../tests/free-v2-01/fixture-four.mjs";
import { checkFreeV2 } from "../tests/free-v2-03/rooms.mjs";
import { checkRotation } from "../tests/free-v2-03/rotation.mjs";
import { finish as d1 } from "../tests/free-v2-07/finish.mjs";
import { finish as x1 } from "../tests/free-v2-08/finish.mjs";
import { continueM1 as m1 } from "../tests/free-v2-09a/continue.mjs";
import { continueM2 } from "../tests/free-v2-09b/continue.mjs";
import { finish as finishParty } from "../tests/party/browser.mjs";
import { checkPartyOpening } from "../tests/party/party-opening.mjs";
import { api, loopback, site } from "../tests/phase1/loopback.mjs";
import { roomUpgrade } from "../tests/y03/socket-proxy.mjs";
import { checkArrival, checkQueries, prepareTeam } from "./friend-cases.mjs";
import { friendService, has, links, locatorOf, otherChannel, withTeamBot } from "./friend-team.mjs";

const finish = { x1, d1, m1, m2: (ctx) => continueM2({ ...ctx, untilEnd: true }) };
const clocks = {
  x1: ".xv-player.current time",
  d1: ".dv-seat .v-seat.current .v-clock",
  m1: ".mj-dial time",
  m2: ".mj-dial time",
  fog: ".fh-clock time",
  fuse: ".fw-hints time",
};
const [game, mode, ...extra] = process.argv.slice(2);
need(
  process.env.NODE_ENV === "test" &&
    Object.hasOwn(clocks, game) &&
    !extra.length &&
    (mode === undefined || mode === "mobile" || mode === "desktop"),
  "仅接受本机六款单桌和可选的 mobile 或 desktop",
);
const party = game === "fog" || game === "fuse";
const mobile = mode ? mode === "mobile" : party;
const button = (root, name) => root.getByRole("button", { name, exact: true });
const act = (node, touch) => (touch ? node.tap() : node.click());
const rootOf = (page) => page.locator(`[data-watch-table] .watch-table[data-game="${game}"]`);
const exitOf = (page) => button(page, "退出观战");
let stage = "六款回环装配";
const streams = new Set();
function upgrade(proxy, port, origin) {
  const forward = roomUpgrade(proxy, port, origin);
  return (request, socket, head) => {
    if (request.url === new URL(origin).host) {
      streams.add(socket);
      socket.once("close", () => streams.delete(socket));
    }
    return forward(request, socket, head);
  };
}
async function until(test) {
  const end = Date.now() + 10000;
  while (!test()) {
    need(Date.now() < end, "限时内未收到观战回执");
    await delay(40);
  }
}

async function openWatch(bot, plan, team, viewer) {
  const [host, guest] = plan.identities.map((p) => p.id);
  const { roomId, locators } = team;
  const mine = await bot.press(host, bot.panel, "我的房间");
  const controls = await bot.press(host, mine, "更多");
  need(has(controls, "允许本区观战") && !has(controls, "关闭观战"), "默认关闭");
  need(
    (await bot.dispatch(guest, "openWatch", { teamId: roomId, game })).status === "not_host",
    "队员不得代开",
  );
  const opened = await bot.press(host, controls, "允许本区观战");
  const check = await bot.dispatch(host, "mine");
  need(
    check.team?.watchable === true &&
      check.teamId === roomId &&
      !check.team.playing &&
      opened.embeds[0].description.includes("已允许本区观战"),
    "房主开关未生效",
  );
  locators[0] = locatorOf(opened);
  const list = await bot.dispatch(viewer, "watchList", { game });
  need(list.status === "ok" && list.spectating.length === 0, "等待房不列为可观战局");
}

async function invitation(bot, plan, team, viewer) {
  const wrong = await bot.dispatch(viewer, "watchList", { game, channelId: otherChannel });
  const seated = await bot.dispatch(plan.identities[0].id, "watchList", { game });
  need(
    wrong.status === "ok" && wrong.spectating.length === 0 && seated.status === "occupied",
    "仅本区域未入座者可见",
  );
  const selection = await bot.press(viewer, bot.panel, 3, [game]);
  const rooms = await bot.press(viewer, selection, "观战");
  need(
    !links(rooms).length &&
      has(rooms, "观战 1") &&
      !has(rooms, "观战 2") &&
      !JSON.stringify(rooms.embeds).includes(team.roomId) &&
      plan.identities.every((p) => !JSON.stringify(rooms.embeds).includes(p.id)),
    "列表仅一桌且无成员资料",
  );
  const personal = await bot.press(viewer, rooms, "观战 1");
  const entries = links(personal);
  need(
    entries.length === 1 &&
      entries[0].label === "进入观战" &&
      personal.interaction_metadata?.user?.id === viewer,
    "只签发本人观战按钮",
  );
  const link = new URL(entries[0].url);
  need(
    link.origin === "https://game.invalid" &&
      !link.username &&
      !link.password &&
      link.pathname === "/invite" &&
      !link.search &&
      /^#locator=[\w-]{43}$/.test(link.hash) &&
      !team.locators.includes(link.hash.slice("#locator=".length)),
    "观战入口独立于原席",
  );
  return site + link.pathname + link.hash;
}

// 先在验收进程校验回环收到的原始帧。网页即使静默丢弃不合法的消息，验收也必须失败。
// 临时解析 Web 源文件的 .js 引用，其余依赖和浏览器保持原装配。
async function loadValidator() {
  const web = new URL("../apps/web/src/", import.meta.url);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(web.href) && /^\.{1,2}\/.*\.js$/.test(specifier)) {
        const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
        if (url.href.startsWith(web.href)) return { url: url.href, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    return (await import(new URL("watch-table.ts", web))).watchTable;
  } finally {
    hook.deregister();
  }
}
const validate = await loadValidator();

function countWire(page, lab, plan) {
  const count = { sync: 0, updates: 0, exit: 0, errors: 0, links: 0, playing: 0, reinserts: 0 };
  const hidden = plan.identities.flatMap((p) => [
    p.id,
    p.username,
    lab.accounts.get(p.id).accountId,
  ]);
  page.on("pageerror", () => count.errors++);
  page.on("websocket", (ws) => {
    count.links++;
    const pending = new Map();
    let last = 0;
    ws.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.startsWith("42")) return;
      try {
        const [, id, raw] = /^42(\d+)(\[.*\])$/.exec(payload);
        const data = JSON.parse(raw);
        const type = data[1]?.type;
        if (
          !["sync", "watchExit"].includes(type) ||
          !isDeepStrictEqual(data, ["room:command", { type }]) ||
          pending.has(id)
        )
          return void count.errors++;
        pending.set(id, type);
        if (type === "watchExit") count.exit++;
      } catch {
        count.errors++;
      }
    });
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return void count.errors++;
      // 连接与心跳不属于业务帧。空席通知允许 null，任何实席推送均失败。
      if (!payload.startsWith("4") || /^4[01]/.test(payload)) return;
      try {
        const [, code, id, raw] = /^4([23])(\d*)(\[.*\])$/.exec(payload);
        const data = JSON.parse(raw);
        const push = code === "2";
        if (push) {
          if (!id && isDeepStrictEqual(data, ["room:state", null])) return;
          if (id || data.length !== 2 || data[0] !== "room:watch") return void count.errors++;
        } else {
          const type = pending.get(id);
          pending.delete(id);
          const expected = { ok: true, room: null };
          if (type === "sync")
            Object.assign(expected, { offers: lab.offers, scope: "full", viaDiscord: true });
          if (type === "sync" && data[0]?.watch) expected.watch = data[0].watch;
          if (!type || !isDeepStrictEqual(data, [expected])) return void count.errors++;
          if (!expected.watch) return;
        }
        const v = push ? data[1] : data[0].watch;
        if (
          Object.keys(v).sort().join(",") !== "epoch,packet,version" ||
          v.epoch < 1 ||
          v.version <= last ||
          v.packet?.game !== game ||
          v.packet?.self !== null ||
          !validate(v.packet, v.epoch, v.version) ||
          /"(?:roomId|gameId|stateVersion|baseVersion|actionVersion|members|displayName|actions|hand|legal|ownFuses|pending|peek|prediction|request|position|locked)":/.test(
            JSON.stringify(v.packet),
          ) ||
          hidden.some((value) => raw.includes(value))
        )
          return void count.errors++;
        last = v.version;
        if (push) {
          count.updates++;
          if (v.packet.phase === "playing") count.playing++;
          if (game === "fuse" && v.packet.frame.view.stage === "reinsert") count.reinserts++;
        } else count.sync++;
      } catch {
        count.errors++;
      }
    });
  });
  return count;
}

async function login(page, lab, watcher, link) {
  const authorize = "https://discord.com/oauth2/authorize";
  let redirects = 0;
  await page.context().route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site || url.origin === api) return route.continue();
    if (url.origin + url.pathname !== authorize) return route.abort();
    redirects++;
    return route.fulfill({ contentType: "text/html", body: "<title>合成上游</title>" });
  });
  await page.goto(link);
  await act(button(page, "使用 Discord 登录"), mobile);
  await page.waitForURL(`${authorize}**`);
  const callback = new URL(lab.issue(watcher.game, 0, page.url()));
  need(callback.origin + callback.pathname === api + webPaths.callback, "只允许隔离回调");
  const response = await page.goto(callback.href);
  need(
    (await response.request().redirectedFrom().response()).status() === 303 && redirects === 1,
    "首次登录只交换一次",
  );
  await page.waitForURL(`${site}/`);
  await rootOf(page).waitFor();
  const check = await page
    .context()
    .request.get(lab.front.target + webPaths.session, { maxRedirects: 0 });
  need(
    check.status() === 200 &&
      (await check.json()).user.displayName === watcher.identities[0].username,
    "观战人须为登录本人",
  );
}

async function stamp(page) {
  const [epoch, version] = await Promise.all(
    ["epoch", "version"].map(async (name) => {
      const key = `data-watch-${name}`;
      const raw = await page.locator(`[${key}]`).getAttribute(key);
      need(/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)), "观战代次或公开版缺失");
      return Number(raw);
    }),
  );
  return { epoch, version };
}
async function readOnly(page, plan) {
  const root = rootOf(page);
  await root.locator(".watch-caption").filter({ hasText: "只读观战" }).waitFor();
  await root.locator(".watch-scene[inert]").waitFor();
  await exitOf(page).waitFor();
  const contents = await page.locator("[data-watch-table]").evaluate((el) => {
    const controls = [...el.querySelectorAll("button,a,input,select,[role=button]")].filter(
      (node) => !node.closest("[inert]"),
    );
    if (controls.length !== 1 || controls[0].textContent.trim() !== "退出观战") return null;
    return [
      el.textContent,
      ...[...el.querySelectorAll("[aria-label]")].map((node) => node.ariaLabel),
    ].join(" ");
  });
  const forbidden =
    ".d-controls,.m-hand,.m-exchange,.moves,.fw-hand,.fw-note,.fw-actions,.fh-hand button,.fh-options,.fh-wire,.fh-moves button,.x-grid button:enabled";
  need(
    !(await root.locator(forbidden).count()) &&
      !(await page.locator("main.waiting,main.catalog,.v-profile,dialog[open]").count()) &&
      contents !== null &&
      !plan.identities.some((p) => contents.includes(p.id) || contents.includes(p.username)),
    "观战页不含身份或行动入口",
  );
}
async function opening(page, plan) {
  await readOnly(page, plan);
  const root = rootOf(page);
  const clock = root.locator(clocks[game]);
  await clock.waitFor();
  need(/\d/.test(await clock.innerText()), "缺少行动截止");
  const [marker, amount] = {
    x1: [".x-grid .xv-man", 32],
    d1: [".watch-cards .dv-back", 51],
    m1: [".mj-rack .mj-back", 53],
    m2: [".mj-rack .mj-back", 53],
    fog: [".fh-fan .back,.fh-hand .back", 20],
    fuse: [".fw-orbit .v-seat", plan.count],
  }[game];
  need((await root.locator(marker).count()) === amount, "开局棋盘或公开牌背数量不符");
  if (game === "x1") need(!(await root.locator(".xv-end").count()), "新局仍有上一步");
  for (const control of [exitOf(page), root.locator(".watch-caption"), clock]) {
    need(
      await control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          r.width > 0 &&
          r.height > 0 &&
          r.left >= -1 &&
          r.top >= -1 &&
          r.right <= innerWidth + 1 &&
          r.bottom <= innerHeight + 1 &&
          (el.tagName !== "BUTTON" ||
            (!el.disabled &&
              r.width >= 44 &&
              r.height >= 44 &&
              el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))))
        );
      }),
      "观战状态、时钟或退出按钮被遮挡",
    );
  }
  return stamp(page);
}

async function checkInput(page, plan) {
  const first = await opening(page, plan);
  const viewport = page.viewportSize();
  if (mobile) {
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await opening(page, plan);
    await page.setViewportSize(viewport);
    await opening(page, plan);
  }
  const target = rootOf(page)
    .locator(
      {
        x1: '.x-grid button[aria-label^="b2 "]',
        d1: ".watch-cards .dv-back",
        m1: ".mj-dial",
        m2: ".mj-dial",
        fog: ".fh-hand .back",
        fuse: ".fw-deck",
      }[game],
    )
    .first();
  const box = await target.boundingBox();
  need(box?.height > 0 && box.width > 0, "缺少公开牌面");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  need(x > 0 && y > 0 && x < viewport.width && y < viewport.height, "观战牌桌超出屏幕");
  if (mobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  const scene = rootOf(page).locator(".watch-scene");
  need(
    await scene.evaluate((el) => {
      el.querySelector(".v-seat-button, .fh-tools button")?.focus({ preventScroll: true });
      return (
        !el.contains(document.activeElement) &&
        !el.querySelector('.x-grid [aria-pressed="true"], .fh-hand [aria-pressed="true"]')
      );
    }),
    "观战不能聚焦、选牌或选子",
  );
  await readOnly(page, plan);
  need((await stamp(page)).epoch === first.epoch, "转屏不换局");
}

// 观众的新连接序号可以从头起算。比较实际牌面、行动方、公开描述和剩余时长，
// 不能把短断期间保留的旧 DOM 或只恢复了外层标题当成接回成功。
async function reading(page) {
  const root = rootOf(page);
  if (game === "x1")
    await root.locator('.x-grid button.xv-end[aria-label^="g7 "] .xv-man').waitFor();
  if (game === "fog") await root.locator(".fh-claim").filter({ hasText: /1 张/ }).waitFor();
  if (game === "d1") await root.locator(".dv-trick .dv-paper:only-child").waitFor();
  const clock = root.locator(clocks[game]);
  await clock.waitFor();
  const time = (await clock.textContent()).trim().match(/^(?:(\d+):)?(\d+)(?:\s*秒)?$/);
  need(time, "未恢复行动时钟");
  const left = Number(time[1] ?? 0) * 60 + Number(time[2]);
  const status = await root.locator(".watch-caption strong").textContent();
  const board = (await root.locator(".watch-description").textContent()).replace(
    /^同步时剩余 \d+ 秒，?/,
    "",
  );
  return { left, status, board };
}

async function reconnect(page, wire, players, plan) {
  const start = await reading(page);
  const began = performance.now();
  async function check() {
    await page.locator(".link-recovery").waitFor({ state: "hidden" });
    await readOnly(page, plan);
    const next = await reading(page);
    need(
      next.status === start.status &&
        next.board === start.board &&
        next.left > 0 &&
        next.left <= start.left &&
        Math.abs(start.left - next.left - (performance.now() - began) / 1000) < 2,
      "接回时公开画面或行动时钟不连续",
    );
    return next.left;
  }
  const missing = () => [...streams].filter((s) => !players.has(s) && !s.destroyed);
  need(missing().length === 1, "应只有一个新增观战连接");
  const [old] = missing();
  let n = wire.sync;
  stage = "观战短断及自动同步";
  const resident = await page.locator("[data-watch-table]").elementHandle();
  old.destroy();
  await page.locator(".link-recovery[role=status]").waitFor();
  await until(() => wire.sync > n && missing().length === 1);
  need(missing()[0] !== old, "未更换观战连接");
  const recovered = await check();
  need(await resident.evaluate((el) => el.isConnected), "短断时观战原页被替换");
  await resident.dispose();
  if (game === "x1" || game === "fog") {
    await delay(1150);
    need((await check()) < recovered, "公开行动后重连未继续走秒");
  }
  stage = "清除入口后重新载入";
  n = wire.sync;
  need(page.url() === `${site}/`, "个人链接仍驻留地址栏");
  await page.reload();
  await until(() => wire.sync > n && missing().length === 1);
  await check();
  need(
    [...players].every((s) => streams.has(s) && !s.destroyed),
    "观战恢复不能重连玩家",
  );
}

// 在第二手已同步后，由刚走过的黑方申请，红方拒绝，双方始终走原棋谱。
async function privateUndo(ctx, page, wire, rows) {
  const first = await stamp(page);
  const before = { ...wire };
  const n = rows.length;
  const red = ctx.pages[ctx.first],
    black = ctx.pages[1 - ctx.first];
  const press = (p, name) => act(button(p.locator(".x-panel"), name), ctx.isTouchPage(p));
  await press(black, "悔棋");
  await press(black, "确认悔棋");
  await button(red, "拒绝").waitFor();
  await press(red, "拒绝");
  await button(red, "拒绝").waitFor({ state: "detached" });
  await button(black, "认输").waitFor();
  await until(() => rows.length >= n + 2);
  await delay(150);
  const now = await stamp(page);
  need(
    rows.length === n + 2 &&
      rows.slice(n).every((r) => r.event.kind === "act") &&
      wire.updates === before.updates &&
      wire.sync === before.sync &&
      now.epoch === first.epoch &&
      now.version === first.version,
    "悔棋申请或答复改变了观战公开版",
  );
}

async function round(ctx, page, wire, plan, rows, players, finishView) {
  const stable = ctx.checkpoint();
  const n = rows.length;
  stage = "公开开局、时钟及不可操作";
  const links = wire.links;
  await checkInput(page, plan);
  need(wire.links === links, "转屏不应重建连接");
  // 麻将响应和工坊私下选人窗内不插入重载。
  const afterAction = ["x1", "fog", "d1"].includes(game);
  if (!afterAction) await reconnect(page, wire, players, plan);
  stable();
  need(rows.length === n, "观战发起、点按或重连改变了桌内记录");
  const initial = await stamp(page);
  const pushes = wire.updates;
  const root = rootOf(page);
  stage = "玩家出手及观战公开更新";
  let openingCard;
  if (party) {
    if (game === "fuse") {
      const hand = ctx.pages[ctx.first].locator(".party-table .fw-hand button:not(.fw-defuse)");
      const kind = await hand
        .first()
        .evaluate((el) => ["fw-peek", "fw-predict"].find((name) => el.classList.contains(name)));
      if (kind) openingCard = { page: ctx.pages[ctx.first], kind };
    }
    await checkPartyOpening(ctx);
    if (game === "fog") {
      await root.locator(".fh-claim").filter({ hasText: /1 张/ }).waitFor();
      need(
        (await root.locator(".fh-backs .back").count()) === 1 &&
          !(await root.locator(".fh-reveal").count()),
        "质疑前只显示声明和牌背",
      );
    }
  } else {
    await checkRotation(ctx);
    const evidence = {
      x1: '.x-grid button.xv-end[aria-label^="g7 "] .xv-man',
      d1: ".dv-trick .dv-paper",
      m1: ".mj-river-grid .mj-latest",
      m2: '.m-table[data-stage="declare"]',
    };
    await root.locator(evidence[game]).first().waitFor();
  }
  // 工坊第一张若进入私下选人，公开更新会推迟到操作完成后。
  if (game !== "fuse") {
    const changed = await stamp(page);
    need(
      changed.epoch === initial.epoch && changed.version > initial.version && wire.updates > pushes,
      "公开行动未到达原观战页",
    );
  }
  if (game === "x1") {
    stage = "悔棋申请与拒绝仅双方可见";
    await privateUndo(ctx, page, wire, rows);
  }
  if (afterAction) {
    const verify = ctx.checkpoint();
    const prior = rows.length;
    await reconnect(page, wire, players, plan);
    verify();
    need(prior === rows.length, "观众短断触发了玩家掉线或额外指令");
  }
  stage = "自然终局";
  if (party) {
    let sawCut = false;
    const cut = async () => {
      await root
        .locator(".watch-caption strong")
        .filter({ hasText: /号位剪线/ })
        .waitFor();
      await root.locator(".fh-reveal .fh-flip").first().waitFor();
      await readOnly(page, plan);
      sawCut = true;
    };
    const coverage = await finishParty(
      ctx,
      (step) => {
        stage = step;
      },
      finishView,
      openingCard,
      game === "fog" ? cut : undefined,
    );
    need(game !== "fog" || sawCut, "本局未核验观众的剪线和翻牌画面");
    return coverage;
  } else {
    // 让双方在观众断网时完成一手。只靠保留原棋盘或等下一次推送不能通过。
    let resumed = false;
    const before = { ...wire };
    const onPosition = async (ply, last) => {
      if (ply === 2) {
        stage = "观众离线时玩家继续落子";
        const extra = [...streams].filter((s) => !players.has(s) && !s.destroyed);
        need(extra.length === 1, "观战连接数量异常");
        await page.context().setOffline(true);
        extra[0].destroy();
        await page.locator(".link-recovery[role=status]").waitFor();
      } else if (ply === 3) {
        stage = "观众联网后同步到第三手";
        need(
          last === "e2b2" && wire.sync === before.sync && wire.updates === before.updates,
          "离线观众不应提前收到第三手",
        );
        await root.locator('.x-grid button.xv-end[aria-label^="g7 "] .xv-man').waitFor();
        await page.context().setOffline(false);
        await until(() => wire.sync > before.sync);
        await root.locator('.x-grid button.xv-end[aria-label^="b2 "] .xv-man').waitFor();
        await root.locator(".watch-caption strong").filter({ hasText: "黑方行棋" }).waitFor();
        await readOnly(page, plan);
        need(
          wire.sync === before.sync + 1 && wire.updates === before.updates,
          "恢复应仅用一次同步追上棋局",
        );
        resumed = true;
        stage = "自然终局";
      }
    };
    const result = await finish[game](game === "x1" ? { ...ctx, onPosition } : ctx);
    need(game !== "x1" || resumed, "未确认断线期间的落子");
    need(
      game === "x1" ? result.plies === 23 && result.winner === "red" : result.finished,
      "未自然终局",
    );
    await finishView(ctx, "finished");
    stage = "原房逐席再开";
    await rematch(ctx);
    await finishView(ctx, "rematch");
  }
}

async function observe(ctx, lab, bot, plan, team, watcher) {
  const { roomId, rows } = team;
  const viewer = watcher.identities[0].id;
  const browser = ctx.pages[0].context().browser();
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  context.setDefaultTimeout(10000);
  try {
    const page = await context.newPage();
    const wire = countWire(page, lab, plan);
    stage = "逐席准备并开局";
    const { first, seats } = await checkFreeV2({ ...ctx, six: true, shared: true });
    const players = new Set(streams);
    need(seats === plan.count && players.size === seats, "开局实到玩家不符");
    const stable = ctx.checkpoint();
    const n = rows.length;
    stage = "同区浏览和本人观战链接";
    const link = await invitation(bot, plan, team, viewer);
    const reads = bot.stats.reads;
    stage = "独立观众授权返回";
    await login(page, lab, watcher, link);
    await until(() => wire.sync > 0);
    stable();
    need(rows.length === n, "观众不得到场或占席");
    checkQueries(lab, seats + 1, stage);
    let ended;
    let restarted = false;
    const finishView = async (_, phase) => {
      const root = rootOf(page);
      if (phase === "finished") {
        stage = "终局仍可看牌且不列入目录";
        await root
          .locator(".watch-caption strong")
          .filter({ hasText: /本局已结束|号位获胜|本局无胜者/ })
          .waitFor();
        await readOnly(page, plan);
        ended = await stamp(page);
        need(wire.playing > 0, "缺少终局前的观战公开推送");
        const list = await bot.dispatch(viewer, "watchList", { game });
        need(list.status === "ok" && !list.spectating.length && wire.updates > 0, "终局目录异常");
      } else {
        stage = "原房再开后自动更新观战";
        need(phase === "rematch" && ended, "再开前没有结束画面");
        await root
          .locator(".watch-caption strong")
          .filter({ hasText: /行棋|叫地主|出牌|换三张|行动/ })
          .waitFor();
        const next = await opening(page, plan);
        need(next.epoch > ended.epoch, "再开仍沿用上局代次");
        restarted = true;
      }
    };
    const coverage = await round({ ...ctx, first }, page, wire, plan, rows, players, finishView);
    need(restarted && wire.errors === 0 && wire.exit === 0, "观战未完整同步或发出其他命令");
    if (game === "fuse") {
      need(coverage.inserts > 0 && wire.reinserts === coverage.inserts, "放回阶段漏帧或重复");
    }
    stage = "本人退出观战及重载不回流";
    const verify = ctx.checkpoint();
    const after = rows.length;
    await act(exitOf(page), mobile);
    const lobby = page.locator("main.catalog");
    await lobby.waitFor();
    const count = wire.sync;
    const updates = wire.updates;
    await page.reload();
    await lobby.waitFor();
    need(
      wire.sync === count &&
        wire.updates === updates &&
        wire.exit === 1 &&
        wire.errors === 0 &&
        !(await page.locator("[data-watch-table], main.waiting, .club.playing").count()) &&
        (await page.locator(".person bdi").textContent()) === watcher.identities[0].username,
      "退出后必须回本人大厅且不再订阅",
    );
    const mine = await bot.dispatch(viewer, "mine");
    const owners = plan.identities.map((p) => lab.accounts.get(p.id)?.accountId);
    const audience = lab.accounts.get(viewer)?.accountId;
    need(audience && !owners.includes(audience), "观众与玩家不得共用账号");
    const same = (row) =>
      row.members.length === seats && row.members.every((m) => owners[m.seat] === m.id);
    verify();
    need(
      rows.length === after &&
        lab.logs.size === 1 &&
        lab.logs.get(roomId) === rows &&
        rows.slice(n - 1).every(same) &&
        rows.every((r) => r.receipts.every((t) => owners.includes(t.owner))) &&
        new Set(rows.map((r) => r.event.gameId).filter(Boolean)).size === 2 &&
        mine.status === "no_room" &&
        bot.stats.reads === reads &&
        [...players].every((s) => streams.has(s) && !s.destroyed),
      "玩家席位、房间、命令回执或身份查询异常",
    );
    return {
      game,
      mobile,
      seats,
      publicPushes: wire.updates,
      inPlayPushes: wire.playing,
      ...(game === "x1" ? { caughtUpPly: 3 } : {}),
      ...(party ? { coverage } : {}),
      watchSyncs: wire.sync,
      rematch: true,
      exits: wire.exit,
      ...checkQueries(lab, seats + 1, stage),
    };
  } finally {
    await context.close();
  }
}

const service = friendService();
try {
  const report = await withFour(
    (lab) =>
      withTeamBot(lab, service, async (bot) => {
        const plan = lab.plans.find((p) => p.game === game);
        const watcher = lab.plans.find((p) => p.game !== game);
        need(
          plan && watcher && lab.plans.length === 6 && lab.viaDiscord,
          "仅接受六款 Discord 合成装配",
        );
        stage = "合成建队及房主允许本区观战";
        const team = await prepareTeam(lab, bot, plan);
        await openWatch(bot, plan, team, watcher.identities[0].id);
        stage = "玩家本人入座";
        return playFriends(
          lab,
          game,
          (i) => {
            checkArrival(lab, plan, team.rows, i);
            return team.locators[i];
          },
          (ctx) => {
            checkArrival(lab, plan, team.rows, plan.count);
            return observe(ctx, lab, bot, plan, team, watcher);
          },
        );
      }),
    {
      six: true,
      friend: service.friend,
      roomUpgrade: upgrade,
      loopback: (app, observe, upgrade) =>
        loopback(app, observe, upgrade, "apps/web/.cache/six-client"),
    },
  );
  service.checkClosed();
  console.log(JSON.stringify(report));
} catch (error) {
  const trace = error?.stack?.match(
    /(?:friend-(?:watch|cases|team)|room[s]?|players|party-opening|browser|rotation|continue|finish|rematch)\.mjs:\d+:\d+/g,
  );
  console.error(game, mobile ? "手机" : "桌面", stage, "未通过", trace?.join(" ") ?? "");
  process.exitCode = 1;
}

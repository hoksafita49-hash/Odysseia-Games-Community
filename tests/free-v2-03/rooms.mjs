// 仅供测试在隔离环境调用。独立上下文已合成登录，禁用跟踪、录像及 API 调试输出。
// 不导出邀请、页面文本或网络内容。页面与上下文始终由调用方负责回收。
const games = {
  x1: ["中国象棋", 2, chess],
  d1: ["斗地主", 3, cards],
  m1: ["大众麻将", 4, mahjong],
  m2: ["四川麻将", 4, mahjong],
};
const sixGames = {
  ...games,
  fuse: ["炸弹猫", 5, party],
  fog: ["骗子酒馆", 4, party],
};
const timeout = 12_000;
const visible = (item) => item.waitFor({ state: "visible", timeout });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const invite = (page) => page.locator("main.waiting input.club-field[readonly]");

function check(value) {
  if (!value) throw Error("页面状态不符");
}

// 触屏电脑也可能有多个触点。输入方式只取本批宿主创建上下文时的设置。
export function inputFor(ctx) {
  const modes = new Map();
  for (const page of ctx.pages) {
    check(ctx.isIsolatedPage(page) === true);
    const mobile = ctx.isTouchPage(page);
    check(typeof mobile === "boolean");
    modes.set(page, mobile);
  }
  return (page) => {
    check(modes.has(page) && ctx.isIsolatedPage(page) === true);
    return modes.get(page);
  };
}

async function pressWith(touch, signal, page, root, name) {
  signal?.throwIfAborted();
  const target = button(root, name).and(page.locator("button:enabled"));
  await visible(target);
  signal?.throwIfAborted();
  if (touch(page)) await target.tap({ timeout });
  else await target.press("Enter", { timeout });
  signal?.throwIfAborted();
}

async function lobby(page, site, title, press, shared, catalogGames) {
  check(new URL(page.url()).origin === site.origin);
  const enter = button(page, "进入大厅");
  const catalog = page.locator("main.catalog");
  await visible(enter.or(catalog).first());
  if (await enter.isVisible()) await press(page, page, "进入大厅");
  await visible(catalog.getByRole("heading", { name: "首发游戏", exact: true }));
  const names = shared ? Object.values(catalogGames).map(([name]) => name) : [title];
  for (const name of names) {
    await visible(button(catalog, name + "创建房间").and(page.locator("button:enabled")));
  }
  if (shared) check((await catalog.locator("article.free-entry").count()) === names.length);
}

async function create(page, game, title, press) {
  await press(page, page.locator("main.catalog"), title + "创建房间");
  const dialog = page.getByRole("dialog", { name: "创建私人房间", exact: true });
  await visible(dialog);
  check(
    await dialog
      .locator('input[name="free-game"][value="' + game.toUpperCase() + '"]')
      .isChecked({ timeout }),
  );
  await press(page, dialog, "创建免费房间");
}

// 只在隔离房主页面使用内存替身。先拒绝，再核对复制内容，不接触系统剪贴板。
async function checkCopy(page, press) {
  const field = invite(page);
  await visible(field);
  const area = page.locator("main.waiting .invite-area");
  const status = area.getByRole("status");
  await field.evaluate((input) => {
    let count = 0;
    const clipboard = Object.freeze({
      async writeText(value) {
        if (++count === 1) throw new Error("测试手动复制");
        if (count !== 2 || !input.isConnected || !value || value !== input.value)
          throw new Error("复制内容不符");
      },
    });
    Object.defineProperty(navigator, "clipboard", { value: clipboard });
    if (navigator.clipboard !== clipboard) throw new Error("需要隔离剪贴板");
  });
  await press(page, area, "复制邀请链接");
  await visible(status.filter({ hasText: /^请选中链接手动复制$/ }));
  await field.focus();
  check(
    await field.evaluate(
      (el) =>
        document.activeElement === el &&
        el.selectionStart === 0 &&
        el.selectionEnd === el.value.length &&
        el.value.length > 0,
    ),
  );
  await press(page, area, "复制邀请链接");
  await visible(status.filter({ hasText: /^已复制邀请链接$/ }));
}

async function join(host, guest, site, press, signal) {
  await visible(invite(host));
  const value = await invite(host).inputValue({ timeout });
  const link = new URL(value);
  check(
    link.origin === site.origin &&
      !link.username &&
      !link.password &&
      link.pathname === "/invite" &&
      !link.search &&
      /^#locator=[a-zA-Z0-9_-]{22,128}$/.test(link.hash),
  );
  await press(guest, guest.locator("main.catalog"), "加入房间");
  const dialog = guest.getByRole("dialog", { name: "加入房间", exact: true });
  signal?.throwIfAborted();
  await dialog.getByLabel("粘贴好友发来的邀请链接", { exact: true }).fill(value, { timeout });
  await press(guest, dialog, "接受邀请");
}

async function seated(page, index, title, size, count, origin, fromDiscord = false) {
  const room = page.locator("main.waiting");
  await visible(room.getByRole("heading", { name: title, exact: true }));
  await visible(room.locator("p").filter({ hasText: "已入座 " + count + " / " + size }));
  const here = new URL(page.url());
  check(
    here.origin === origin && !here.hash && !here.search && (index === 0 || here.pathname === "/"),
  );
  check((await room.locator(".chairs li").count()) === size);
  const waiting = room.locator(".chairs li small").filter({ hasText: /未准备$/ });
  await visible(waiting.nth(count - 1));
  check((await waiting.count()) === count);
  check(
    (await room
      .locator(".chairs li > strong")
      .filter({ hasText: /（我）$/ })
      .count()) === 1,
  );
  check(
    (await room
      .locator(".chairs li")
      .nth(index)
      .locator("strong")
      .filter({ hasText: /（我）$/ })
      .count()) === 1,
  );
  const canInvite = index === 0 && count < size;
  if (canInvite && !fromDiscord) await visible(invite(page));
  else
    check((await invite(page).count()) === 0 && (await button(page, "复制邀请链接").count()) === 0);
  if (fromDiscord) {
    const hint = room.getByText(/在原 Discord 面板打开「我的房间」/);
    if (canInvite) await visible(hint);
    else check((await hint.count()) === 0);
  }
}

async function ready(pages, press) {
  for (const [index, page] of pages.entries()) {
    await press(page, page.locator("main.waiting"), "准备");
    if (index + 1 === pages.length) return;
    await visible(button(page, "取消准备"));
    await Promise.all(
      pages.map(async (peer) => {
        const done = peer.locator(".chairs li small").filter({ hasText: /已准备$/ });
        await visible(done.nth(index));
        check((await done.count()) === index + 1);
      }),
    );
  }
}

async function party(page, game) {
  const root = page.locator(".club .party-table");
  const fuse = game === "fuse";
  const hand = root.locator(fuse ? ".fw-hand button" : ".fh-hand button");
  await visible(hand.first());
  check((await hand.count()) === (fuse ? 8 : 5));
  return (await root.locator(fuse ? ".fw-actions" : ".fh-moves .fh-gold").count()) === 1;
}

async function chess(page) {
  const table = page.locator(".xv2");
  await visible(
    table.locator(".xv-message [role=status]").filter({
      hasText: /^(轮到你了，请选棋子|等待对方走棋)$/,
    }),
  );
  check((await table.locator(".x-grid button").count()) === 90);
  check((await table.locator(".x-grid .xv-man").count()) === 32);
  check((await table.locator(".xv-player time").count()) === 2);
  await visible(table.locator(".xv-red.current time"));
  const red = (await table.locator(".xv-bottom.xv-red").count()) === 1;
  await visible(
    table.locator(".xv-bottom .v-role").filter({ hasText: red ? /^红方 · 我$/ : /^黑方 · 我$/ }),
  );
  await visible(
    table
      .locator(".xv-message [role=status]")
      .filter({ hasText: red ? "轮到你了，请选棋子" : "等待对方走棋" }),
  );
  check((await table.locator(".x-grid button:enabled").count()) > 0 === red);
  return red;
}

async function cards(page) {
  const table = page.locator(".d-table.dv-root");
  const status = table.locator(".d-stage [role=status]");
  await visible(status.filter({ hasText: /^(轮到你叫地主|等待其他玩家)$/ }));
  check((await table.locator(".dv-seat").count()) === 3);
  check((await table.locator(".dv-seat .v-seat.current").count()) === 1);
  await visible(table.locator(".d-controls .d-hand"));
  check((await table.locator(".d-hand > button:disabled").count()) === 17);
  const caller = (await table.locator(".dv-seat.near .v-seat.current").count()) === 1;
  if (caller) {
    await visible(status.filter({ hasText: "轮到你叫地主" }));
    for (const name of ["叫地主", "不叫"]) {
      const choice = button(table, name);
      await visible(choice);
      check(await choice.isEnabled());
    }
  } else {
    await visible(status.filter({ hasText: "等待其他玩家" }));
    check((await table.locator(".d-controls .moves button").count()) === 0);
  }
  return caller;
}

async function mahjong(page, key) {
  const exchange = key === "m2";
  const table = page.locator(
    exchange ? '.m-sichuan[data-stage="exchange"]' : '.m-table[data-stage="turn"]',
  );
  const status = table.locator(".m-bar [role=status]");
  await visible(table.locator(".m-hand"));
  await visible(table.locator(".mj-dial time"));
  check((await table.locator(".m-seat").count()) === 4);
  const dealer =
    (await table.locator(".m-seat.mj-pos-0 .v-role").filter({ hasText: /^庄 ·/ }).count()) === 1;
  check((await table.locator(".m-hand > button").count()) === (dealer ? 14 : 13));
  if (exchange) {
    await visible(status.filter({ hasText: /^换三张 · 同门 0 \/ 3$/ }));
    check(await button(table, "重选").isDisabled());
  } else {
    await visible(status.filter({ hasText: dealer ? /^请选择操作$/ : /^等待其他玩家$/ }));
    check((await table.locator(".m-seat.current").count()) === 1);
    check(((await table.locator(".m-seat.mj-pos-0.current").count()) === 1) === dealer);
  }
  check((await table.locator(".m-hand > button:enabled").count()) > 0 === (exchange || dealer));
  if (exchange || dealer) check(await button(table, "确认").isDisabled());
  else check((await table.locator(".m-bar .moves button").count()) === 0);
  return dealer;
}

// 两个入口都在任何页面操作前校验整组。逻辑站点只接受宿主逐页同步确认。
export function isolatedSite({ pages, site, isIsolatedPage }, size) {
  check(
    Array.isArray(pages) &&
      pages.length === size &&
      new Set(pages.map((p) => p.context())).size === size,
  );
  const base = new URL(site);
  check(
    base.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) &&
      base.port &&
      !base.username &&
      !base.password &&
      !base.search &&
      !base.hash,
  );
  if (base.port === "5173") {
    check(site === "http://127.0.0.1:5173" && typeof isIsolatedPage === "function");
    for (const page of pages) check(isIsolatedPage(page) === true);
  } else {
    check(!["3000", "55521", "56521", "55501", "56501", "55511", "56511"].includes(base.port));
  }
  for (const page of pages) {
    const current = new URL(page.url());
    check(
      current.origin === base.origin &&
        !current.search &&
        !current.hash &&
        !current.username &&
        !current.password,
    );
  }
  return base;
}

export async function checkFreeV2(ctx) {
  let stage = "隔离输入";
  try {
    const { game = "x1", pages } = ctx;
    const key = game.toLowerCase();
    const catalogGames = ctx.six === true ? sixGames : games;
    check(Object.hasOwn(catalogGames, key));
    const [title, capacity, verify] = catalogGames[key];
    const size = key === "fuse" ? pages.length : capacity;
    check(size >= 2 && size <= capacity);
    const url = isolatedSite(ctx, size);
    const press = pressWith.bind(null, inputFor(ctx), ctx.signal);
    const [host] = pages;
    if (ctx.fromDiscord === true) {
      stage = "私服定向入座及邀请范围";
      await Promise.all(
        pages.map((p, index) => seated(p, index, title, capacity, size, url.origin, true)),
      );
    } else {
      stage = "进入大厅";
      await Promise.all(
        pages.map((p) => lobby(p, url, title, press, ctx.shared === true, catalogGames)),
      );
      stage = "房主建房";
      await create(host, key, title, press);
      if (ctx.shared === true) {
        stage = "房主复制邀请与手动退路";
        await checkCopy(host, press);
      }
      for (let i = 0; i < size; ++i) {
        if (i) {
          stage = "第 " + (i + 1) + " 席加入";
          await join(host, pages[i], url, press, ctx.signal);
        }
        stage = "入座与邀请可见范围 " + (i + 1) + "/" + size;
        await Promise.all(
          pages
            .slice(0, i + 1)
            .map((p, index) => seated(p, index, title, capacity, i + 1, url.origin)),
        );
      }
    }
    stage = "逐席准备";
    await ready(pages, press);
    stage = "开局及各席操作区";
    // 红方、首叫者或庄家各一席。换三张时四席都能选牌。
    const primary = await Promise.all(
      pages.map(async (p) => {
        await visible(
          p.locator(".club.playing .club-bar").getByText(title + " · 免费私房", { exact: true }),
        );
        const active = await verify(p, key);
        check(
          (await p.locator("main.waiting, .club [role=alert], .club dialog[open]").count()) === 0,
        );
        return active;
      }),
    );
    check(primary.filter(Boolean).length === 1);
    const opened = { game: key, seats: size, inviteRemoved: true, started: true };
    // 仅六款试桌复用上面已核过的公开先手标识。四川换三张时四席同时选。
    return ctx.six === true ? { ...opened, first: primary.indexOf(true) } : opened;
  } catch (error) {
    if (ctx?.signal?.aborted && error === ctx.signal.reason) throw error;
    // 不将可能含邀请链接、身份或牌面的 Playwright 调用日志传出。
    throw Error("免费私房验收未通过 · " + stage);
  }
}

export const checkX1 = (options) => checkFreeV2({ ...options, game: "x1" });

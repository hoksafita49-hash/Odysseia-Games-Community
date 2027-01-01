// 紧接 checkFreeV2(ctx) 调用。仅操作已入局页面，不产生额外连接。
// rotate(page) 应原地互换手机视口的长短边。可选 countActs(page) 仅返回本端累计 act 笔数。
import { setTimeout as delay } from "node:timers/promises";
import { inputFor, isolatedSite } from "./rooms.mjs";

const timeout = 4500;
const visible = (node) => node.waitFor({ state: "visible", timeout });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const one = async (pages, selector) => {
  const matches = await Promise.all(pages.map((page) => page.locator(selector).count()));
  check(matches.reduce((n, count) => n + count, 0) === 1);
  return pages[matches.indexOf(1)];
};

function check(ok) {
  if (!ok) throw Error("状态异常");
}

async function swap(page) {
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: height, height: width });
}

// 先核真实命中点和边界，不允许 Playwright 自动滚屏掩盖越界或遮挡。
async function exposed(node) {
  await visible(node);
  check(
    await node.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.left >= -1 &&
        r.top >= -1 &&
        r.right <= innerWidth + 1 &&
        r.bottom <= innerHeight + 1 &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      );
    }),
  );
}

async function hitWith(touch, page, node) {
  await exposed(node);
  check(await node.isEnabled({ timeout }));
  if (touch(page)) await node.tap({ timeout });
  else await node.click({ timeout });
}

async function seconds(clock) {
  const text = (await clock.innerText({ timeout })).trim();
  const parts = /^(?:(\d+):)?(\d{1,2})(?:\s*秒)?$/.exec(text);
  check(parts);
  const value = Number(parts[1] ?? 0) * 60 + Number(parts[2]);
  check(value > 0);
  return value;
}

async function run(ctx, game, size, exercise) {
  const { pages, rotate = swap, countActs } = ctx;
  let stage = "输入";
  let rotations = 0;
  const issues = new Set();
  const step = (name) => {
    stage = name;
  };
  const count = async (page) => {
    if (!countActs) return;
    const n = await countActs(page);
    check(Number.isSafeInteger(n) && n >= 0);
    return n;
  };
  // select 只做本地选择，verify 在旋转前后核对同一合法选择和相同公开局面。
  async function play(touch, { page, root, clock, select, verify, submit, feedback }) {
    const mobile = touch(page);
    const before = await count(page);
    const mounted = await root.elementHandle({ timeout });
    try {
      step("选中");
      await select();
      await verify();
      if (mobile) {
        const initial = page.viewportSize();
        step("选中后零写入");
        check((await count(page)) === before);
        let last = await seconds(clock);
        for (const leg of ["转屏", "转回"]) {
          step(leg + "方向");
          const start = performance.now();
          const first = last;
          await rotate(page);
          const after = page.viewportSize();
          const wide =
            leg === "转屏" ? initial.width < initial.height : initial.width > initial.height;
          check(after.width !== after.height && after.width > after.height === wide);
          if (leg === "转回")
            check(after.width === initial.width && after.height === initial.height);
          await page.waitForFunction((expected) => innerWidth > innerHeight === expected, wide, {
            timeout,
          });
          rotations++;
          for (let i = 0; i < 2; i++) {
            if (i) await delay(1250);
            step(leg + "后保局及选择");
            check(await mounted.evaluate((el) => el.isConnected));
            await verify();
            step(leg + "后零写入");
            check((await count(page)) === before);
            step(leg + "后倒计时");
            const now = await seconds(clock);
            if (now > last) issues.add(leg + "后倒计时回增");
            last = now;
          }
          const elapsed = (performance.now() - start) / 1000;
          if (first === last) issues.add(leg + "后未观察到走秒");
          if (Math.abs(first - last - elapsed) > 2) issues.add(leg + "后剩余时间不连续");
        }
      }
      step("提交前零写入");
      check((await count(page)) === before);
      step("提交");
      await submit();
      step("提交后反馈");
      await feedback();
      if (countActs) check((await count(page)) === before + 1);
    } finally {
      await mounted.dispose();
    }
  }

  try {
    isolatedSite(ctx, size);
    const touch = inputFor(ctx);
    for (const p of pages) await visible(p.locator(".club.playing"));
    const devices = pages.map(touch);
    check(devices.every((mobile, i) => mobile === (i % 2 === 1)));
    await exercise({ pages, play: play.bind(null, touch), hit: hitWith.bind(null, touch), step });
    step("手机未实际转屏");
    check(rotations > 0);
  } catch {
    // 禁止透传可能含手牌、个人资料和邀请的调用日志。
    throw Error([game, stage, ...issues].join(" · "));
  }
  if (issues.size) throw Error([game, "已验证提交反馈", ...issues].join(" · "));
  return { game, rotations, feedback: true, actCountChecked: !!countActs };
}

async function chess({ pages, play, hit, step }) {
  for (const [ply, from, to] of [
    [1, "b2", "e2"],
    [2, "h9", "g7"],
  ]) {
    step("定位行棋方");
    const page = await one(pages, ".xv-bottom.current");
    const root = page.locator(".xv2");
    const cell = (coord) => root.locator('.x-grid button[aria-label^="' + coord + ' "]');
    const selected = cell(from);
    const dest = cell(to);
    const verify = async () => {
      await visible(root.getByText("请选择落点", { exact: true }));
      check((await root.locator(".x-grid [aria-pressed=true]").count()) === 1);
      check((await selected.getAttribute("aria-pressed", { timeout })) === "true");
      check(await dest.evaluate((el) => el.classList.contains("target")));
      await exposed(selected);
      await exposed(dest);
      for (const p of pages) {
        await visible(
          p.locator(".xv-message small").filter({ hasText: new RegExp("^" + (ply - 1) + " 手") }),
        );
      }
    };
    await play({
      page,
      root,
      clock: root.locator(".xv-bottom.current time"),
      select: () => hit(page, selected),
      verify,
      submit: () => hit(page, dest),
      feedback: () =>
        Promise.all(
          pages.map(async (p) => {
            const message = p.locator(".xv-message");
            await visible(message.getByText(ply + " 手 " + from + " → " + to, { exact: true }));
            await visible(
              message.getByText(p === page ? "等待对方走棋" : "轮到你了，请选棋子", {
                exact: true,
              }),
            );
            await visible(p.locator('.x-grid button.xv-end[aria-label^="' + to + ' "] .xv-man'));
            check((await p.locator(".x-grid [aria-pressed=true]").count()) === 0);
          }),
        ),
    });
  }
}

export const checkX1Rotation = (ctx) => run(ctx, "x1", 2, chess);

// 只保留选中的 DOM 节点，换屏后必须仍指向原选择，既不取牌面也不记录牌号。
async function keepSelection(hand, count) {
  const chosen = hand.locator('button[aria-pressed="true"]');
  const items = await chosen.elementHandles();
  return {
    async verify() {
      check(items.length === count && (await chosen.count()) === count);
      for (const item of items) {
        check(
          await item.evaluate((el) => el.isConnected && el.getAttribute("aria-pressed") === "true"),
        );
      }
      for (let i = 0; i < count; ++i) await exposed(chosen.nth(i));
    },
    dispose: () => Promise.all(items.map((item) => item.dispose())),
  };
}

async function handPlay(play, hit, { hand, amount, confirm, select, verify, ...args }) {
  let selection;
  try {
    await play({
      ...args,
      async select() {
        await select();
        selection = await keepSelection(hand, amount);
      },
      async verify() {
        await selection.verify();
        await exposed(confirm);
        check(await confirm.isEnabled({ timeout }));
        await verify();
      },
      submit: () => hit(args.page, confirm),
    });
  } finally {
    await selection?.dispose();
  }
}

// 只回传各页是否符合公开总数，不取出点数分布。第三席始终未启用。
async function d1Counters(pages, farmer, landlord) {
  await Promise.all(
    pages.map(async (page, i) => {
      const tools = page.locator(".dv-root .v-tools");
      check(
        await tools.evaluate((el, expected) => {
          const shortcuts = el.querySelectorAll(".v-shortcut");
          const panels = el.querySelectorAll(".v-counter");
          if (expected === null) return !shortcuts.length && !panels.length;
          const open = expected !== "folded";
          const key = shortcuts[0];
          if (
            shortcuts.length !== 1 ||
            !key.checkVisibility() ||
            key.getAttribute("aria-expanded") !== String(open) ||
            key.getAttribute("aria-label") !== (open ? "收起记牌器" : "展开记牌器")
          )
            return false;
          if (!open) return !panels.length;
          if (panels.length !== 1 || !panels[0].checkVisibility()) return false;
          const cells = [...panels[0].querySelectorAll(".dv-points output")];
          return (
            cells.length === 15 &&
            cells.every((c) => c.checkVisibility() && /^[0-4]$/.test(c.textContent)) &&
            cells.reduce((sum, c) => sum + Number(c.textContent), 0) === expected
          );
        }, [farmer, landlord, null][i]),
      );
    }),
  );
}

async function enableD1Counter(page, hit) {
  const tools = page.locator(".dv-root .v-tools");
  await hit(page, button(tools, "对局设置"));
  const toggle = tools.getByRole("switch", { name: "记牌器", exact: true });
  check((await toggle.getAttribute("aria-checked", { timeout })) === "false");
  await hit(page, toggle);
  await visible(button(tools, "收起记牌器"));
}

async function cards({ pages, play, hit, step }) {
  step("按首叫席顺序叫抢");
  const first = pages.indexOf(await one(pages, ".dv-seat.near .v-seat.current"));
  const phone = pages[1];
  let called = false;
  for (let i = 0; i < 3; ++i) {
    const p = pages[(first + i) % 3];
    const name = p === phone ? "叫地主" : called ? "不抢" : "不叫";
    await hit(p, button(p.locator(".d-controls"), name));
    if (p === phone) called = true;
  }
  step("三席不加倍及私锁");
  for (const p of pages) {
    await hit(p, button(p.locator(".d-controls"), "不加倍"));
    await visible(p.locator(".d-stage").getByText("已锁定，等待统一揭晓", { exact: true }));
  }
  step("等待统一揭晓及首出");
  const root = phone.locator(".dv-root");
  await root.getByText("轮到你出牌", { exact: true }).waitFor({ state: "visible", timeout: 12500 });
  const hand = root.locator(".d-hand");
  check((await hand.locator("button:enabled").count()) === 20);
  const buttons = hand.locator("button");
  // 手牌以实体为键。只保留末两张的节点引用，确认离手的是原末张。
  const pair = await hand.locator("button:nth-last-of-type(-n+2)").elementHandles();
  try {
    check(pair.length === 2);
    const [previous, last] = pair;
    const pressed = (item, value) =>
      item.evaluate(
        (el, expected) => el.isConnected && el.getAttribute("aria-pressed") === expected,
        String(value),
      );
    await handPlay(play, hit, {
      page: phone,
      root,
      hand,
      amount: 1,
      clock: root.locator(".near .v-clock"),
      confirm: button(root, "出牌"),
      async select() {
        step("地主启用记牌器");
        await enableD1Counter(phone, hit);
        await d1Counters(pages, null, 34);
        step("农民启用，地主独立收展");
        await enableD1Counter(pages[0], hit);
        await d1Counters(pages, 37, 34);
        await hit(phone, button(root, "收起记牌器"));
        await d1Counters(pages, 37, "folded");
        await hit(phone, button(root, "展开记牌器"));
        await d1Counters(pages, 37, 34);

        step("触控选中末两张");
        // 非末张按钮仅占露出宽度。hit 另核中心实际命中，再用原生 tap。
        const overlap = buttons.nth(18);
        check(
          await previous.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const face = el.querySelector(".dv-paper").getBoundingClientRect();
            const next = el.nextElementSibling.getBoundingClientRect();
            return box.width > 0 && face.width > box.width && box.right <= next.left + 0.5;
          }),
        );
        await hit(phone, overlap);
        await hit(phone, buttons.last());
        check((await hand.locator('button[aria-pressed="true"]').count()) === 2);
        check((await pressed(previous, true)) && (await pressed(last, true)));
        step("仅撤销倒数第二张");
        await hit(phone, overlap);
        check(await pressed(previous, false));
        check(await pressed(last, true));
      },
      async verify() {
        await visible(root.getByText("轮到你出牌", { exact: true }));
        check((await buttons.count()) === 20);
        for (const p of pages) check((await p.locator(".dv-trick").count()) === 0);
        await d1Counters(pages, 37, 34);
      },
      async feedback() {
        await Promise.all(
          pages.map(async (p) => {
            await visible(p.locator(".dv-trick"));
            await visible(p.locator(".dv-trick .dv-paper:only-child"));
          }),
        );
        await visible(root.getByText("等待其他玩家", { exact: true }));
        check((await buttons.count()) === 19);
        await visible(button(pages[2].locator(".d-controls"), "不出"));
        check(await last.evaluate((el) => !el.isConnected));
        check(await pressed(previous, false));
        step("首出后地主不重复扣牌，农民减一");
        await d1Counters(pages, 36, 34);
      },
    });
  } finally {
    await Promise.all(pair.map((item) => item.dispose()));
  }
}

async function standard({ pages, play, hit, step }) {
  step("定位庄家");
  const actor = '.m-table[data-stage="turn"] .m-seat.current.mj-pos-0';
  const first = pages.indexOf(await one(pages, actor));
  // 四席桌面、手机交错。打相邻两席，保证两种输入都实际弃牌。
  for (let i = 0; i < 2; ++i) {
    const page = pages[(first + i) % 4];
    step("等待下一席可出牌");
    await page.locator(actor).waitFor({ state: "visible", timeout: 10500 });
    const root = page.locator(".m-table");
    const hand = root.locator(".m-hand");
    const river = ".mj-river-grid > span";
    await handPlay(play, hit, {
      page,
      root,
      hand,
      amount: 1,
      clock: root.locator(".mj-dial time"),
      confirm: root.getByRole("button", { name: /^确认打/ }),
      select: () => hit(page, hand.locator("button:enabled").last()),
      async verify() {
        await visible(page.locator(actor));
        check((await hand.locator("button").count()) === 14);
        for (const p of pages) check((await p.locator(river).count()) === i);
      },
      async feedback() {
        await Promise.all(
          pages.map(async (p) => {
            await visible(p.locator('.m-table[data-stage="response"] .mj-river-grid .mj-latest'));
            check((await p.locator(river).count()) === i + 1);
          }),
        );
        check((await hand.locator("button").count()) === 13);
      },
    });
    if (i === 0) {
      step("只有存在实际选择的席位才确认过");
      for (const p of pages) {
        if (p === page) continue;
        const moves = p.locator(".m-bar .moves");
        if (!(await moves.isVisible())) {
          check(!(await button(moves, "过").isVisible()));
          continue;
        }
        check((await moves.locator('[data-move]:not([data-move="pass"])').count()) > 0);
        await hit(p, button(moves, "过"));
        await hit(p, button(moves, "确认过"));
        await visible(
          p
            .locator(".m-bar")
            .getByText("已锁定，等待统一揭晓", { exact: true })
            .or(p.locator('.m-table[data-stage="turn"]')),
        );
      }
    }
  }
}

// 首张确定花色，后两张只点页面仍允许选择的按钮。若不足三张，取消首张再试。
async function pickThree(page, hand, hit) {
  const all = hand.locator("button");
  const rest = hand.locator('button:enabled[aria-pressed="false"]');
  const size = await all.count();
  for (let i = 0; i < size; ++i) {
    await hit(page, all.nth(i));
    if ((await rest.count()) >= 2) {
      await hit(page, rest.first());
      await hit(page, rest.first());
      return;
    }
    await hit(page, all.nth(i));
  }
  check(false);
}

async function sichuan({ pages, play, hit, step }) {
  for (const [index, page] of pages.entries()) {
    step("换三张本人选择");
    const root = page.locator('.m-sichuan[data-stage="exchange"]');
    const hand = root.locator(".m-hand");
    await visible(root.getByText("换三张 · 同门 0 / 3", { exact: true }));
    await handPlay(play, hit, {
      page,
      root,
      hand,
      amount: 3,
      clock: root.locator(".mj-dial time"),
      confirm: button(root, "确认换牌"),
      select: () => pickThree(page, hand, hit),
      async verify() {
        await visible(root.getByText("换三张 · 同门 3 / 3", { exact: true }));
        check((await root.locator(".m-exchange").count()) === 0);
      },
      async feedback() {
        await visible(root.getByText("已锁定，等待统一揭晓", { exact: true }));
        check((await hand.locator("button:enabled").count()) === 0);
        check((await root.locator(".m-bar .moves").count()) === 0);
        for (const other of pages.slice(index + 1)) {
          await visible(other.locator(".m-bar").getByText("换三张 · 同门 0 / 3", { exact: true }));
        }
      },
    });
  }
  step("换牌收窗后进入定缺");
  await Promise.all(
    pages.map((p) =>
      p
        .locator('.m-sichuan[data-stage="declare"] .m-exchange summary')
        .waitFor({ state: "visible", timeout: 23000 }),
    ),
  );
}

export const checkD1Rotation = (ctx) => run(ctx, "d1", 3, cards);
export const checkM1Rotation = (ctx) => run(ctx, "m1", 4, standard);
export const checkM2Rotation = (ctx) => run(ctx, "m2", 4, sichuan);

export function checkRotation(ctx) {
  const cases = {
    x1: checkX1Rotation,
    d1: checkD1Rotation,
    m1: checkM1Rotation,
    m2: checkM2Rotation,
  };
  const key = ctx.game.toLowerCase();
  check(Object.hasOwn(cases, key));
  return cases[key](ctx);
}

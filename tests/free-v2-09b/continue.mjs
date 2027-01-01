// 接在 checkM2Rotation(ctx) 之后。默认走完首个弃牌响应窗，untilEnd 为真时续至四端结局。
// 只点各自页面启用的操作，不读取手牌文本、邀请、网络内容或组件状态。
import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";

const table = ".club.playing .m-sichuan";
const turn = `${table}[data-stage="turn"]`;
const response = `${table}[data-stage="response"]`;
const moves = ".m-bar .moves";
const timeout = 3500;
const visible = (node, ms = timeout) => node.waitFor({ state: "visible", timeout: ms });
const outcome = (p) =>
  p.locator("main.waiting.outcome").getByRole("heading", { name: "对局结束", exact: true });
function check(ok) {
  if (!ok) throw Error("桌面状态不符");
}

// 先让同一窗内所有操作结束再向外报错，避免回收页面时仍有异步点击。
async function together(pages, fn) {
  const jobs = await Promise.allSettled(pages.map(fn));
  return jobs.map((job) => {
    check(job.status === "fulfilled");
    return job.value;
  });
}

export async function hitPoint(node) {
  await visible(node);
  check(await node.isEnabled({ timeout }));
  const point = await node.evaluate(
    (el) => {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2,
        y = r.y + r.height / 2;
      return r.left >= -1 &&
        r.top >= -1 &&
        r.right <= innerWidth + 1 &&
        r.bottom <= innerHeight + 1 &&
        el.contains(document.elementFromPoint(x, y))
        ? { x, y }
        : null;
    },
    undefined,
    { timeout },
  );
  check(point);
  return point;
}

export async function hit(node, mobile) {
  await hitPoint(node);
  if (mobile) await node.tap({ timeout });
  else await node.click({ timeout });
}

export async function continueM2(ctx) {
  let stage = "隔离输入";
  try {
    check(ctx.game.toLowerCase() === "m2");
    isolatedSite(ctx, 4);
    const { pages, countActs } = ctx;
    const touch = inputFor(ctx);
    const stats = {
      game: "m2",
      declared: 0,
      discards: 0,
      responseLocks: 0,
      pongs: 0,
      wins: 0,
      self: 0,
      finished: false,
      actCountChecked: !!countActs,
    };

    async function submit(p, root, option, caption, feedback) {
      const before = countActs ? await countActs(p) : null;
      await hit(option, touch(p));
      check((await option.getAttribute("aria-pressed", { timeout })) === "true");
      const confirm = root.locator(moves).getByRole("button", { name: caption });
      if (countActs)
        check(Number.isSafeInteger(before) && before >= 0 && (await countActs(p)) === before);
      await hit(confirm, touch(p));
      await feedback();
      if (countActs) check((await countActs(p)) === before + 1);
    }

    async function lock(p, root, option, caption, responseOnly = false) {
      await submit(p, root, option, caption, async () => {
        const locked = root
          .locator('.m-bar [role="status"]')
          .filter({ hasText: /^已锁定，等待统一揭晓/ });
        await visible(responseOnly ? locked.or(p.locator(turn)).or(outcome(p)) : locked);
        check((await root.locator(".m-bar .moves, .m-hand button:enabled").count()) === 0);
      });
    }

    // 每个响应端独立选取，不把其他端能否碰胡用作本端决策。多组碰只选首组。
    async function respond(p) {
      const root = p.locator(response);
      const panel = root.locator(moves);
      if (!(await panel.count())) return null;
      await visible(panel.locator('button[data-move="pass"]:enabled'));
      check((await panel.locator('button[data-move]:not([data-move="pass"]):enabled').count()) > 0);
      for (const [kind, label] of [
        ["win", "胡"],
        ["pong", "碰"],
        ["pass", "过"],
      ]) {
        const option = panel.locator(`button[data-move="${kind}"]:enabled`).first();
        if (!(await option.isVisible())) continue;
        await lock(p, root, option, new RegExp(`^确认${label}$`), true);
        return kind;
      }
      throw Error("缺少响应");
    }

    // 自摸前后均可能处于 turn，须等四席都收到该席已胡标记或结局再判断下一手。
    const won = new Set();
    async function nextTurn() {
      const results = await together(pages, async (p) => {
        await visible(p.locator(turn).or(outcome(p)), 10000);
        return outcome(p).isVisible();
      });
      check(results.every((end) => end === results[0]));
      stats.finished = results[0];
      if (stats.finished) {
        stage = "四席胡牌和余局结果";
        await together(pages, async (peer, i) => {
          const expected =
            won.size < 3
              ? won.has(i)
                ? "已胡牌获胜（其余席流局）"
                : "本局流局"
              : won.has(i)
                ? "胡牌获胜"
                : "未胡牌，本局落败";
          await visible(peer.locator("main.waiting.outcome").getByText(expected, { exact: true }));
        });
        return;
      }
      await together(pages, async (p, i) => {
        const root = p.locator(turn);
        const marks = root.locator(".m-seat .mj-profile > small").filter({ hasText: /批胡/ });
        check((await marks.count()) === won.size);
        if (won.has(i)) {
          await visible(root.locator(".mj-pos-0 .mj-profile > small").filter({ hasText: /批胡/ }));
          check(
            (await root
              .locator(".m-hand, .m-exchange, .moves, .v-shortcut, .v-counter")
              .count()) === 0,
          );
        }
      });
    }

    stage = "四席定缺及私锁";
    await together(pages, async (p) => {
      const root = p.locator(`${table}[data-stage="declare"]`);
      await lock(p, root, root.locator('button[data-move="missing"][data-suit="0"]'), /^确认缺万$/);
    });
    stats.declared = 4;
    stage = "定缺统一揭晓";
    await together(pages, async (p) => {
      const revealed = p.locator(`${turn} .mj-profile > small`).filter({ hasText: /^缺万$/ });
      await visible(revealed.nth(3), 14500);
      check((await revealed.count()) === 4);
    });

    // 55 张余墙，碰后可免摸一次，每家至多四副。防止异常界面无限循环。
    for (let step = 0; step < 80; step++) {
      stage = "定位唯一行动席";
      const actors = await together(pages, (p) =>
        p.locator(`${turn} .m-seat.mj-pos-0.current`).count(),
      );
      check(actors.reduce((a, b) => a + b, 0) === 1);
      const seat = actors.indexOf(1);
      check(!won.has(seat));
      const p = pages[seat];
      const root = p.locator(turn);
      const self = root.locator(`${moves} button[data-move="self"]:enabled`);
      const discard = root.locator(".m-hand > button:enabled").last();
      await visible(discard);
      if (ctx.untilEnd === true && (await self.isVisible())) {
        stage = "自摸及血战续局";
        await submit(p, root, self, /^确认自摸$/, () =>
          together(pages, (peer) =>
            visible(
              peer
                .locator(`${turn} .m-seat.side-${seat} .mj-profile > small`)
                .filter({ hasText: /批胡/ })
                .or(outcome(peer)),
            ),
          ),
        );
        won.add(seat);
        stats.self++;
        await nextTurn();
      } else {
        stage = "合法弃牌与四席公开反馈";
        await submit(p, root, discard, /^确认打/, () =>
          together(pages, (peer) =>
            visible(peer.locator(`${response} .m-seat.side-${seat} .mj-river-grid .mj-latest`)),
          ),
        );
        stats.discards++;
        stage = "响应席独立选择及私锁";
        const replies = await together(pages, (peer, i) =>
          i === seat || won.has(i) ? null : respond(peer),
        );
        stats.responseLocks += replies.filter(Boolean).length;
        const wins = replies.filter((kind) => kind === "win").length;
        replies.forEach((kind, i) => {
          if (kind === "win") won.add(i);
        });
        stats.wins += wins;
        stage = "收窗及碰胡裁决";
        await nextTurn();
        const claimant = replies.indexOf("pong");
        if (!wins && claimant !== -1) {
          check(!stats.finished);
          await together(pages, async (peer) => {
            const taker = peer.locator(`${turn} .m-seat.side-${claimant}.current`);
            await visible(
              taker.locator(".mj-melds .discards > span").filter({ hasText: /^碰$/ }).last(),
            );
          });
          stats.pongs++;
        }
      }
      if (stats.finished || ctx.untilEnd !== true) return stats;
    }
    stage = "未在合法步数内结束";
    throw Error("续局超界");
  } catch {
    // 不带出 Playwright 日志、按钮牌面或个人信息。
    throw Error(`m2 · ${stage}`);
  }
}

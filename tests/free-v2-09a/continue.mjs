// 紧接 checkM1Rotation(ctx)，复用同局四页。只用本席按钮选动作，跨页只核公开进度。
import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";

const table = '.club.playing .m-table[aria-label="大众麻将"]';
const response = `${table}[data-stage="response"]`;
const turn = `${table}[data-stage="turn"]`;
const outcome = "main.waiting.outcome";
const timeout = 4500;
const visible = (target, ms = timeout) => target.waitFor({ state: "visible", timeout: ms });

function check(ok) {
  if (!ok) throw Error("状态异常");
}

async function hit(page, target, touch) {
  await visible(target);
  check(await target.isEnabled({ timeout }));
  check(
    await target.evaluate((el) => {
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
  if (touch(page)) await target.tap({ timeout });
  else await target.click({ timeout });
}

// 确认前不读取手牌文本或牌号。确认后等本席反馈，不重试结果未知的请求。
export async function play(ctx, touch, page, root, choice, name, feedback) {
  const before = await ctx.countActs(page);
  check(Number.isSafeInteger(before) && before >= 0);
  await hit(page, choice, touch);
  check((await choice.getAttribute("aria-pressed", { timeout })) === "true");
  check((await ctx.countActs(page)) === before);
  await hit(page, root.locator(".m-bar .moves").getByRole("button", { name, exact: true }), touch);
  await visible(feedback);
  check((await ctx.countActs(page)) === before + 1);
}

async function respond(ctx, touch, page) {
  const root = page.locator(response);
  const moves = root.locator(".m-bar .moves");
  const pass = moves.locator('button[data-move="pass"]:enabled');
  if (!(await moves.count())) return null;
  await visible(pass);
  check((await moves.locator('button[data-move]:not([data-move="pass"]):enabled').count()) > 0);
  const win = moves.locator('button[data-move="win"]:enabled');
  const canWin = await win.isVisible();
  await play(
    ctx,
    touch,
    page,
    root,
    canWin ? win : pass,
    canWin ? "确认胡" : "确认过",
    root
      .locator(".m-bar [role=status]")
      .filter({ hasText: /^已锁定，等待统一揭晓$/ })
      .or(page.locator(`${turn}, ${outcome}`)),
  );
  check((await moves.count()) === 0);
  return canWin;
}

async function takeTurn(ctx, touch, page) {
  const root = page.locator(turn);
  const discard = root.locator(".m-hand > button:enabled").first();
  await visible(discard);
  const self = root.locator('.m-bar button[data-move="self"]:enabled');
  const canWin = await self.isVisible();
  await play(
    ctx,
    touch,
    page,
    root,
    canWin ? self : discard,
    canWin ? "确认自摸" : /^确认打/,
    page.locator(canWin ? outcome : `${response} .mj-pos-0 .mj-latest`),
  );
  return canWin;
}

// 本轨迹不吃碰杠。每摸一张余牌减一，弃后河牌增一，不能跳过自动代打的回合。
async function verifyTable(page, stage, river, wall) {
  const root = page.locator(stage);
  await visible(root);
  check((await root.locator(".mj-river-grid > span").count()) === river);
  await visible(root.getByText(`余 ${wall} 张`, { exact: true }));
  check((await page.locator(".club [role=alert], .club dialog[open], .mj-rejected").count()) === 0);
  const marker = stage === response ? ".mj-river-grid .mj-latest" : ".m-seat.current";
  check((await root.locator(marker).count()) === 1);
  return (
    (await root
      .locator(stage === response ? ".mj-pos-0 .mj-latest" : ".m-seat.current.mj-pos-0")
      .count()) === 1
  );
}

export { respond, response, takeTurn, turn, verifyTable };

export async function continueM1(ctx) {
  let step = "隔离四席";
  let river = 2;
  let wall = 82;
  let passes = 0;
  let wins = 0;
  let self = false;
  const winners = new Set();
  try {
    check(ctx.game.toLowerCase() === "m1" && typeof ctx.countActs === "function");
    isolatedSite(ctx, 4);
    const touch = inputFor(ctx);
    const { pages } = ctx;
    const verify = async (stage) => {
      const flags = await Promise.all(pages.map((p) => verifyTable(p, stage, river, wall)));
      check(flags.filter(Boolean).length === 1);
      return pages[flags.indexOf(true)];
    };
    for (;;) {
      step = "弃牌响应与四页公开进度";
      const source = await verify(response);
      check((await source.locator(`${response} .m-bar .moves`).count()) === 0);
      step = "有选择的席位各自选胡或过并核私锁";
      const replies = await Promise.all(
        pages.map((page) => (page === source ? null : respond(ctx, touch, page))),
      );
      replies.forEach((win, i) => {
        if (win) {
          winners.add(pages[i]);
          wins++;
        } else if (win === false) passes++;
      });
      step = "等待权威裁决及四席收窗";
      await Promise.all(pages.map((p) => visible(p.locator(`${turn}, ${outcome}`), 10500)));
      if (wins || wall === 0) break;
      wall--;
      step = "摸牌后四页进度与轮次";
      const actor = await verify(turn);
      check(actor === pages[(pages.indexOf(source) + 1) % 4]);
      step = "本人自摸或确认打牌";
      self = await takeTurn(ctx, touch, actor);
      if (self) {
        winners.add(actor);
        break;
      }
      river++;
    }
    step = "四席自然终局反馈";
    await Promise.all(
      pages.map(async (page) => {
        const end = page.locator(outcome);
        await visible(end.getByRole("heading", { name: "对局结束", exact: true }));
        const label = winners.has(page)
          ? "胡牌获胜"
          : winners.size
            ? "未胡牌，本局落败"
            : "本局流局";
        await visible(end.getByText(label, { exact: true }));
        check(
          (await page.locator(".m-table, .club [role=alert], .club dialog[open]").count()) === 0,
        );
      }),
    );
    return {
      game: "m1",
      finished: true,
      discards: river - 2,
      passes,
      wins,
      self,
      actCountChecked: true,
    };
  } catch {
    // 丢弃可能夹带牌面、身份或邀请信息的浏览器调用日志。
    throw Error(`m1 · 续局 · 河牌 ${river} · ${step}`);
  }
}

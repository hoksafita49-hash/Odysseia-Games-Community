// 紧接 checkRotation(ctx) 的 D1 首出。只看公开行牌状态与本人操作区，结局后交还宿主。
import { inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";

const timeout = 4500;
const visible = (node) => node.waitFor({ state: "visible", timeout });
const table = (page) => page.locator(".club.playing .d-table.dv-root");
const move = (page, name) =>
  table(page).locator(".d-controls .moves").getByRole("button", { name, exact: true });

function check(ok) {
  if (!ok) throw Error("续局状态不符");
}

// 并发核三页时各自标注失败项，绝不拼接 Playwright 异常、节点文本或页面地址。
class Detail extends Error {}

async function expectOn(index, label, node, state = "visible") {
  try {
    await node.waitFor({ state, timeout });
  } catch {
    const n = await node.count().catch(() => -1);
    if (n === 0) {
      const status = node.page().locator(".dv-root .d-stage");
      for (const text of [
        "等待确认",
        "等待同步",
        "操作未获接受，请重新选择",
        "操作未获接受，已保留选牌",
      ]) {
        if (
          await status
            .getByText(text, { exact: true })
            .count()
            .catch(() => 0)
        )
          throw new Detail(`第 ${index + 1} 页 · ${label} · ${text}`);
      }
    }
    const reason = n < 0 ? "不可读" : n === 0 ? "未匹配" : n > 1 ? "多处匹配" : "状态未达";
    throw new Detail(`第 ${index + 1} 页 · ${label} · ${reason}`);
  }
}

async function healthy(page, index) {
  const prefix = `第 ${index + 1} 页 · `;
  const issues = page.locator('[role="alert"], dialog[open], .dv-seat .v-offline');
  if ((await issues.count()) === 0) return;
  if (await page.locator('[role="alert"]').count()) throw new Detail(`${prefix}页面告警`);
  if (await page.locator("dialog[open]").count()) throw new Detail(`${prefix}弹窗未关`);
  throw new Detail(`${prefix}离线或瞬时异常`);
}

// 等三个页面都到达该手，再操作下一席。座次按公开座号，不能按桌面左右方位推断。
async function turn(pages, actor, remaining) {
  await Promise.all(
    pages.map(async (page, index) => {
      const root = table(page);
      const seats = root.locator(".d-seats > .dv-seat");
      await expectOn(index, "行动席", seats.nth(actor).locator(".v-seat.current"));
      await expectOn(
        index,
        "地主余张",
        seats.nth(1).getByText(`地主 · ${remaining} 张`, { exact: true }),
      );
      await expectOn(
        index,
        index === actor ? "轮到本人" : "等待他人",
        root.locator(".d-stage").getByText(index === actor ? "轮到你出牌" : "等待其他玩家", {
          exact: true,
        }),
      );
      const trick = root.locator(".dv-trick");
      if (actor === 1) await expectOn(index, "清桌", trick, "detached");
      else await expectOn(index, "单张桌牌", trick.locator(".dv-paper:only-child"));
      await healthy(page, index);
    }),
  );
}

async function press(page, target, touch) {
  let step = "按钮可见";
  try {
    await visible(target);
    step = "按钮可用";
    check(await target.isEnabled({ timeout }));
    step = "命中检查";
    // 只返回命中类别，不回传遮挡元素或牌面。
    const hit = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (
        !(r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1)
      )
        return "outside";
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (el.contains(top)) return "ok";
      return top?.closest(".v-counter") ? "counter" : "covered";
    });
    if (hit === "outside") step = "按钮越界";
    else if (hit === "counter") step = "记牌器遮挡";
    else if (hit !== "ok") step = "中心未命中";
    check(hit === "ok");
    step = "输入方式";
    const mobile = touch(page);
    step = mobile ? "触控提交" : "鼠标点击";
    if (mobile) await target.tap({ timeout });
    else await target.click({ timeout });
  } catch {
    throw new Detail(step);
  }
}

export async function finish(ctx) {
  let stage = "隔离页面";
  try {
    check(ctx.game?.toLowerCase() === "d1");
    isolatedSite(ctx, 3);
    const { pages } = ctx;
    const touch = inputFor(ctx);
    const phone = pages[1];
    check(pages.every((page, index) => touch(page) === (index === 1)));
    const hand = table(phone).locator(".d-hand > button");
    const selected = table(phone).locator('.d-hand > button[aria-pressed="true"]');
    const confirm = move(phone, "出牌");

    // 旋转用例已由第 2 席单出首张。每轮只做两次过牌、一次选牌和一次提交。
    for (let remaining = 19; remaining > 0; --remaining) {
      const round = 21 - remaining;
      for (const seat of [2, 0]) {
        stage = `第 ${round} 手 · 第 ${seat + 1} 席不出`;
        await turn(pages, seat, remaining);
        await press(pages[seat], move(pages[seat], "不出"), touch);
      }
      stage = `第 ${round} 手 · 两过清桌`;
      await turn(pages, 1, remaining);
      check((await move(phone, "不出").count()) === 0);
      check((await hand.count()) === remaining && (await selected.count()) === 0);
      check(await confirm.isDisabled({ timeout }));
      stage = `第 ${round} 手 · 手机单选`;
      await press(phone, hand.last(), touch);
      await visible(selected);
      check((await selected.count()) === 1);
      stage = `第 ${round} 手 · 手机出牌`;
      await press(phone, confirm, touch);
    }

    stage = "三席自然终局";
    await Promise.all(
      pages.map(async (page, index) => {
        const result = page.locator(".club main.waiting.outcome");
        await visible(result.getByRole("heading", { name: "对局结束", exact: true }));
        await visible(result.getByText(page === phone ? "本局获胜" : "本局落败", { exact: true }));
        check((await page.locator(".club.playing, .dv-root").count()) === 0);
        await healthy(page, index);
      }),
    );
    return { game: "d1", seats: pages.length, finished: true };
  } catch (error) {
    // 丢弃可能带身份、邀请或牌面的底层日志。
    throw Error(`d1 · 续局 · ${stage}${error instanceof Detail ? ` · ${error.message}` : ""}`);
  }
}

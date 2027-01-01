import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { withSixPlayers } from "../free-v2-00/players.mjs";
import { checkFreeV2 } from "../free-v2-03/rooms.mjs";
import { checkPartyOpening } from "./party-opening.mjs";

const button = (locator, name) => locator.getByRole("button", { name, exact: true });
const timeout = 4200;
const visible = (locator) => locator.waitFor({ state: "visible", timeout });
const hand = (game) => (game === "fog" ? ".fh-hand button" : ".fw-hand button");

async function resume(ctx) {
  const phone = ctx.pages[1];
  const stable = ctx.checkpoint();
  const cards = phone.locator(hand(ctx.game));
  // 牌面只做本席内存比较，任何失败都只记阶段。
  const grouping = () =>
    cards.evaluateAll((nodes) => nodes.map((el) => el.getAttribute("aria-label")));
  const before = await grouping();
  const started = performance.now();
  ctx.dropPhone();
  // 短断保留原桌，先看到自动同步提示，再等连接真正恢复，不能仅凭旧手牌仍可见判通过。
  const syncing = phone.locator(".link-recovery[role=status]");
  await visible(syncing.filter({ hasText: /正在同步原局|正在核对操作结果/ }));
  await visible(cards.first());
  assert.equal(await phone.locator("main.catalog, main.recovery").count(), 0);
  await syncing.waitFor({ state: "hidden", timeout: 12000 });
  await visible(cards.first());
  const after = await grouping();
  assert(
    before.length > 0 &&
      before.length === after.length &&
      before.every((label, i) => label === after[i]),
  );
  stable();
  return Math.round(performance.now() - started);
}

// 首家已经出了一张。随后各席尽量出三张，直到场上只剩首家有一张牌。
async function follow(root, press) {
  const cards = root.locator(".fh-hand button");
  const size = await cards.count();
  const n = Math.min(size, 3);
  assert(n > 0);
  for (let k = 0; k < n; k++) await press(cards.nth(k));
  assert.equal(await root.locator('.fh-hand [aria-pressed="true"]').count(), n);
  if (size > n) assert(await cards.nth(n).isDisabled());
  await press(button(root, "出牌"));
  return n;
}

// 仅从当前玩家手牌中点选。每种功能第一次可用时尝试，后续直接摸牌推进。
async function playOnce(root, press, used) {
  const cards = root.locator(".fw-hand button:enabled:not(.fw-defuse)");
  const play = button(root, "出牌");
  for (const card of await cards.all()) {
    const kind = await card.evaluate((el) =>
      [...el.classList].find((c) => c.startsWith("fw-") && c !== "fw-face"),
    );
    assert(kind);
    if (used.has(kind)) continue;
    await press(card);
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    await visible(root.locator(".fw-info"));
    if (await play.isDisabled()) {
      await press(card);
      continue;
    }
    await press(play);
    used.add(kind);
    return kind;
  }
  await press(button(root, "摸牌"));
}

// 先等各页收到对应公开弃牌，再核对本人结果与所有旁席。只记录覆盖状态，不回传牌面或位置。
async function checkInspection(pages, page, kind, coverage) {
  if (kind !== "fw-peek" && kind !== "fw-predict") return;
  const peek = kind === "fw-peek";
  const card = peek ? "瞭望" : "探雷";
  const note = peek ? /牌顶起/ : /最近的炸弹|牌堆中没有炸弹/;
  const result = peek
    ? /牌顶起\s+\p{Script=Han}+(?:、\p{Script=Han}+){0,2}(?:\s*·|$)/u
    : /最近的炸弹在第\s*[1-9]\d*\s*张|牌堆中没有炸弹/;
  await Promise.all(
    pages.map((p) =>
      visible(p.locator(".party-table .fw-discard").getByText(card, { exact: true })),
    ),
  );
  await visible(page.locator(".party-table .fw-note").filter({ hasText: result }));
  for (const p of pages)
    if (p !== page) assert.equal(await p.locator(".fw-note").filter({ hasText: note }).count(), 0);
  coverage[peek ? "peek" : "predict"] = { selfVisible: "通过", othersHidden: "通过" };
}

// 无预设牌序，开局转屏的第一笔也可能就是本局唯一一次查看。
export async function finish(ctx, mark, observe, opening, onCut) {
  const { game, pages, countActs } = ctx;
  const fog = game === "fog";
  const coverage = {
    peek: { selfVisible: "待验", othersHidden: "待验" },
    predict: { selfVisible: "待验", othersHidden: "待验" },
  };
  if (opening) {
    assert.equal(countActs(opening.page), 1);
    await checkInspection(pages, opening.page, opening.kind, coverage);
  }
  const counts = () => pages.reduce((n, p) => n + countActs(p), 0);
  const selector = fog
    ? ".fh-moves button:enabled,.fh-hand button:enabled,.fh-wire:enabled"
    : // 首步提交会先清选，旧按钮会禁用到本人回执到达。必须等到下一次真的可操作。
      ".fw-actions button:enabled, .fw-actions select:enabled, .fw-table:has(.fw-actions) .fw-hand button:enabled";
  const results = pages.map((p) => p.locator("main.outcome"));
  const started = Date.now();
  const used = new Set(opening ? [opening.kind] : []);
  let cuts = 0,
    inserts = 0,
    follows = 0,
    forced = false,
    gifts = 0;
  while (!(await results[0].isVisible())) {
    assert(Date.now() - started < 95000 && counts() < 100);
    const candidates = await Promise.all(pages.map((p) => p.locator(selector).first().isVisible()));
    const i = candidates.indexOf(true);
    if (i < 0) {
      await delay(45);
      continue;
    }
    const page = pages[i];
    const root = page.locator(".party-table");
    const press = async (control) => {
      if (ctx.isTouchPage(page)) await control.tap({ timeout });
      else await control.click({ timeout });
    };
    const before = counts();
    let played;
    mark("行动 " + (before + 1) + " · " + (i + 1) + " 号位");
    if (fog) {
      const wire = root.locator(".fh-wire:enabled").first();
      const ask = button(root, "质疑");
      if (await wire.isVisible()) {
        // 首次翻牌后再核对观众画面。此前数手操作耗时不计入等候剪线的时间。
        if (cuts === 0) await onCut?.();
        await press(wire);
        await press(button(root, "确认剪断"));
        cuts++;
      } else if (!forced) {
        assert(await ask.isEnabled());
        if (follows < 7) {
          assert.equal(await follow(root, press), follows < 4 ? 3 : 2);
          follows++;
        } else {
          await visible(root.getByText("须质疑上一手", { exact: true }));
          assert.equal(await root.locator(".fh-hand button").count(), 1);
          assert.equal(await root.locator(".fh-hand button:enabled").count(), 0);
          assert(await button(root, "出牌").isDisabled());
          await press(ask);
          forced = true;
        }
      } else if ((await ask.isVisible()) && (await ask.isEnabled())) await press(ask);
      else {
        await press(root.locator(".fh-hand button:enabled").first());
        await press(button(root, "出牌"));
      }
    } else {
      const area = root.locator(".fw-actions");
      const insert = area.locator("select");
      if (await insert.isVisible()) {
        const options = await insert.locator("option:enabled").count();
        assert(options > 0);
        await insert.selectOption(String(Math.ceil(options / 2)), { timeout });
        await press(button(area, "确认放回"));
        inserts++;
      } else if (await area.locator(".fw-targets").isVisible()) {
        await press(area.locator(".fw-targets button").first());
        await press(area.getByRole("button", { name: /^确认(索要|交换|转派)$/ }));
      } else if (await button(area, "确认给牌").isVisible()) {
        const choices = root.locator(".fw-hand button:enabled");
        await press(choices.last());
        await press(button(area, "确认给牌"));
        gifts++;
      } else if (await button(area, "确认拆除").isVisible()) {
        await press(root.locator(".fw-hand .fw-defuse:enabled").first());
        await press(button(area, "确认拆除"));
      } else played = await playOnce(root, press, used);
    }
    const end = Date.now() + timeout;
    while (counts() === before && Date.now() < end) await delay(35);
    assert.equal(counts(), before + 1);
    await checkInspection(pages, page, played, coverage);
    await delay(110);
  }
  mark("公开结算");
  await Promise.all(results.map(visible));
  const wins = await Promise.all(
    results.map((r) => r.getByText("本局获胜", { exact: true }).isVisible()),
  );
  assert.equal(wins.filter(Boolean).length, 1);
  assert(fog ? forced && cuts >= 3 : inserts > 0);
  const actions = counts();
  await observe?.(ctx, "finished");
  mark("原房再开");
  const verify = ctx.beginRematch();
  for (const [i, area] of results.entries()) {
    const again = button(area, "再来一局");
    if (ctx.isTouchPage(pages[i])) await again.tap({ timeout });
    else await again.click({ timeout });
  }
  await Promise.all(pages.map((p) => visible(p.locator(hand(game)).first())));
  verify();
  for (const p of pages) assert.equal(await p.locator(hand(game)).count(), fog ? 5 : 8);
  if (ctx.fromDiscord) await observe?.(ctx, "rematch");
  return {
    actions,
    ...(fog ? { cuts, follows, forced } : { inserts, gifts, effects: used.size, ...coverage }),
    rematch: true,
  };
}

// 必须预先用同版前端 build:six-web。只记录公开阶段，失败也不输出牌面或邀请。
export async function checkBrowser(game, observe, count, { friend, tableCards, withTeam } = {}) {
  let stage = "登录";
  try {
    return await withSixPlayers(
      game,
      async (ctx) => {
        stage = "大厅";
        if (withTeam) await observe?.(ctx, "waiting");
        const { seats, first } = await checkFreeV2({ ...ctx, six: true, shared: true });
        stage = "开局";
        ctx.checkpoint()();
        await observe?.(ctx, "playing");
        stage = "手机断线恢复";
        const recoveredMs = await resume(ctx);
        stage = "旋转与本人出牌";
        let opening;
        if (game === "fuse") {
          const page = ctx.pages[first];
          // 和 checkPartyOpening 的首张非拆除牌一致，仅判别两种查看动作。
          const kind = await page
            .locator(".party-table .fw-hand button:not(.fw-defuse)")
            .first()
            .evaluate((el) =>
              ["fw-peek", "fw-predict"].find((name) => el.classList.contains(name)),
            );
          if (kind) opening = { page, kind };
        }
        const result = await checkPartyOpening(ctx);
        assert.equal(ctx.pages.length, seats);
        return {
          seats,
          ...result,
          recoveredMs,
          ...(await finish(
            ctx,
            (value) => {
              stage = value;
            },
            observe,
            opening,
          )),
        };
      },
      { seats: count, friend, tableCards, withTeam },
    );
  } catch (error) {
    if (/^第 \d+ 席合成登录或会话核验失败，行 (?:\d+|未知)$/.test(error?.message))
      stage = error.message;
    if (error?.message?.startsWith("免费私房验收未通过 · ")) stage = error.message;
    const lines = error?.stack
      ?.split("\n")
      .flatMap(
        (s) =>
          s.match(
            /(?:friend-(?:party|cases|team)|party-opening|players|browser|four-table)\.mjs:\d+:\d+/g,
          ) ?? [],
      );
    throw Error(game + " · " + stage + " " + (lines ?? []).join(" "));
  }
}

if (import.meta.main) {
  const [game, raw, ...extra] = process.argv.slice(2);
  const count = raw === undefined ? undefined : Number(raw);
  assert(
    !extra.length &&
      ["fuse", "fog"].includes(game) &&
      process.env.NODE_ENV === "test" &&
      (raw === undefined || (game === "fuse" ? /^[2-5]$/.test(raw) : raw === "4")),
  );
  console.log(JSON.stringify(await checkBrowser(game, undefined, count)));
}

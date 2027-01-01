// 仅由 friend-four 的隔离浏览器入口调用。同一组页面、同一房间连续走完两款麻将。
import { webPaths } from "@odysseia/core";
import { orientationChecks } from "../tests/free-v2-00/orientation.mjs";
import { need } from "../tests/free-v2-01/fixture-four.mjs";
import { checkFreeV2, inputFor, isolatedSite } from "../tests/free-v2-03/rooms.mjs";
import { checkRotation } from "../tests/free-v2-03/rotation.mjs";
import { continueM1 } from "../tests/free-v2-09a/continue.mjs";
import { continueM2 } from "../tests/free-v2-09b/continue.mjs";
import { checkEmpty, checkQueries } from "./friend-cases.mjs";

const outcome = (p) => p.locator("main.waiting.outcome");
const proposal = (p) => outcome(p).locator('.proposal[aria-label="换游戏提议"]');
const status = (p) => proposal(p).locator("p[role=status]");
const button = (root, name) => root.getByRole("button", { name, exact: true });
const title = { m2: "四川麻将", m1: "大众麻将" };

async function round(ctx, rows, owners, step) {
  const { game, pages } = ctx;
  step(`${title[game]}原席逐人准备`);
  const start = rows.length;
  const opening = await checkFreeV2({ ...ctx, shared: true, fromDiscord: true });
  const id = rows.at(-1).event.gameId;
  const ready = rows.slice(start);
  need(
    opening.seats === 4 &&
      opening.started &&
      id &&
      ready.length === 4 &&
      ready.every(
        ({ event, receipts, record }, i) =>
          event.game === game &&
          event.kind === "ready" &&
          receipts.length === 1 &&
          receipts[0].owner === owners[i] &&
          (i === 3
            ? event.gameId === id && event.seq === 1 && record.snapshot.snapshot
            : event.gameId === null &&
              record.snapshot.snapshot === null &&
              record.snapshot.members.every((m) => m.ready === m.seat <= i)),
      ),
    "末席确认前不得开局，每席只能准备一次",
  );
  if (game === "m2") ctx.checkpoint()();
  step(`${title[game]}旋转与首轮`);
  const first = await checkRotation(ctx);
  need(
    first.actCountChecked && first.rotations >= 2 && first.rotations % 2 === 0,
    "旋转与操作计数",
  );
  step(`${title[game]}自然终局`);
  const result =
    game === "m2" ? await continueM2({ ...ctx, untilEnd: true }) : await continueM1(ctx);
  need(result.finished && result.actCountChecked, "自然终局及逐席操作数");
  const summary = await Promise.all(
    pages.map(async (p, i) => {
      await button(outcome(p), "再来一局").waitFor();
      const text = (await outcome(p).locator("h1 + p").innerText()).trim();
      need(
        text && (await button(outcome(p), "换游戏").count()) === Number(i === 0),
        "仅房主可提议",
      );
      return text;
    }),
  );
  return { id, summary, seq: rows.at(-1).event.seq };
}

export async function checkChange(ctx, lab, bot, plan, team, step) {
  need(
    process.env.NODE_ENV === "test" && ctx.game === "m2" && plan.count === 4 && lab.viaDiscord,
    "需要四人私服四川麻将",
  );
  isolatedSite(ctx, 4);
  const { pages } = ctx;
  const [host, phone, , last] = pages;
  const { rows, roomId } = team;
  const touch = inputFor(ctx);
  const owners = plan.identities.map((u) => lab.accounts.get(u.id)?.accountId);
  need(owners.every(Boolean) && new Set(owners).size === 4 && touch(phone), "四席本人及独立手机");
  const latest = () => rows.at(-1).record.snapshot;
  const stats = { ...bot.stats };
  let entries = 0;
  const count = (request) => {
    const u = new URL(request.url());
    if (
      u.hostname === "discord.com" ||
      [webPaths.begin, webPaths.callback, webPaths.locate, webPaths.restore].includes(u.pathname)
    )
      entries++;
  };
  async function hit(p, node) {
    if (touch(p)) await node.tap();
    else await node.click();
  }
  function audit(index, seat, kind = "change") {
    const row = rows[index];
    need(
      rows.length === index + 1 &&
        row.record.id === roomId &&
        row.event.kind === kind &&
        row.receipts.length === 1 &&
        row.receipts[0].owner === owners[seat],
      "本人操作仅在原房记一次",
    );
    checkQueries(lab, 4, "组队换游戏");
  }
  async function original(match, size = 4) {
    const row = rows.at(-1);
    need(
      row.record.id === roomId &&
        row.event.gameId === match.id &&
        row.event.seq === match.seq &&
        latest().host === 0 &&
        row.members.length === size &&
        row.members.every((m) => m.seat < size && owners[m.seat] === m.id),
      "原房席位或终局发生变化",
    );
    await Promise.all(
      pages.slice(0, size).map(async (p, i) => {
        need(
          (await outcome(p).locator("h1 + p").innerText()).trim() === match.summary[i],
          "本人原局结算应保留",
        );
      }),
    );
  }
  async function vote(match, target, seat, approve = true) {
    const before = rows.length;
    if (!seat) {
      await hit(host, button(outcome(host), "换游戏"));
      const choices = host
        .getByRole("dialog", { name: "换游戏", exact: true })
        .locator(".change-games");
      await choices.waitFor();
      for (const [game, n] of [
        ["中国象棋", 2],
        ["斗地主", 3],
      ]) {
        const excluded = choices.locator("li").filter({ hasText: game });
        await excluded.getByText(`最多 ${n} 人，座位不足`, { exact: true }).waitFor();
        need((await excluded.locator("button").count()) === 0, "超员玩法不得挤掉队友");
      }
      const eligible = [[title[target], "4 人"]];
      if (ctx.six) eligible.push(["炸弹猫", "2–5 人"], ["骗子酒馆", "4 人"]);
      const options = choices.locator("button");
      need(
        (await choices.locator("li").count()) === eligible.length + 2 &&
          (await options.count()) === eligible.length,
        "换游戏只应提供本次装配中容得下原队的其他玩法",
      );
      for (const [name, capacity] of eligible) {
        const choice = options.filter({ hasText: name });
        await choice.getByText(capacity, { exact: true }).waitFor();
        need(await choice.isEnabled(), "符合人数的玩法应能提议");
      }
      need(rows.length === before, "浏览玩法不得写入");
      await hit(host, choices.locator("button").filter({ hasText: title[target] }));
    } else {
      const page = pages[seat];
      await hit(page, button(proposal(page), approve ? "同意" : "拒绝"));
    }
    await Promise.all(
      pages.map(async (p, i) => {
        if (!approve) {
          await outcome(p).getByText("换游戏已取消，队伍留在原桌。", { exact: true }).waitFor();
          need((await proposal(p).count()) === 0, "拒绝后提议应撤下");
        } else if (seat === 3) {
          await p
            .locator("main.waiting:not(.outcome)")
            .getByRole("heading", { name: title[target], exact: true })
            .waitFor();
        } else {
          await proposal(p)
            .getByRole("heading", { name: `房主提议换到「${title[target]}」`, exact: true })
            .waitFor();
          await status(p)
            .filter({ hasText: `已同意 ${seat + 1} / 4。` })
            .waitFor();
          await button(
            proposal(p),
            i === 0 ? "撤销提议" : i <= seat ? "取消换游戏" : "拒绝",
          ).waitFor();
          need(
            (await button(proposal(p), "同意").count()) === Number(i > seat),
            "不能代投或重复投票",
          );
        }
      }),
    );
    audit(before, seat);
    if (approve && seat === 3) return;
    await original(match);
    const change = latest().change;
    need(
      approve
        ? change?.game === target &&
            change.approved.length === seat + 1 &&
            change.approved.every((x, i) => x === i)
        : !change,
      "提议人、同意席与撤销结果须一致",
    );
  }

  async function continuity(match) {
    const checkpoint = ctx.checkpoint();
    const before = rows.length;
    const epoch = latest().readyEpoch;
    const away = status(last).filter({ hasText: "1 人暂时离线" });
    const agree = button(proposal(last), "同意");
    try {
      await phone.context().setOffline(true);
      await away.waitFor({ timeout: 25000 });
      need(
        (await agree.isDisabled()) && latest().members[1].until !== null,
        "暂时离线时不能完成切换",
      );
      checkpoint();
    } finally {
      await phone.context().setOffline(false);
    }
    await away.waitFor({ state: "hidden", timeout: 25000 });
    await phone.locator(".link-recovery").waitFor({ state: "hidden" });
    await status(phone).filter({ hasText: "你已同意。" }).waitFor();
    await agree.waitFor();
    checkpoint();
    need(
      (await agree.isEnabled()) &&
        rows.length >= before + 2 &&
        latest().members[1].until === null &&
        epoch === latest().readyEpoch &&
        latest().change?.approved.join(",") === "0,1,2",
      "同一会话自动回原席，短断不得清票或补投",
    );
    await original(match);
  }
  async function mine(game, finished, size = 4) {
    for (const user of plan.identities.slice(0, size)) {
      const room = await bot.dispatch(user.id, "mine");
      const t = room.team;
      need(
        room.status === "ok" &&
          room.game === game &&
          room.teamId === roomId &&
          room.members === size &&
          room.capacity === 4 &&
          room.link === "https://game.invalid/" &&
          t.id === roomId &&
          t.hostId === plan.identities[0].id &&
          !!t.finished === finished &&
          !t.pending.length &&
          t.seats.length === size &&
          t.seats.every((s, i) => s.status === "online" && s.id === plan.identities[i].id),
        "我的房间须同步原队和新玩法，未重新邀请或留位",
      );
    }
  }
  for (const page of pages) page.on("request", count);
  try {
    const first = await round(ctx, rows, owners, step);
    await mine("m2", true);
    step("满员禁选小桌，一人同意后另一人拒绝，原局保留");
    await vote(first, "m1", 0);
    const rejected = latest().readyEpoch;
    await vote(first, "m1", 1);
    await vote(first, "m1", 2, false);
    await mine("m2", true);
    step("重新提议，已同意的模拟手机短断并自动恢复");
    await vote(first, "m1", 0);
    need(latest().readyEpoch > rejected, "不能复用上一轮提议");
    await vote(first, "m1", 1);
    await vote(first, "m1", 2);
    await continuity(first);
    step("末席确认换到大众麻将，原队回等待房");
    const epoch = latest().epoch;
    await vote(first, "m1", 3);
    const switchIndex = rows.length - 1;
    const waiting = latest();
    need(
      waiting.format === "free-v2/m1" &&
        waiting.epoch === epoch + 1 &&
        waiting.host === 0 &&
        waiting.gameId === null &&
        waiting.snapshot === null &&
        !waiting.change &&
        !waiting.held.length &&
        waiting.members.length === 4 &&
        waiting.members.every(
          (m, i) =>
            m.seat === i &&
            m.id === owners[i] &&
            !m.ready &&
            !m.reservation &&
            !m.offline &&
            m.until === null,
        ),
      "换游戏必须保留原房名单，不能自动准备或发牌",
    );
    await mine("m1", false);
    // 原有单款脚本仍严格拒绝混入其他游戏。这里只向旋转和动作计数器提供换桌以后的记录。
    const next = {
      game: "m1",
      six: ctx.six,
      site: ctx.site,
      pages,
      ...orientationChecks(pages.slice(), {
        plan: { ...plan, game: "m1" },
        accounts: lab.accounts,
        get changes() {
          return rows.slice(switchIndex);
        },
      }),
    };
    const second = await round(next, rows, owners, step);
    need(second.id !== first.id, "换玩法后必须使用新局号");
    await mine("m1", true);
    step("大众麻将提议换回四川麻将，已同意者离席");
    await vote(second, "m2", 0);
    // 先由末席同意，再离席，剩余三席应继续看到各自的原局结果。
    const before = rows.length;
    await hit(last, button(proposal(last), "同意"));
    await Promise.all(pages.map((p) => status(p).filter({ hasText: "已同意 2 / 4。" }).waitFor()));
    audit(before, 3);
    need(latest().change.approved.join(",") === "0,3", "末席只确认自己的意向");
    for (let i = 3; i >= 0; i--) {
      step(`大众麻将第 ${i + 1} 席主动离开`);
      const n = rows.length;
      const page = pages[i];
      await hit(page, button(page.locator(".club-bar"), "离开"));
      const dialog = page.getByRole("dialog", { name: "离开房间", exact: true });
      await hit(page, button(dialog, "确认离开"));
      await page.locator("main.catalog").waitFor();
      const who = page.locator(".person bdi");
      await who.waitFor({ state: "attached" });
      audit(n, i, "leave");
      need(
        (await who.textContent()) === plan.identities[i].username &&
          rows.at(-1).event.gameId === second.id &&
          latest().members.length === i &&
          !latest().change,
        "仅退出本人，离席后旧提议无效",
      );
      if (i === 3) {
        await Promise.all(
          pages.slice(0, i).map(async (p) => {
            await outcome(p).getByText("换游戏已取消，队伍留在原桌。", { exact: true }).waitFor();
            await outcome(p).getByText("本桌还差 1 人。", { exact: false }).waitFor();
            need((await proposal(p).count()) === 0, "不得继续在已变更的队伍上投票");
          }),
        );
        await original(second, i);
        await mine("m1", true, i);
      }
    }
    await checkEmpty(bot, plan, rows);
    const total = (kind) => rows.filter((r) => r.event.kind === kind).length;
    need(
      lab.logs.size === 1 &&
        lab.logs.get(roomId) === rows &&
        total("create") === 1 &&
        total("claim") === 4 &&
        total("ready") === 8 &&
        total("again") === 0 &&
        total("leave") === 4 &&
        total("change") === 9 &&
        rows.every((r, i) => r.event.game === (i < switchIndex ? "m2" : "m1")) &&
        new Set(rows.map((r) => r.event.gameId).filter(Boolean)).size === 2,
      "同一房间只换一次，两局各有四次准备，不得重复登记或开局",
    );
    need(
      entries === 0 && Object.entries(stats).every(([k, v]) => bot.stats[k] === v),
      "换游戏不得触发新登录、兑换、对外邀请或查询",
    );
    checkQueries(lab, 4, "两局完成");
    console.log("四席原房换游戏、两局自然终局、拒绝、短断恢复、提议中退出和清房通过");
    return 4;
  } finally {
    for (const page of pages) page.off("request", count);
  }
}

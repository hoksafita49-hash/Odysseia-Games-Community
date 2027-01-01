// 复用原会话和同一对浏览器页面。第二轮由上轮客人发起，不缩短同向邀请冷却。
import { webPaths } from "@odysseia/core";
import { forGame } from "../tests/free-v2-00/four-table.mjs";
import { orientationChecks } from "../tests/free-v2-00/orientation.mjs";
import { rematch } from "../tests/free-v2-00/rematch.mjs";
import { need } from "../tests/free-v2-01/fixture-four.mjs";
import { checkFreeV2 } from "../tests/free-v2-03/rooms.mjs";
import { checkRotation } from "../tests/free-v2-03/rotation.mjs";
import { finish } from "../tests/free-v2-08/finish.mjs";
import { checkArrival, checkRetired, prepareTeam } from "./friend-cases.mjs";

function checkHistory(lab) {
  const games = new Set();
  for (const rows of lab.logs.values()) {
    const match = rows.find((r) => r.event.gameId).event.gameId;
    const acts = rows.filter((r) => r.event.kind === "act");
    need(
      rows.filter((r) => r.event.kind === "create").length === 1 &&
        rows.filter((r) => r.event.kind === "claim").length === 2 &&
        rows.filter((r) => r.event.kind === "leave").length === 2 &&
        !rows.at(-1).members.length &&
        acts.length === 23 &&
        acts.every(
          (r, i) =>
            r.event.gameId === match &&
            r.event.seq === rows[rows.indexOf(r) - 1].event.seq + 1 &&
            r.receipts.length === 1 &&
            (i === 0 || acts[i - 1].receipts[0].owner !== r.receipts[0].owner),
        ),
      "每轮须恰有一桌，两人各入座离开一次、轮流走完 23 手",
    );
    for (const row of rows) if (row.event.gameId) games.add(row.event.gameId);
  }
  need(lab.logs.size === 2 && games.size === 4 && lab.accounts.size === 2, "两桌四局复用同两人");
}

export async function repeatX1(ctx, lab, bot, firstPlan, first, leaveRound, step) {
  step("原桌已清空，复查旧邀请");
  need(firstPlan.game === "x1" && lab.logs.size === 1, "重复专项只收已完成的好友象棋桌");
  await checkRetired(bot, firstPlan, first.offer, first.rows);
  const closedAt = first.rows.length;
  const plans = [{ ...firstPlan, identities: [...firstPlan.identities].reverse() }];
  const [plan] = plans;
  const pages = [...ctx.pages].reverse();
  let grants = 0;
  function monitor(req) {
    const url = new URL(req.url());
    if (url.hostname === "discord.com" || url.pathname === webPaths.begin) grants++;
  }
  for (const page of pages) page.on("request", monitor);
  try {
    step("第二轮交换房主，使用原会话入新桌");
    const { roomId, rows, locators, offer } = await prepareTeam(lab, bot, plan);
    const reads = bot.stats.reads;
    need(
      first.roomId !== roomId &&
        locators.every((id) => !first.locators.includes(id)) &&
        bot.stats.invites === 2,
      "两轮房间、卡片和个人入口须互相独立",
    );
    for (const [i, page] of pages.entries()) {
      checkArrival(lab, plan, rows, i);
      await page.goto(`${ctx.site}/invite#locator=${locators[i]}`);
      await page.locator("main.waiting .chairs").waitFor();
      await page.waitForURL(`${ctx.site}/`);
      checkArrival(lab, plan, rows, i + 1);
    }
    // 房间检查按本桌席号，旋转检查沿用创建上下文时的桌面、手机顺序。
    const table = forGame({ ...lab, plans, logs: new Map([[roomId, rows]]) }, "x1");
    const repeat = {
      ...ctx,
      ...orientationChecks(pages, table),
      isTouchPage: ctx.isTouchPage,
      checkpoint: table.checkpoint,
      beginRematch: table.beginRematch,
      pages,
      fromDiscord: true,
    };
    step("第二轮确认原成员与逐席准备");
    const opening = await checkFreeV2({ ...repeat, shared: true });
    need(opening.seats === 2 && opening.started && opening.inviteRemoved, "第二轮开局");
    repeat.checkpoint()();
    step("第二轮旋转和首轮着法");
    const start = await checkRotation({ ...repeat, pages: ctx.pages });
    need(start.actCountChecked && start.rotations >= 2 && start.rotations % 2 === 0, "旋转后落子");
    step("第二轮自然终局和原桌再开");
    const result = await finish(repeat);
    need(result.plies === 23 && result.winner === "red", "第二轮自然终局");
    await rematch(repeat);
    await leaveRound(repeat, rows, lab, bot, plan);
    step("二次游玩没有新授权、旧房写入或重复行动");
    need(
      grants === 0 && bot.stats.reads === reads && first.rows.length === closedAt,
      "原会话重玩出现重新授权、身份查询或写回旧桌",
    );
    checkHistory(lab);
    step("核查两轮邀请卡回收与旧入口");
    const leftover = await checkRetired(bot, plan, offer, rows);
    need(!leftover, "已清空两桌后，频道仍有可点击的历史邀请卡");
    console.log("H · 两次组队、两局 23 手将死、两次原桌再开与离开均通过");
  } finally {
    for (const page of pages) page.off("request", monitor);
  }
}

// 同一象棋房，房主在独立的模拟手机重新授权。只看界面与本次隔离房间的操作计数。
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { rematch } from "../free-v2-00/rematch.mjs";
import { checkFreeV2, isolatedSite } from "../free-v2-03/rooms.mjs";
import { checkRotation } from "../free-v2-03/rotation.mjs";
import { finish } from "./finish.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
// 仅记录验证阶段和调用行。不要把异常中的页面文字、个人入口或账号带出隔离夹具。
async function visible(item, step) {
  try {
    await item.waitFor({ state: "visible", timeout: 12000 });
  } catch {
    console.error("象棋接管检查未通过", stage, step);
    throw Error("预期的接管状态未显示");
  }
}
const board = (page) => page.locator(".club.playing .xv2");
let stage = "隔离浏览器";

async function inspect(page) {
  const table = board(page);
  await visible(table.getByText("2 手 h9 → g7", { exact: true }), "第二手");
  await visible(table.locator(".xv-player.current time"), "行动方棋钟");
  await table.locator(".v-offline").first().waitFor({ state: "hidden", timeout: 12000 });
  const read = async (selector) => {
    const label = await table.locator(selector).innerText();
    const match = /^(\d+):([0-5]\d)$/.exec(label.trim());
    assert(match);
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const red = await table.locator(".xv-bottom.xv-red").isVisible();
  const squares = await table
    .locator(".x-grid button")
    .evaluateAll((nodes) => nodes.map((el) => el.getAttribute("aria-label")).sort());
  assert.equal(squares.length, 90);
  assert.equal(await table.locator(".x-grid .xv-man").count(), 32);
  assert.equal((await table.locator(".x-grid button:enabled").count()) > 0, red);
  const start = performance.now();
  const left = await read(".xv-player.current.xv-red time");
  const end = performance.now();
  const waiting = await read(".xv-player:not(.xv-red) time");
  return { red, squares, left, waiting, start, end };
}

function continued(before, after) {
  assert.deepEqual(after.squares, before.squares);
  assert.equal(after.red, before.red);
  assert.equal(after.waiting, before.waiting);
  const spent = before.left - after.left;
  assert(spent >= 0 && spent >= Math.floor((after.start - before.end) / 1000));
  assert(spent <= Math.ceil((after.end - before.start) / 1000));
}

export async function playWithPhone(ctx, openPhone) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(ctx.game, "x1");
  stage = "桌面建房与双端走棋";
  await checkFreeV2({ ...ctx, shared: true });
  const opening = await checkRotation(ctx);
  assert(opening.actCountChecked && opening.rotations >= 2);
  const [desktop, guest] = ctx.pages;
  const unchanged = ctx.checkpoint();
  const before = await inspect(desktop);
  const opposite = await inspect(guest);
  assert.notEqual(before.red, opposite.red);
  stage = "手机重新授权，未确认前原端可用";
  const next = await openPhone();
  isolatedSite(next, 2);
  const [phone, sameGuest] = next.pages;
  assert.equal(sameGuest, guest);
  assert(next.isTouchPage(phone) && !ctx.isTouchPage(desktop));
  const conflict = phone.getByRole("dialog", { name: "原席已在其他端连接", exact: true });
  await visible(conflict, "新端接管确认");
  assert.equal(await button(phone, "进入大厅").count(), 0);
  assert.equal(await board(phone).count(), 0);
  continued(before, await inspect(desktop));
  unchanged();

  stage = "手动接管，旧设备退出棋盘";
  await button(conflict, "接管原席").tap();
  // 服务端明确告知被接管，旧端留在确认框，不自行争回席位或跳转登录。
  const displaced = desktop.getByRole("dialog", { name: "原席已在其他端连接", exact: true });
  await visible(displaced, "旧端已退出");
  assert(await button(displaced, "接管原席").isVisible());
  assert.equal(await board(desktop).count(), 0);
  continued(before, await inspect(phone));
  continued(opposite, await inspect(guest));
  unchanged();

  stage = "手机短断，原端不得自动争回席位";
  const device = phone.context();
  const away = board(guest)
    .locator(".xv-top .v-offline .v-away")
    .filter({ hasText: /^离线$/ });
  try {
    await device.setOffline(true);
    await visible(away, "旁席离线提示");
    await delay(2400);
    assert(await away.isVisible());
    assert(await displaced.isVisible());
    unchanged();
  } finally {
    await device.setOffline(false);
  }

  stage = "自动续接，棋盘和双钟保持连续";
  await away.waitFor({ state: "hidden", timeout: 12000 });
  continued(before, await inspect(phone));
  continued(opposite, await inspect(guest));
  assert.equal(await conflict.count(), 0);
  assert(await displaced.isVisible());
  unchanged();
  stage = "双端继续至第 23 手将死";
  const outcome = await finish(next);
  assert.equal(outcome.plies, 23);
  assert.equal(outcome.winner, "red");
  assert.equal(next.countActs(phone) + next.countActs(guest), 23);
  stage = "同房再开";
  await rematch(next);
  assert(await displaced.isVisible());
  assert.equal(await board(desktop).count(), 0);
  await button(displaced, "返回").click();
  await visible(button(desktop, "进入大厅"), "主动返回后才显示大厅入口");
  assert.equal(await board(desktop).count(), 0);
}

if (import.meta.main) {
  try {
    assert(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withX1Phone } = await import("../free-v2-00/players.mjs");
    await withX1Phone(playWithPhone);
    console.log("象棋三份隔离合成登录，桌面转模拟手机、短断恢复、23 手终局与原房再开通过");
  } catch {
    console.error("象棋模拟换端未通过，阶段", stage);
    process.exitCode = 1;
  }
}

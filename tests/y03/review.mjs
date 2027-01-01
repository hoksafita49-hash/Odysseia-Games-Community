import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { webPaths } from "@odysseia/core";
import { site } from "../phase1/loopback.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const cards = (page) => page.getByRole("button", { name: /^第1张/ });
async function visible(page, hidden) {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  if (hidden) await cards(page).waitFor({ state: "hidden" });
}
async function session(page, change) {
  const wait = page.waitForResponse((r) => new URL(r.url()).pathname === webPaths.session);
  await change();
  const response = await wait;
  return response.status() === 200 ? "OK" : (await response.json()).error.code;
}
async function play(page) {
  await cards(page).click();
  await button(page, "出牌").click();
}
async function denied(page) {
  const restore = page.getByRole("button", { name: /恢复原对局|恢复本局|恢复原席/ });
  if (await restore.isVisible()) await restore.click();
  await delay(800);
  for (const label of ["进入大厅", "创建房间", "再来一局", "出牌"])
    assert.equal(await button(page, label).count(), 0);
  assert.equal(await cards(page).count(), 0);
}

export async function review({ players, views, streams, observe, db }) {
  const failed = [];
  async function check(label, run) {
    try {
      await run();
      console.log("Y03", label, "通过");
    } catch (error) {
      failed.push(label);
      const line = error.stack?.match(/review\.mjs:(\d+)/)?.[1];
      console.log("Y03", label, "失败", Number(line ?? 0));
    }
  }
  const actor = views[0].game.actor;
  const a = players[actor],
    old = a.page;
  const current = await a.ctx.newPage();
  const fresh = observe({ ...a, page: current }, actor);
  await visible(old, true);
  await current.goto(site);
  await button(current, "进入大厅").click();
  await cards(current).waitFor();
  const was = fresh.get();
  assert.equal(was.gameId, views[0].gameId);
  assert.equal(was.self, actor);
  const passive = await session(old, () => visible(old, false));
  assert.equal(passive, "OK");
  await delay(1000);
  await check("换端被动返回不抢占", async () => {
    assert.equal(await cards(old).count(), 0);
    assert.ok(await cards(current).isVisible());
    assert.equal(fresh.get().stateVersion, was.stateVersion);
    await play(current);
    await delay(450);
    assert.equal(fresh.get().stateVersion, was.stateVersion + 1);
  });
  // 失败对照后仍让其余席分别完成独立的角色与身份检查。
  if (fresh.get().stateVersion === was.stateVersion && (await cards(old).isVisible()))
    await play(old);
  await check("显式接管与二次断线", async () => {
    const take = button(old, "接管原席");
    await button(old, "进入大厅").click();
    await take.waitFor();
    await take.click();
    await cards(old).waitFor();
    await button(current, "进入大厅").waitFor();
    assert.equal(await cards(current).count(), 0);
    const version = streams[actor].get().stateVersion;
    await visible(old, true);
    await button(current, "进入大厅").click();
    await cards(current).waitFor();
    await session(old, () => visible(old, false));
    await button(old, "进入大厅").click();
    await take.waitFor();
    assert.equal(await cards(old).count(), 0);
    assert.ok(await cards(current).isVisible());
    assert.equal(fresh.get().stateVersion, version);
  });
  const runner = (actor + 1) % 4;
  const p = players[runner],
    page = p.page,
    stream = streams[runner];
  await button(page, "质疑").waitFor();
  const prior = stream.get();
  p.role(false);
  for (const reload of [true, false]) {
    if (!reload) {
      p.role(true);
      await page.reload();
      await button(page, "进入大厅").click();
      await cards(page).waitFor();
      p.role(false);
      await visible(page, true);
    }
    await check(reload ? "撤组刷新恢复" : "撤组前台恢复", async () => {
      const code = await session(page, () => (reload ? page.reload() : visible(page, false)));
      assert.equal(code, "ROLE_REQUIRED");
      await page.getByRole("heading", { name: "暂未获得资格" }).waitFor();
      assert.equal(await button(page, "进入大厅").count(), 0);
      const restore = page.getByRole("button", { name: /恢复原对局|恢复本局|恢复原席/ });
      await restore.waitFor({ timeout: 1800 });
      const n = stream.ack();
      await restore.click();
      await cards(page).waitFor();
      await delay(300);
      assert.ok(stream.ack() > n);
      const live = stream.get();
      assert.equal(live.gameId, prior.gameId);
      assert.equal(live.self, runner);
      assert.ok(isDeepStrictEqual(live.game, prior.game));
      assert.ok(live.deadline <= prior.deadline + 1 && live.serverTime > prior.serverTime);
      if (!reload) {
        await play(page);
        await delay(450);
        assert.equal(stream.get().stateVersion, prior.stateVersion + 1);
      }
    });
  }
  const ban = players[(actor + 2) % 4],
    invalid = players[(actor + 3) % 4];
  await check("封禁拒绝", async () => {
    ban.role(false);
    const r = await db.query(
      "UPDATE account SET banned_until=now()+interval '10 minutes' WHERE discord_id=$1",
      [ban.uid],
    );
    assert.equal(r.rowCount, 1);
    // SQL 读取先排除已封禁账户，原会话必须失效，页面不得展示恢复入口。
    assert.equal(await session(ban.page, () => ban.page.reload()), "SESSION_EXPIRED");
    await ban.page.getByRole("heading", { name: "登录已过期" }).waitFor();
    await denied(ban.page);
  });
  await check("上游认证失效拒绝", async () => {
    invalid.revoke();
    assert.ok(
      ["SESSION_EXPIRED", "UNAUTHORIZED"].includes(
        await session(invalid.page, () => invalid.page.reload()),
      ),
    );
    await denied(invalid.page);
  });
  assert.equal(failed.length, 0);
}

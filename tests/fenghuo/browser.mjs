// 同一正式 UI，N 个独立 Chromium 上下文。只从各自收到的房间投影决策，动作通过真实按钮发送。

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cardFaces } from "@odysseia/fenghuo-sanguo/catalog";
import { chromium, expect } from "@playwright/test";
import { choose } from "./players.mjs";
import { localTable, origin } from "./site.mjs";

const n = Number(process.argv[2]);
assert.ok([5, 8].includes(n));
const path = join("test-results", "fenghuo-live", String(n));
await mkdir(path, { recursive: true });
const { qa, close } = await localTable();
const browser = await chromium.launch({
  headless: true,
  args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
});
const stats = {
  players: n,
  links: 0,
  frames: 0,
  actions: 0,
  quietCounters: 0,
  errors: [],
  stages: {},
  shots: [],
  resumed: false,
  dead: 0,
};
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
async function open(loc) {
  if ((await loc.getAttribute("open")) === null) await loc.locator("summary").click();
}
async function shot(p, label) {
  if (stats.shots.includes(label)) return;
  stats.shots.push(label);
  await p.evaluate(() =>
    Promise.all([
      document.fonts.ready,
      ...[...document.images].map((i) => i.decode().catch(() => {})),
    ]),
  );
  await p.screenshot({
    path: join(path, label + ".png"),
    animations: "disabled",
    fullPage: label.startsWith("result"),
    timeout: 5000,
  });
}
function observe(client, r) {
  if (!r || r.game !== "fh" + n || typeof r.self !== "number") return;
  const v = r.frame?.view;
  if (v?.players && r.phase === "playing") {
    stats.frames++;
    if (v.self && v.self.seat !== r.self) stats.errors.push("席位不一致");
    for (const seat of v.players) {
      if (
        "hand" in seat ||
        (seat.role != null && seat.seat !== r.self && seat.seat !== v.lord && !seat.dead)
      )
        stats.errors.push("他席私密信息");
    }
    stats.dead = Math.max(stats.dead, v.players.filter((t) => t.dead).length);
  }
  if (client.room?.roomId === r.roomId && r.version < client.room.version) return;
  client.room = r;
}
async function enterPage(i) {
  const u = await qa.login(i);
  const mobile = i === 1;
  const ctx = await browser.newContext({
    viewport: mobile ? { width: 844, height: 390 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
  });
  await ctx.addCookies(
    Object.entries(u.cookies).map(([name, value]) => ({
      name,
      value,
      url: origin,
      httpOnly: true,
      sameSite: "Strict",
    })),
  );
  const p = await ctx.newPage();
  p.setDefaultTimeout(5000);
  const c = { p, mobile, i };
  p.on("pageerror", () => stats.errors.push("网页异常"));
  p.on("websocket", (ws) => {
    stats.links++;
    ws.on("framereceived", ({ payload }) => {
      const s = String(payload);
      if (s.startsWith('42["room:state",')) observe(c, JSON.parse(s.slice(2))[1]);
      else if (/^43\d+\[/.test(s)) observe(c, JSON.parse(s.slice(s.indexOf("[")))[0]?.room);
    });
    ws.on("framesent", ({ payload }) => {
      if (String(payload).includes('"type":"act"')) stats.actions++;
    });
  });
  await p.goto(origin);
  await p.locator(".og-lobby").waitFor();
  return c;
}
async function group(users) {
  const [host, ...guests] = users,
    p = host.p;
  await p
    .locator(".og-card")
    .filter({ hasText: "烽火三国 · " + n + "人" })
    .click();
  await shot(p, "lobby");
  await button(p.locator(".og-dock"), "和好友玩").click();
  const invite = p.locator(".club-team .club-invites");
  await open(invite);
  await invite.getByRole("searchbox").fill("合成玩家");
  await button(invite, "搜索").click();
  await expect(invite.locator(".candidate")).toHaveCount(n - 1);
  for (const candidate of await invite.locator(".candidate").all()) await candidate.click();
  await shot(p, "invite");
  await button(invite, "邀请 " + (n - 1) + " 人").click();
  await Promise.all(
    guests.map(async ({ p }) => {
      const box = p.locator(".club-invites");
      await open(box);
      await button(box.locator(".offer"), "接受").click();
    }),
  );
  await expect(p.locator(".chairs li strong")).toHaveCount(n);
  await shot(p, "waiting");
  await Promise.all(users.map(({ p }) => button(p, "准备").click()));
  console.log("ready", n, stats.links);
}
async function tap(c, loc) {
  const l = loc.first();
  if (c.mobile) await l.tap({ timeout: 1600 });
  else await l.click({ timeout: 1600 });
}
async function draft(c) {
  const p = c.p;
  await p.locator(".fh-candidate").first().waitFor();
  await shot(p, c.mobile ? "choose-phone" : "choose");
  await tap(c, p.locator(".fh-candidate"));
  await tap(c, p.locator(".fh-lock"));
}
async function pick(c, r, a) {
  const { p } = c;
  const v = r.frame.view;
  const o = v.self.actions.find((z) => z.key === a.key);
  if (["lord", "choose"].includes(v.stage)) return draft(c);
  const stop = p.locator(".fh-stop:enabled");
  const ok = p.locator(".fh-command.fh-primary:enabled");
  if (["pass", "end"].includes(a.type)) return tap(c, stop);
  const hand = v.self.hand;
  if (
    (o.skill || !a.cards.length || ["order", "respond"].includes(a.type)) &&
    a.type !== "discard"
  ) {
    const alt = p.locator(".fh-alternative:enabled");
    if (await alt.count()) {
      const title = await alt.first().textContent();
      if (title.trim() === o.label || title.trim() === "操作") {
        await tap(c, alt);
        if (title.trim() === "操作")
          await tap(c, p.locator(".fh-action").filter({ hasText: o.label }));
      }
    }
  }
  for (const id of a.cards) {
    const idx = hand.findIndex((t) => t.id === id);
    const gear = v.players.find((t) => t.seat === r.self)?.equipment.find((t) => t.id === id);
    const l = gear
      ? p
          .locator(".fh-gear")
          .filter({ hasText: cardFaces.find((t) => t.artId === gear.artId).name })
      : idx >= 0
        ? p.locator(".fh-hand-list:not(.fh-expanded) .fh-hand-card").nth(idx)
        : p.locator(".fh-extra-card[aria-pressed=false]").first();
    await tap(c, l);
  }
  for (const target of a.targets)
    await tap(c, p.locator('.fh-aim .fh-portrait[aria-label^="选择目标' + (target + 1) + '号位"]'));
  if (!(await ok.count()) && (await stop.count())) {
    await tap(c, stop);
    return;
  }
  await tap(c, ok);
}
let clients = [];
async function battle() {
  let end = Date.now() + 720000;
  const hardLimit = end + 720000;
  let counterVersion = -1;
  let last = Date.now();
  while (Date.now() < end) {
    assert.equal(stats.errors.length, 0);
    if (clients.every((c) => c.room?.phase === "finished")) return;
    let found = false;
    for (const c of clients) {
      const { p } = c;
      const r = c.room;
      if (r?.phase !== "playing") continue;
      const v = r.frame?.view;
      if (!v?.self?.actions.length) continue;
      // 每个公共反制窗口只追加一次自然走钟时间，不随人数或同窗补帧累加。
      if (v.stage === "counter" && r.stateVersion > counterVersion) {
        counterVersion = r.stateVersion;
        end = Math.min(hardLimit, end + 5000);
      }
      const key = [r.gameId, r.stateVersion, v.baseVersion, v.stage].join("/");
      if (key === c.last) continue;
      c.last = key;
      const action = choose(r.frame, r.self);
      if (!action) {
        // 新目标也是进度。未换窗仍按原来的停滞时限检查。
        assert.equal(v.stage, "counter");
        assert.deepEqual(
          v.self.actions.map((o) => o.type),
          ["pass"],
        );
        stats.quietCounters++;
        last = Date.now();
        continue;
      }
      found = true;
      const label = v.stage;
      stats.stages[label] = (stats.stages[label] ?? 0) + 1;
      if (label !== "lord" && label !== "choose") {
        await p.locator(".fh-home").waitFor();
        if (c.mobile) await shot(p, "phone");
        else await shot(p, "battle");
        if (!stats.resumed && label === "play" && !c.mobile) {
          stats.resumed = true;
          c.room = null;
          await p.reload();
          await p.locator(".fh-home").waitFor();
          assert.equal(c.room.self, r.self);
          assert.equal(c.room.gameId, r.gameId);
          assert.deepEqual(c.room.frame.view.self.hand, v.self.hand);
          assert.equal(c.room.frame.clock.deadline, r.frame.clock.deadline);
        }
        if (["respond", "rescue", "skill", "counter"].includes(label)) await shot(p, label);
        if (stats.dead) await shot(p, "fallen");
      }
      try {
        await pick(c, r, action);
      } catch (err) {
        console.log(
          "step",
          c.i,
          v.stage,
          v.self.actions.map((o) => o.type),
          await p
            .locator(".fh-commands")
            .innerText({ timeout: 500 })
            .catch(() => ""),
        );
        await shot(p, "debug-" + label);
        throw err;
      }
      last = Date.now();
      if (stats.actions % 50 === 0) console.log("progress", stats.actions, stats.dead, label);
    }
    if (!found) {
      if (Date.now() - last > 15000) {
        console.log(
          "stuck",
          clients.map((c) => [
            c.room?.phase,
            c.room?.frame?.view?.stage,
            c.room?.frame?.view?.self?.actions.length,
          ]),
        );
        throw Error("操作没有推进");
      }
      await delay(35);
    }
  }
  throw Error("未能在限时内结束");
}
try {
  clients = await Promise.all(Array.from({ length: n }, (_, i) => enterPage(i)));
  await group(clients);
  await battle();
  const first = clients[0].room;
  const winners = new Set();
  for (const c of clients) {
    await expect(c.p.locator(".fh-final-seats article")).toHaveCount(n);
    winners.add(await c.p.locator(".fh-outcome h2").innerText());
  }
  assert.equal(winners.size, 1);
  stats.winner = [...winners][0];
  assert.notEqual(stats.winner, "对局中止");
  await shot(clients[0].p, "result");
  await shot(clients[1].p, "result-mobile");
  await Promise.all(clients.map(({ p }) => button(p, "再来一局").click()));
  for (const c of clients) if (c.room?.phase === "waiting") await button(c.p, "准备").click();
  await Promise.all(clients.map(({ p }) => p.locator(".fh-choose").waitFor()));
  await expect
    .poll(
      () =>
        clients.filter(
          (c) =>
            c.room?.phase === "playing" &&
            c.room.roomId === first.roomId &&
            c.room.gameId !== first.gameId,
        ).length,
      { timeout: 5000 },
    )
    .toBe(n);
  assert.equal(new Set(clients.map((c) => c.room.gameId)).size, 1);
  assert.equal(new Set(clients.map((c) => c.room.self)).size, n);
  stats.rematch = true;
  assert.equal(stats.errors.length, 0);
  assert.ok(stats.resumed);
  console.log("complete", stats);
  await writeFile(join(path, "summary.json"), JSON.stringify(stats, null, 2));
} catch (err) {
  console.log(
    "failure",
    err.message.slice(0, 390),
    err.stack
      .split("\n")
      .filter((l) => l.includes(".mjs:"))
      .slice(-4),
  );
  if (clients[0]) await shot(clients[0].p, "failure").catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  await close();
}

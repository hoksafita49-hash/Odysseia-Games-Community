// 独立入口。只记录隔离样例，绝不接受外部站点作为输入。
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { checkHandLayout } from "./hand-layout.mjs";
import { measureVisualPerf } from "./visual-perf.mjs";

const sizes = [
  [390, 844],
  [844, 390],
  [430, 932],
  [932, 430],
  [1536, 698],
  [1920, 1080],
];
const tables = [
  ["x", "红方行棋", ".x-grid button", 90],
  ["d", "首出", ".d-hand button", 20],
  ["m1", "大众打牌", ".m-hand button", 14],
  ["m2", "四川打牌", ".m-hand button", 14],
];
function by(page, name) {
  return page.getByRole("button", { name, exact: true });
}
async function operate(locator, touch) {
  if (touch) await locator.tap();
  else await locator.click();
}
async function go(page, url, name, opts = {}) {
  const target = new URL(url);
  target.search = new URLSearchParams({ scene: name, clean: "1", ...opts }).toString();
  await page.goto(target.href);
  await page.locator(".v-tools").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
}
async function shot(page, dir, name) {
  await page.screenshot({ path: join(dir, name + ".png"), fullPage: false });
}
async function verifyLayout(page) {
  return page.evaluate(() => {
    const { scrollWidth: w, scrollHeight: h } = document.documentElement;
    const problems = [];
    if (w > innerWidth + 1 || h > innerHeight + 1) problems.push("文档溢出 " + w + "×" + h);
    const controls = document.querySelectorAll(
      ".v-tools button,.v-seat-button,.m-hand button,.d-hand button,.moves button,.x-grid button",
    );
    for (const [i, control] of [...controls].entries()) {
      const r = control.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const name = control.className + "#" + i;
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1)
        problems.push("越界 " + name);
      if (control.disabled) continue;
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!control.contains(at))
        problems.push("中心遮挡 " + name + " ← " + at?.tagName + "." + String(at?.className));
    }
    return problems;
  });
}
async function toggleCounter(p, touch, enabled) {
  await operate(by(p, "对局设置"), touch);
  const control = p.getByRole("switch", { name: "记牌器", exact: true });
  assert.equal(await control.getAttribute("aria-checked"), String(!enabled));
  await operate(control, touch);
  assert.equal(await p.locator(".v-shortcut").count(), Number(enabled));
  assert.equal(await p.locator(".v-counter").count(), Number(enabled));
}
async function readCounter(p, game, expected) {
  const digits = p.locator(game === "d" ? ".dv-points output" : ".mj-count-row b");
  assert.equal(await digits.count(), game === "d" ? 15 : game === "m1" ? 34 : 27);
  const groups = p.locator(".mj-count-row");
  const tabs = p.locator(".mj-tabs button");
  if (game !== "d" && [390, 844].includes(p.viewportSize().width))
    assert(await tabs.first().isVisible(), "窄屏未见记牌器分页");
  if (game !== "d" && (await tabs.first().isVisible())) {
    const rows = game === "m1" ? 4 : 3;
    assert.equal(await tabs.count(), rows);
    for (let i = 1; i <= rows; i++) {
      const row = i % rows;
      const tab = tabs.nth(row);
      assert.equal(await tab.innerText(), ["万", "条", "筒", "风箭"][row]);
      await tab.tap();
      assert.equal(await tab.getAttribute("aria-pressed"), "true");
      assert.equal(await p.locator(".mj-count-row:visible").count(), 1);
      const rowDigits = groups.nth(row).locator("b:visible");
      assert.equal(await rowDigits.count(), row === 3 ? 7 : 9);
      const marks = (await rowDigits.allTextContents()).map(Number);
      assert.equal(
        marks.reduce((a, b) => a + b, 0),
        [2, 6, 4, 0][row],
        "当前花色已见数不符",
      );
    }
  } else {
    assert.equal(await digits.filter({ visible: true }).count(), await digits.count());
  }
  const values = (await digits.allTextContents()).map(Number);
  assert(values.every((n) => Number.isInteger(n) && n >= 0 && n <= 4));
  assert.equal(
    values.reduce((sum, n) => sum + n, 0),
    expected,
  );
}
async function matrix(page, url, dir, width, height, touch) {
  const paired = width === 390 || width === 844;
  const issues = [];
  for (const [game, scene, selector, count] of tables) {
    const id = game + "-" + width + "x" + height;
    try {
      await go(page, url, scene);
      const buttons = page.locator(selector);
      assert.equal(await buttons.count(), count);
      assert.equal(await page.locator(".v-shortcut,.v-counter").count(), 0);
      await shot(page, dir, id);
      if (game === "m1" || game === "m2") await checkHandLayout(page, count);
      for (const msg of await verifyLayout(page)) issues.push(id + " " + msg);
      if (game === "d") {
        const hand = page.locator(".d-hand");
        assert.equal(await hand.locator(".dv-index.top:visible").count(), count);
        assert.equal(await hand.locator(".dv-emblem:visible").count(), 1);
        assert(await buttons.last().locator(".dv-emblem").isVisible());
      }
      if (game === "x") {
        const role = page.locator(".xv-bottom .v-role");
        assert.equal(await role.innerText(), "红方 · 我");
        assert(await role.evaluate((el) => el.scrollWidth <= el.clientWidth), "象棋本人角色被截断");
        await operate(by(page, "h2 炮"), touch);
        assert.equal(await page.locator(".x-grid .target").count(), 12);
        assert.equal(await page.locator(".x-grid .xv-eat").count(), 1);
        assert(await by(page, "h9 马").isEnabled());
        assert(
          await page.locator(".x-grid .xv-eat").evaluate((el) => {
            const ring = getComputedStyle(el, "::after");
            return ring.animationName === "none" && Number.parseFloat(ring.borderTopWidth) >= 2;
          }),
          "可吃环首帧未完整绘制",
        );
        await shot(page, dir, id + "-cannon");
        await operate(by(page, "对局设置"), touch);
        assert.equal(await page.getByRole("switch", { name: "记牌器" }).count(), 0);
        continue;
      }
      if (!paired) continue;
      const selected = buttons.first();
      await operate(selected, touch);
      assert.equal(await selected.getAttribute("aria-pressed"), "true");
      await shot(page, dir, id + "-off");
      await toggleCounter(page, touch, true);
      await readCounter(page, game, game === "d" ? 34 : 12);
      await shot(page, dir, id + "-on");
      if (game === "m1" || game === "m2") await checkHandLayout(page, count);
      for (const msg of await verifyLayout(page)) issues.push(id + " 计数展开 " + msg);
      assert.equal(await selected.getAttribute("aria-pressed"), "true");
      await operate(by(page, "收起记牌器"), touch);
      assert.equal(await page.locator(".v-counter").count(), 0);
      await operate(by(page, "展开记牌器"), touch);
      await readCounter(page, game, game === "d" ? 34 : 12);
      await operate(selected, touch);
      assert.equal(await selected.getAttribute("aria-pressed"), "false");
      await toggleCounter(page, touch, false);
    } catch (e) {
      issues.push(id + " " + String(e.message).split("\n")[0]);
      await shot(page, dir, id + "-error");
    }
  }
  return issues;
}
// 回放按钮和临时过场都是绝对定位。不能只检查可点击中心，禁用手牌也不得被遮挡。
async function checkExchangeFrame(page, withReplay = true) {
  const rects = await page.evaluate(() => {
    const rect = (el) => el.getBoundingClientRect();
    const replay = document.querySelector(".lab-advance")?.getBoundingClientRect();
    const notice = document.querySelector(".sc-note");
    const panel = document.querySelector(".sc-flow");
    const controls = document.querySelector(".m-area");
    const overlap = (a, b) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const covered = (selector) =>
      [...document.querySelectorAll(selector)].some((el) => overlap(rect(el), replay));
    return {
      seats: document.querySelectorAll(".v-seat-button").length,
      hidden:
        replay &&
        covered(
          ".v-seat-button, .m-exchange summary, .v-tools button, .m-hand button, .moves button",
        ),
      bounded:
        replay &&
        replay.width >= 44 &&
        replay.height >= 44 &&
        replay.top >= 0 &&
        replay.left >= 0 &&
        replay.right <= innerWidth &&
        replay.bottom <= innerHeight,
      separate:
        rect(panel).bottom <= rect(controls).top + 0.5 &&
        ["hidden", "clip"].includes(getComputedStyle(panel).overflowY),
      note: notice?.textContent.trim(),
      collision:
        notice &&
        [...controls.querySelectorAll('button,[role="status"]')].some((b) =>
          overlap(rect(b), rect(notice)),
        ),
      tiles: document.querySelectorAll(".sc-flight .sc-back").length,
    };
  });
  assert.equal(rects.seats, 4);
  if (withReplay) assert(rects.bounded && !rects.hidden, "回放按钮越界或遮挡控件");
  assert(rects.separate, "换牌过场进入操作区");
  assert.equal(rects.note, "换给下家");
  assert(!rects.collision, "方向提示覆盖操作");
  assert(await page.locator(".sc-note").isVisible());
  return rects.tiles;
}
async function reducedExchange(page, url) {
  const replay = by(page, "回放下一帧");
  const toggle = async () => {
    await by(page, "对局设置").tap();
    await page.getByRole("switch", { name: "减少动态效果" }).tap();
    await by(page, "对局设置").tap();
  };
  for (const mode of ["系统", "桌内", "中途"]) {
    await go(page, url, "换牌回放");
    if (mode === "系统") await page.emulateMedia({ reducedMotion: "reduce" });
    if (mode === "桌内") await toggle();
    try {
      await replay.tap();
      await page.locator(".sc-note").waitFor();
      if (mode === "中途") {
        assert.equal(await checkExchangeFrame(page), 12, "普通模式未见四组扣牌");
        await page.emulateMedia({ reducedMotion: "reduce" });
      } else assert.equal(await page.locator(".sc-flight").count(), 0, mode + "减动下仍生成过场");
      await page.locator(".sc-flight").waitFor({ state: "detached" });
      assert.equal(await checkExchangeFrame(page), 0);
      await by(page, "缺万").tap();
      assert.equal(await by(page, "缺万").getAttribute("aria-pressed"), "true");
    } finally {
      if (mode === "桌内") await toggle();
      else await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    assert.equal(await checkExchangeFrame(page), 0, "关闭减动后不重播");
    console.log("换牌方向与定缺可操作", mode);
  }
}
async function sequences(page, url, dir) {
  // 触控轨迹逐点记录，无脚本改样式、裁图或暂停动画。
  await go(page, url, "首出");
  await toggleCounter(page, true, true);
  const cards = page.locator(".d-hand button");
  const session = await page.context().newCDPSession(page);
  const touch = async (type, n) => {
    const box = n === null ? null : await cards.nth(n).boundingBox();
    await session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : [],
    });
  };
  try {
    await touch("touchStart", 0);
    await shot(page, dir, "drag-0");
    await touch("touchMove", 8);
    await shot(page, dir, "drag-1");
    await touch("touchMove", 3);
    await shot(page, dir, "drag-2");
    await touch("touchEnd", null);
    assert.equal(await page.locator(".d-hand [aria-pressed=true]").count(), 4);
    await by(page, "重选").tap();
    assert.equal(await page.locator(".d-hand [aria-pressed=true]").count(), 0);
    await shot(page, dir, "drag-3");
  } finally {
    await session.detach();
  }
  await go(page, url, "农民手牌");
  await by(page, "展开记牌器").tap();
  await readCounter(page, "d", 37);
  await go(page, url, "叫地主");
  await by(page, "展开记牌器").tap();
  await page.locator(".v-counter").getByText("等待定地主").waitFor();
  await go(page, url, "观战");
  assert.equal(await page.locator(".v-shortcut,.d-hand,.v-counter").count(), 0);
  for (const [scene, missing, profile] of [
    ["首出", "记录缺失", "d"],
    ["大众打牌", "大众缺记录", "m1"],
    ["四川打牌", "四川缺记录", "m2"],
  ]) {
    await go(page, url, scene);
    if (profile !== "d") await toggleCounter(page, true, true);
    await go(page, url, missing);
    await by(page, "展开记牌器").tap();
    await page.locator(".v-counter").getByText("本局记录不完整，暂不可用").waitFor();
    await go(page, url, scene, { profile: "b", names: "same" });
    assert.equal(await page.locator(".v-shortcut,.v-counter").count(), 0);
    await go(page, url, scene, { names: "long" });
    await by(page, "展开记牌器").tap();
    await readCounter(page, profile, profile === "d" ? 34 : 12);
    await shot(page, dir, profile + "-name");
  }
  await go(page, url, "三种吃法");
  await shot(page, dir, "claim-0");
  assert.equal(await page.locator('button[data-move="chi"]').count(), 3);
  await by(page, "吃 1万 2万").tap();
  assert.equal(await page.locator(".m-hand .marked").count(), 2);
  await shot(page, dir, "claim-1");
  await by(page, "确认吃 1万 2万").tap();
  await by(page, "重置").waitFor();
  await shot(page, dir, "claim-2");
  await go(page, url, "换三张");
  for (let i = 0; i < 3; i++) await page.locator(".m-hand button").nth(i).tap();
  await shot(page, dir, "exchange-3");
  await by(page, "确认换牌").tap();
  await by(page, "重置").waitFor();
  await shot(page, dir, "exchange-4");
  await go(page, url, "定缺");
  await shot(page, dir, "suit-0");
  await by(page, "缺万").tap();
  await shot(page, dir, "suit-1");
  await by(page, "确认缺万").tap();
  await by(page, "重置").waitFor();
  await shot(page, dir, "suit-2");
  await page.locator(".m-bar").getByText("等待同步", { exact: true }).waitFor();
  await checkExchangeFrame(page, false);
  const frames = {};
  for (const [key, title] of Object.entries({
    capture: "吃子",
    move: "走子",
    deal: "发牌",
    play: "出牌",
    bomb: "炸弹",
    plane: "飞机",
    rocket: "火箭",
    spring: "春天",
    exchange: "换牌",
  })) {
    await go(page, url, title + "回放");
    if (key === "capture") await by(page, "h2 炮").tap();
    await shot(page, dir, key + "-a");
    await by(page, "回放下一帧").tap();
    const start = Date.now();
    frames[key] = [];
    for (const [suffix, ms] of [
      ["b", 0],
      ["c", 100],
      ["d", 350],
      ["e", 850],
    ]) {
      await page.waitForTimeout(Math.max(0, start + ms - Date.now()));
      frames[key].push({
        suffix,
        elapsed: Date.now() - start,
        active: await page.evaluate(
          () => document.getAnimations().filter((a) => a.playState === "running").length,
        ),
      });
      if (key === "exchange") await checkExchangeFrame(page);
      await shot(page, dir, key + "-" + suffix);
    }
  }
  await writeFile(join(dir, "frames.json"), JSON.stringify(frames, null, 2));
  await reducedExchange(page, url);
}
async function cycle(p) {
  for (const [scene, selector] of [
    ["红方行棋", ".x-grid"],
    ["大众打牌", ".m-hand"],
    ["换三张", ".m-sichuan .m-hand"],
    ["定缺", ".m-sichuan button[data-suit]"],
    ["首出", ".d-hand"],
  ]) {
    await p.getByLabel("场景").selectOption({ label: scene });
    await p.locator(selector).first().waitFor();
    if (scene === "红方行棋") await by(p, "h2 炮").click();
    if (scene === "首出") await p.locator(".d-hand button").first().click();
    await p.waitForTimeout(270);
  }
}
export async function check(url) {
  assert.equal(new URL(url).hostname, "127.0.0.1");
  const dir = await mkdtemp(join(tmpdir(), "odys-visual-"));
  const browser = await chromium.launch({ channel: process.env.WEB_BROWSER ?? "chrome" });
  const issues = [];
  const log = { version: browser.version(), sizes, issues };
  console.log("隔离回放，非真人联机", dir, log.version);
  try {
    for (const [width, height] of sizes) {
      const touch = width < 1000;
      const p = await browser.newPage({
        viewport: { width, height },
        isMobile: touch,
        hasTouch: touch,
        deviceScaleFactor: 1,
      });
      p.setDefaultTimeout(4000);
      p.on("pageerror", (e) => issues.push(width + " " + e.message));
      await p.route("**/*", (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
      try {
        issues.push(...(await matrix(p, url, dir, width, height, touch)));
        if (width === 844) {
          try {
            await sequences(p, url, dir);
          } catch (e) {
            issues.push("触控与回放 " + e.message.split("\n")[0]);
          }
        }
        if (width === 1536) {
          for (const [key, scene] of Object.entries({
            check: "将军",
            mate: "将死",
            draw: "协议和",
            black: "黑方视角",
            bid: "叫地主",
            rob: "抢地主",
            finished: "终局",
            bottom: "暗加倍",
            follow: "跟牌",
            locked: "换牌已锁",
            river: "大众牌河",
            pong: "同面碰牌",
            kong: "补杠观战",
            wins: "一炮双响",
            blood: "血战在席",
            end: "血战终局",
          })) {
            await go(p, url, scene);
            await shot(p, dir, key);
          }
          await go(p, url, "首出", { clean: "0" });
          await cycle(p);
          log.perf = await measureVisualPerf(p, cycle, { rounds: 5 });
          console.log("性能采样", JSON.stringify(log.perf));
        }
      } finally {
        await p.close();
      }
      console.log("完成采集", width, height, "累计待核", issues.length);
    }
  } finally {
    await browser.close();
    await writeFile(join(dir, "result.json"), JSON.stringify(log, null, 2));
  }
  assert.deepEqual(issues, []);
}

// NODE_ENV=test node tests/party/fog-private.mjs。单页串行，真实房间和 Vue 之间仅传本席帧。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FOG_VERSION_2, fogHarborEngine as fog } from "@odysseia/bluff-deck/fog-harbor";
import * as d1 from "@odysseia/doudizhu";
import * as mj from "@odysseia/mahjong";
import { assembleSix } from "@odysseia/server/four/runtime";
import * as x1 from "@odysseia/xiangqi";
import { chromium } from "@playwright/test";
import { build } from "vite";
import { freePlan, loadFreeEngine } from "../free-v2-01/free-private.mjs";

assert.equal(process.env.NODE_ENV, "test");
const { factory } = await assembleSix({
  installed: { x1, d1, m1: mj, m2: mj },
  freePlan,
  loadFreeEngine,
});

// 甲首发，丁质疑后安全剪红。第二轮丁暗出、丙质疑，停在丁只余黄蓝的十五秒窗口。
async function room() {
  const id = randomUUID(),
    gameId = randomUUID();
  const members = [..."甲乙丙丁"].map((name, seat) => ({
    seat,
    id: randomUUID(),
    displayName: `船员${name}`,
    ready: false,
    until: null,
  }));
  const draws = [0, 0, 0, 0, 2];
  const ctx = { now: 0, random: () => draws.shift() ?? 0 };
  let state = fog.init({ gameId, ruleVersion: FOG_VERSION_2 }, ctx).state;
  for (const type of ["play", "challenge", "cut", "play", "challenge"]) {
    const seat = state.actor;
    const view = fog.project(state, seat);
    const action =
      type === "play"
        ? { type, cardIds: [view.hand[0].id] }
        : type === "cut"
          ? { type, fuse: view.fuses[0] }
          : { type };
    state = fog.reduce(
      state,
      { gameId, seat, actionId: randomUUID(), expectedVersion: state.actionVersion, action },
      ctx,
    ).state;
  }
  const snapshot = {
    format: "free-v2/fog",
    id,
    gameId,
    members,
    held: [],
    host: 0,
    locator: "unused",
    epoch: 1,
    readyEpoch: 1,
    pause: 0,
    at: 0,
    offset: 0,
    revision: 1,
    publicRevision: 1,
    snapshot: fog.snapshot(state),
  };
  let now = 0;
  let record = { id, revision: 1, snapshot };
  const receipts = new Map();
  const service = factory(
    {
      load: async () => [structuredClone(record)],
      receipt: async (owner, key) => receipts.get(owner + key) ?? null,
      async save(change) {
        record = structuredClone(change.record);
        for (const r of change.receipts) receipts.set(r.owner + r.actionId, r.digest);
      },
    },
    () => now,
    async () => true,
  );
  await service.start();
  service.assertRestored();
  const online = (i, value) => service.presence(members[i].id, value);
  for (const { seat } of members) await online(seat, true);
  const send = async (i, command) => {
    const result = await service.command(members[i], command, () => true);
    assert(result.ok, "房间未接受本席操作");
  };
  return {
    view: (i) => service.view(members[i].id),
    send,
    online,
    leave: (i) => send(i, { type: "leave", roomId: id, gameId, actionId: randomUUID() }),
    async tick(t) {
      now = t;
      await service.pulse();
    },
    close: () => service.pause(),
  };
}

async function assets() {
  const built = await build({
    configFile: fileURLToPath(new URL("../../vite.config.ts", import.meta.url)),
    envDir: false,
    publicDir: false,
    logLevel: "error",
    build: { write: false, sourcemap: false, emptyOutDir: false },
    plugins: [
      {
        name: "fog-private",
        transformIndexHtml: {
          order: "pre",
          handler(html) {
            assert.equal(html.split("/src/main.ts").length, 2);
            return html.replace("/src/main.ts", "/test/fog-private-page.ts");
          },
        },
      },
    ],
  });
  const files = new Map();
  for (const item of built.output) {
    if (item.type === "chunk")
      for (const key of Object.keys(item.modules))
        assert(
          !/\/(?:games|apps\/server)\//.test(key.replaceAll("\\", "/")),
          "浏览器不得包含引擎或服务端",
        );
    files.set(`/${item.fileName}`, item.type === "chunk" ? item.code : Buffer.from(item.source));
  }
  return files;
}

async function pageFor(browser, files, mobile, run) {
  const origin = "https://fog.invalid";
  const viewport = mobile ? { width: 844, height: 390 } : { width: 1440, height: 900 };
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  try {
    let errors = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const key = url.pathname === "/" ? "/index.html" : url.pathname;
      if (url.origin !== origin || !files.has(key) || route.request().method() !== "GET") {
        errors++;
        return route.abort();
      }
      const mime = {
        html: "text/html",
        js: "text/javascript",
        css: "text/css",
        svg: "image/svg+xml",
        png: "image/png",
        webp: "image/webp",
        woff2: "font/woff2",
      };
      return route.fulfill({
        contentType: mime[key.split(".").at(-1)],
        body: files.get(key),
        headers: {
          "Content-Security-Policy":
            "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
        },
      });
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors++;
      return socket.close();
    });
    const page = await context.newPage();
    // 记录真实动效调用。音频仅记录播放尝试，隔离上下文里不接输出设备。
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      window.effects = { tones: 0, splashes: 0 };
      Element.prototype.animate = function (...args) {
        if (this.matches(".cast .splash")) window.effects.splashes++;
        return animate.apply(this, args);
      };
      Object.defineProperty(window, "AudioContext", {
        get() {
          window.effects.tones++;
        },
      });
    });
    page.setDefaultTimeout(3500);
    page.on("pageerror", () => errors++);
    await page.goto(origin);
    const show = (frame) => page.evaluate((r) => window.showFog(r), frame);
    const actions = () => page.evaluate(() => window.takeFogActions());
    const effects = () => page.evaluate(() => window.effects);
    await run(page, show, actions, effects);
    assert.equal(errors, 0, "隔离页面不得报错或发起外部请求");
  } finally {
    await context.close();
  }
}

async function splash(page, near) {
  const dot = page.locator(".cast .splash");
  await dot.waitFor();
  const at = await dot.evaluate((el) => [
    Math.round(Number.parseFloat(el.style.left)),
    el.style.top,
  ]);
  assert.deepEqual(at, near ? [50, "89%"] : [83, "45%"], "彩漆应落在丁的相对席位");
}

async function check(browser, files) {
  const lab = await room();
  let pending, end;
  try {
    await pageFor(browser, files, true, async (page, show, actions, effects) => {
      const wires = page.locator(".fh-wire");
      const confirm = page.getByRole("button", { name: "确认剪断", exact: true });
      const selected = async () => {
        assert.equal(
          await wires.last().getAttribute("aria-pressed"),
          "true",
          "待剪同窗内应保留本人的实际选择",
        );
        assert(await confirm.isEnabled());
        await wires.last().tap({ trial: true });
        await confirm.tap({ trial: true });
        assert.equal((await actions()).length, 0);
      };
      await show(lab.view(3));
      await confirm.waitFor();
      assert(await confirm.isDisabled());
      assert.deepEqual(await effects(), { tones: 0, splashes: 0 });
      assert.equal(await wires.count(), 2);
      assert((await wires.last().textContent()).includes("蓝线"));
      await wires.last().tap();
      await selected();
      const first = await effects();
      assert(first.tones > 0, "主动选线应有声音反馈");
      for (const [width, height] of [
        [390, 844],
        [844, 390],
      ]) {
        await page.setViewportSize({ width, height });
        await selected();
      }
      const old = await confirm.elementHandle();
      await lab.tick(1000);
      await lab.leave(1);
      await show(lab.view(3));
      await selected();
      await old.evaluate((el) => el.click());
      await old.dispose();
      assert.equal((await actions()).length, 0);
      await lab.online(3, false);
      await show(null);
      await lab.tick(3000);
      await lab.online(3, true);
      await lab.leave(2);
      const back = lab.view(3);
      assert.equal(back.frame.clock.deadline - back.frame.clock.now, 72000);
      await show(back);
      await confirm.waitFor();
      assert(await confirm.isDisabled());
      const seconds = Number.parseInt(await page.locator(".fh-clock time").textContent(), 10);
      assert(seconds > 60 && seconds <= 72, "恢复后展示本席剩余时限");
      assert.deepEqual(await effects(), first, "旁席离开、转屏、接回应静默");
      assert.equal(
        await page.locator(".fh-turnover,.fh-paint,.fh-wire[aria-pressed=true]").count(),
        0,
      );
      pending = lab.view(0);
      await wires.last().tap();
      await confirm.tap();
      assert(await confirm.isDisabled());
      const sent = await actions();
      assert.equal(sent.length, 1);
      assert.equal(sent[0].expectedVersion, back.stateVersion);
      assert.deepEqual(sent[0].action, { type: "cut", slot: 2 });
      await lab.send(3, sent[0]);
      end = lab.view(0);
      assert.deepEqual(end.partyResult, { winner: 0, paint: 3 });
      await show(lab.view(3));
      await page.getByText("本局落败", { exact: true }).waitFor();
      assert.equal(await page.locator(".victor bdi").textContent(), "船员甲");
      await splash(page, true);
      const result = await effects();
      assert.equal(result.splashes, 1);
      await show(lab.view(3));
      await show(null);
      await show(lab.view(3));
      await page.locator(".victor").waitFor();
      assert.equal(await page.locator(".splash").count(), 0, "恢复终局不得补播");
      assert.deepEqual(await effects(), result);
      assert.equal((await actions()).length, 0);
    });
    await pageFor(browser, files, false, async (page, show, actions, effects) => {
      await show(pending);
      await page.locator(".fh-verdict").waitFor();
      assert.equal(await page.locator(".fh-wire").count(), 0);
      await show(end);
      await page.getByText("本局获胜", { exact: true }).waitFor();
      assert.equal(await page.locator(".victor bdi").textContent(), "船员甲");
      assert.equal(await page.locator(".caption-line small").textContent(), "4 号位剪中触发线");
      await splash(page, false);
      assert.deepEqual(await effects(), { tones: 0, splashes: 1 });
      // 换局后，即使同是甲获胜、丁出局，超时和主动离开都没有实际剪线。
      for (const timeout of [true, false]) {
        const next = await room();
        try {
          await next.leave(1);
          await next.leave(2);
          await show(next.view(0));
          await page.locator(".fh-verdict").waitFor();
          if (timeout) await next.tick(15000);
          else await next.leave(3);
          const settled = next.view(0);
          assert.equal(settled.partyResult.paint, null);
          await show(settled);
          await page.getByText("本局获胜", { exact: true }).waitFor();
          assert.equal(await page.locator(".victor bdi").textContent(), "船员甲");
          assert.equal(await page.locator(".splash,.caption-line small").count(), 0);
          assert.deepEqual(await effects(), { tones: 0, splashes: 1 });
        } finally {
          await next.close();
        }
      }
      assert.equal((await actions()).length, 0);
    });
  } finally {
    await lab.close();
  }
}

// 丁剪红后在下轮超时。换端时只有余数，不能在桌面补画另一根断线。
async function checkPublic(browser, files) {
  const lab = await room();
  try {
    const restored = async (page) => {
      const count = page.locator(".fh-home.out .fh-bomb text");
      await count.waitFor();
      assert.equal(await count.textContent(), "余 2");
      const bounds = await count.boundingBox();
      assert(bounds && bounds.x > 0 && bounds.y > 0);
      assert(bounds.x + bounds.width < page.viewportSize().width);
      assert(bounds.y + bounds.height < page.viewportSize().height);
      assert.equal(await page.locator(".fh-wire-cut,.fh-controls button,.fh-paint").count(), 0);
      assert.equal(await page.locator(".fh-empty").textContent(), "已出局 · 观战中");
      assert.equal(await page.locator(".fh-guest.acting bdi").textContent(), "船员丙");
    };
    await pageFor(browser, files, true, async (page, show) => {
      await show(lab.view(3));
      await page.locator(".fh-home .fh-wire-cut").waitFor();
      assert.equal(await page.locator(".fh-home .fh-bomb").getAttribute("aria-label"), "已剪红线");
      await lab.tick(15000);
      await show(lab.view(3));
      await restored(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await restored(page);
      await lab.online(3, false);
    });
    await pageFor(browser, files, false, async (page, show, actions) => {
      await lab.online(3, true);
      await show(lab.view(3));
      await restored(page);
      await page.reload();
      await show(lab.view(3));
      await restored(page);
      for (const t of [45000, 75000]) await lab.tick(t);
      const end = lab.view(3);
      await show(end);
      await page.getByText("本局落败", { exact: true }).waitFor();
      for (const seat of [0, 1, 2]) {
        await lab.send(seat, {
          type: "again",
          roomId: end.roomId,
          gameId: end.gameId,
          readyEpoch: end.readyEpoch,
          actionId: randomUUID(),
        });
      }
      await show(lab.view(3));
      await page.getByRole("button", { name: "再来一局" }).click();
      const requests = await actions();
      assert.equal(requests.length, 1);
      await lab.send(3, requests[0]);
      const next = lab.view(3);
      assert.notEqual(next.gameId, end.gameId);
      await show(next);
      await page.locator(".fh-home .fh-bomb[aria-label='三根引线完好']").waitFor();
      assert.equal(await page.locator(".fh-hand button").count(), 5);
      assert.equal(await page.locator(".fh .out,.fh-wire-cut,.fh-bomb text").count(), 0);
    });
  } finally {
    await lab.close();
  }
}

const files = await assets();
const browser = await chromium.launch({
  headless: true,
  args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  if (process.argv[2] !== "--public") {
    await check(browser, files);
    console.log("骗子酒馆待剪、转屏、恢复、胜负与彩漆通过");
  }
  await checkPublic(browser, files);
  console.log("骗子酒馆淘汰后余线数、转屏、换端、刷新及原桌再开通过");
} finally {
  await browser.close();
}

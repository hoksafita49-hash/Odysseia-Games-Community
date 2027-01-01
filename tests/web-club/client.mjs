// 与 free-v2-00/players.mjs 使用同一回环代理和合成上游。登录后从网页选区，不带个人入桌入口。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webPaths } from "@odysseia/core";
import { expect } from "@playwright/test";
import { api, site } from "../phase1/loopback.mjs";

const authorize = "https://discord.com/oauth2/authorize";
const out = new URL("../../test-results/web-club/", import.meta.url);
const desktop = { width: 1440, height: 900 };
const portrait = { width: 390, height: 844 };
const landscape = { width: 844, height: 390 };

export const button = (parent, name) =>
  parent.getByRole("button", { name, exact: typeof name === "string" });

// 只计授权、连接及操作种类，不留请求内容、账号、凭据或牌面。
function meter(page) {
  const counts = { authorization: 0, links: 0, errors: 0 };
  page.on("pageerror", () => counts.errors++);
  page.on("websocket", (socket) => {
    counts.links++;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.startsWith("42")) return;
      try {
        const [channel, packet] = JSON.parse(payload.slice(payload.indexOf("[")));
        const op =
          channel === "room:command"
            ? packet.type
            : channel === "web:lobby"
              ? packet.input.type
              : undefined;
        if (op) counts[op] = (counts[op] ?? 0) + 1;
        if (op === "invite" && packet.input.via !== "web") counts.errors++;
      } catch {
        counts.errors++;
      }
    });
  });
  return counts;
}

export async function login(browser, lab, plan, index, mobile, contexts) {
  const context = await browser.newContext({
    viewport: mobile ? portrait : desktop,
    hasTouch: mobile,
    isMobile: mobile,
    acceptDownloads: false,
    serviceWorkers: "block",
  });
  contexts.push(context);
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  const counts = meter(page);
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site || url.origin === api) return route.continue();
    if (url.origin + url.pathname !== authorize) return route.abort();
    counts.authorization++;
    return route.fulfill({ contentType: "text/html", body: "<title>合成授权</title>" });
  });
  const name = plan.identities[index].username;
  const client = { page, mobile, name, counts };
  await page.goto(site);
  await press(client, button(page, "使用 Discord 登录"));
  await page.waitForURL(`${authorize}**`);
  const callback = new URL(lab.issue(plan.game, index, page.url()));
  assert.equal(callback.origin + callback.pathname, api + webPaths.callback);
  const reply = await page.goto(callback.href);
  assert.equal((await reply.request().redirectedFrom().response()).status(), 303);
  await page.waitForURL(`${site}/`);
  const session = await context.request.get(lab.front.target + webPaths.session, {
    maxRedirects: 0,
  });
  assert.equal(session.status(), 200);
  assert.equal((await session.json()).user.displayName, name);
  assert.equal(counts.authorization, 1);
  return client;
}

export async function press(client, target) {
  await target.waitFor();
  await expect(target).toBeEnabled();
  await target.evaluate((el) =>
    el.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" }),
  );
  // 不能靠强制点击、脚本触发或点控件边角绕过固定底栏和抽屉。
  await expect
    .poll(() =>
      target.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
        );
      }),
    )
    .toBe(true);
  if (client.mobile) await target.tap();
  else await target.click();
}

export async function turn(client, wide) {
  assert(client.mobile);
  const size = wide ? landscape : portrait;
  await client.page.setViewportSize(size);
  await client.page.waitForFunction(
    (horizontal) => matchMedia("(orientation: landscape)").matches === horizontal,
    wide,
  );
  await fits(client.page);
}

export async function fits(page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          document.body.textContent.trim().length > 0,
      ),
    )
    .toBe(true);
}

export async function backToGame(client) {
  // 沿用 friend-visibility 的受控事件。无头浏览器多页常同时为前台，此项不冒充原生切屏。
  const { page, counts } = client;
  const links = counts.links;
  await page.evaluate(async () => {
    const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
    const state = Object.getOwnPropertyDescriptor(document, "visibilityState");
    try {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((done) => setTimeout(done, 100));
    } finally {
      if (hidden) Object.defineProperty(document, "hidden", hidden);
      else Reflect.deleteProperty(document, "hidden");
      if (state) Object.defineProperty(document, "visibilityState", state);
      else Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  await expect(page.locator(".link-recovery")).toHaveCount(0);
  assert.equal(counts.authorization, 1);
  assert.equal(counts.links, links);
}

export async function capture(client, game, stage) {
  const { page } = client;
  await fits(page);
  assert.equal(page.url(), `${site}/`);
  // 只截大厅、等待桌和公开观战，实战本人手牌、授权和邀请通知不留图。
  await expect(
    page.locator(".club.playing, .offer, dialog[open], [role=alert]:visible"),
  ).toHaveCount(0);
  await expect(page.locator(".og-lobby,main.waiting,[data-watch-table]")).toHaveCount(1);
  const { width, height } = page.viewportSize();
  const filename = `${game}-${stage}-${width}x${height}.png`;
  await mkdir(out, { recursive: true });
  const screenshot = await page.screenshot({
    path: fileURLToPath(new URL(filename, out)),
    animations: "disabled",
    timeout: 10000,
  });
  return { filename, sha256: createHash("sha256").update(screenshot).digest("hex") };
}

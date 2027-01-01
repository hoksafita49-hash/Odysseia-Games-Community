import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { webPaths as path } from "@odysseia/core";
import { callbackParams } from "./issuer.mjs";
import { loopback } from "./loopback.mjs";

const site = "http://127.0.0.1:5173";
let api;
const cookie = async (context) =>
  (await context.cookies(site)).find((c) => c.name === "od_session")?.value;
const status = async (context) => (await context.request.get(api + path.session)).status();
const view = (page) => page.locator("h1").innerText();

// 缓冲真实路由的返回结果，不改判定、响应体或 Set-Cookie。每次只放行一条。
function installGate(app) {
  let active;
  app.addHook("onSend", async (req, reply, payload) => {
    if (active && req.url === path.session && active.entries.length < active.size) {
      const gate = Promise.withResolvers();
      active.entries.push({
        id: req.id,
        status: reply.statusCode,
        same: req.cookies.od_session === active.old,
        release: gate.resolve,
      });
      await gate.promise;
    }
    return payload;
  });
  return async (context, old, size, successFirst, trigger) => {
    const entries = [];
    active = { entries, old, size };
    const order = [];
    let next;
    try {
      await trigger();
      for (let i = 0; i < 300 && entries.length < size; i++) await delay(20);
      assert.equal(entries.length, size, "并发请求未全部到达");
      assert.ok(
        entries.every((e) => e.same),
        "请求未使用同一旧凭据",
      );
      assert.equal(entries.filter((e) => e.status === 200).length, 1);
      assert.equal(entries.filter((e) => e.status === 401).length, size - 1);
      entries.sort((a, b) => (successFirst ? a.status - b.status : b.status - a.status));
      active = undefined;
      for (const entry of entries) {
        const finished = context.waitForEvent("requestfinished", {
          predicate: async (req) =>
            req.url() === site + path.session &&
            (await req.response())?.headers()["x-request-id"] === entry.id,
          timeout: 6000,
        });
        entry.release();
        const response = await (await finished).response();
        assert.equal(response.headers()["x-request-id"], entry.id);
        assert.equal(response.status(), entry.status);
        order.push(response.status());
        if (entry.status === 200) next = await cookie(context);
      }
      assert.ok(next && next !== old, "浏览器未收到轮换后的凭据");
      return { next, order };
    } finally {
      active = undefined;
      for (const entry of entries) entry.release();
    }
  };
}

async function post(context, url, data) {
  const headers = { origin: site };
  const pre = await context.request.post(api + path.bootstrap, { headers });
  assert.equal(pre.status(), 200);
  headers["x-csrf-token"] = (await pre.json()).csrfToken;
  return context.request.post(api + url, { headers, data });
}
async function authorize(context, challenge) {
  const begin = await post(context, path.begin, { version: 1, destination: "home" });
  assert.equal(begin.status(), 200);
  const params = callbackParams(challenge((await begin.json()).authorizationUrl));
  const finish = await context.request.get(`${api + path.callback}?${params}`, { maxRedirects: 0 });
  assert.equal(finish.status(), 303);
  assert.ok(finish.headers().location === `${site}/`);
  return status(context);
}
async function login(context, challenge) {
  assert.equal(await authorize(context, challenge), 200);
  const value = await cookie(context);
  assert.ok(value);
  return value;
}

export async function runRaces({ app, challenge, advance, session, ban, channel }) {
  const gate = installGate(app);
  const isolated = async (value) => (await session(value)).statusCode;
  const front = await loopback(app);
  api = front.target;
  let browser;
  let failures = 0;
  try {
    browser = await front.launch(channel);
    console.log("I1 浏览器", channel ?? "Chromium", browser.version());
    for (const size of [2, 4]) {
      for (const first of [true, false]) {
        const context = await browser.newContext({ serviceWorkers: "block" });
        context.setDefaultTimeout(6000);
        try {
          await context.route("**/*", (route) =>
            new URL(route.request().url()).origin === site ? route.continue() : route.abort(),
          );
          const old = await login(context, challenge);
          const tabs = await Promise.all([context.newPage(), context.newPage()]);
          await Promise.all(
            tabs.map(async (page) => {
              await page.goto(site);
              await page.getByRole("heading", { name: "已登录", exact: true }).waitFor();
            }),
          );
          // 两个标签被浏览器回收后同时重载。普通切屏不会读取会话。
          advance(16);
          const { next, order } = await gate(context, old, size, first, () =>
            Promise.all(
              tabs.map(async (page) => {
                await page.reload({ waitUntil: "domcontentloaded" });
                if (size === 4)
                  await page.evaluate((url) => {
                    void fetch(url, { cache: "no-store" }).then((response) => response.json());
                  }, path.session);
              }),
            ),
          );
          await Promise.all(
            tabs.map((page) =>
              page.getByRole("heading", { name: "正在核验身份" }).waitFor({ state: "hidden" }),
            ),
          );
          const retained = (await cookie(context)) === next;
          const after = await status(context);
          const oldStatus = await isolated(old),
            nextStatus = await isolated(next);
          // 允许页面自行处理跨页通知。测试不刷新、不重试会话，也不写回凭据。
          await Promise.all(
            tabs.map((page) =>
              page
                .getByRole("heading", { name: "已登录", exact: true })
                .waitFor({ timeout: 1500 })
                .catch((error) => {
                  if (error.name !== "TimeoutError") throw error;
                }),
            ),
          );
          const titles = await Promise.all(tabs.map(view));
          const ready =
            titles.every((t) => t === "已登录") &&
            (await Promise.all(tabs.map((page) => page.locator("bdi").isVisible()))).every(Boolean);
          const ok = retained && after === 200 && ready && oldStatus === 401 && nextStatus === 200;
          console.log(
            "I1",
            order.join("→"),
            "保留后继",
            retained,
            "共享读取",
            after,
            "独立旧/新",
            oldStatus,
            nextStatus,
            "双页",
            titles
              .map((t) => (["已登录", "登录已过期", "欢迎入席"].includes(t) ? t : "其他"))
              .join("/"),
            ok ? "通过" : "失败",
          );
          if (!ok) failures++;
          if (retained) {
            assert.equal((await post(context, path.logout)).status(), 200);
            assert.ok(!(await cookie(context)));
            assert.equal(await status(context), 401);
            assert.equal(await isolated(old), 401);
            assert.equal(await isolated(next), 401);
            console.log("I1 退出后共享、旧、新均 401 通过");
          }
        } catch (error) {
          failures++;
          console.log(
            "I1",
            size,
            first ? "成功先到" : "失败先到",
            "断言异常",
            error.stack?.match(/race\.mjs:\d+:\d+/)?.[0] ?? "未知位置",
          );
        } finally {
          await context.close();
        }
      }
    }
    // 两组使用不同上下文。解封后重登失败也不能遮住自然到期用例。
    for (const scenario of ["空闲过期", "封禁解除"]) {
      const context = await browser.newContext();
      try {
        const old = await login(context, challenge);
        if (scenario === "封禁解除") {
          await ban(true);
          try {
            assert.ok([401, 403].includes(await status(context)));
          } finally {
            await ban(false);
          }
        } else {
          advance(31);
          assert.equal(await status(context), 401);
        }
        assert.equal(await isolated(old), 401);
        const stale = (await cookie(context)) === old;
        const code = await authorize(context, challenge);
        const fresh = await cookie(context);
        const ok =
          code === 200 && Boolean(fresh) && fresh !== old && (await isolated(fresh)) === 200;
        assert.equal(await isolated(old), 401);
        console.log(
          "I1",
          scenario,
          "旧凭据 401",
          "原 Cookie 残留",
          stale,
          "重新授权后",
          code,
          ok ? "通过" : "失败",
        );
        if (!ok) failures++;
        if (scenario === "封禁解除" && !ok) {
          // 划分残留凭据影响和账号状态，不能把新的独立上下文成功计为原浏览器成功。
          const clean = await browser.newContext();
          try {
            assert.equal(await authorize(clean, challenge), 200);
            console.log("I1 解封后独立空上下文重新授权通过");
          } finally {
            await clean.close();
          }
        }
      } catch (error) {
        failures++;
        console.log(
          "I1",
          scenario,
          "断言异常",
          error.stack?.match(/race\.mjs:\d+:\d+/)?.[0] ?? "未知位置",
        );
      } finally {
        await context.close();
      }
    }
    assert.equal(failures, 0, "共享 Cookie、双页显示或重登异常");
  } finally {
    await browser?.close();
    await front.close();
  }
}

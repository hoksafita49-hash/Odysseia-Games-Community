import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { site } from "./pages/_worker.js";
import siteWorker from "./site-worker.mjs";

test("独立站样例默认无路由和开放开关，所有访问都先走入口", async () => {
  const config = JSON.parse(
    await readFile(new URL("./site.wrangler.example.json", import.meta.url), "utf8"),
  );
  assert.equal(config.main, "./site-worker.mjs");
  assert.deepEqual(config.routes, []);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.vars, undefined);
  assert.deepEqual(config.assets, {
    directory: "./static",
    binding: "ASSETS",
    run_worker_first: true,
  });
  assert.deepEqual(
    config.services.map((service) => service.binding),
    ["INTERNAL"],
  );
});

function fixture() {
  const assets = [],
    api = [];
  const env = {
    COMMUNITY_OPEN: "approved",
    INTERNAL: {
      async fetch(request) {
        api.push(request);
        return Response.json({ ok: false, error: { code: "UNAUTHORIZED" } }, { status: 401 });
      },
    },
    ASSETS: {
      async fetch(request) {
        assets.push(request);
        return new Response("登录", {
          headers: { "content-type": "text/html", "set-cookie": "unwanted=1" },
        });
      },
    },
  };
  return { assets, api, env };
}

test("独立站默认关闭，缺回源或错误来源时静态入口不开放", async () => {
  const { assets, api, env } = fixture();
  for (const path of ["/", "/invite", "/assets/app.js", "/api/v1/session"]) {
    for (const missing of ["COMMUNITY_OPEN", "INTERNAL"]) {
      const response = await siteWorker.fetch(new Request(site + path), {
        ...env,
        [missing]: undefined,
      });
      assert.equal(response.status, 503);
    }
  }
  for (const url of [
    `${site}/invite?locator=sample`,
    `${site}/hidden`,
    "https://preview.invalid/",
  ]) {
    assert.equal((await siteWorker.fetch(new Request(url), env)).status, 403);
  }
  assert.equal(assets.length + api.length, 0);
});

test("新浏览器直接访问邀请页，只有身份接口接收游戏会话", async () => {
  const { assets, api, env } = fixture();
  const headers = { cookie: "od_session=fixture; ignored=other", authorization: "synthetic" };
  for (const [path, init] of [
    ["/", {}],
    ["/invite", { headers }],
    ["/assets/table.js", { headers }],
  ]) {
    const page = await siteWorker.fetch(new Request(site + path, init), env);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "登录");
    assert.equal(page.headers.has("set-cookie"), false);
    assert.equal(page.headers.get("cache-control"), "private, no-store");
    const asset = assets.at(-1);
    assert.equal(asset.url, site + (path === "/invite" ? "/" : path));
    assert.equal(asset.headers.has("cookie") || asset.headers.has("authorization"), false);
  }
  assert.equal(api.length, 0);
  const rejected = await siteWorker.fetch(new Request(`${site}/api/v1/session`, { headers }), env);
  assert.equal(rejected.status, 401);
  assert.equal(api.length, 1);
  assert.equal(api[0].headers.get("cookie"), "od_session=fixture");
  assert.equal(api[0].headers.has("authorization"), false);
  assert.equal(assets.length, 3);
});

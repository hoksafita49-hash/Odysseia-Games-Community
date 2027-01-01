import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { assemble, inputs } from "./stage.mjs";

const origin = "https://play.example.org";
const revision = "a".repeat(40);
const sourceUrl = "https://code.example.org/community/games/tree/" + revision;
const notice = readFileSync(new URL("../../docs/licenses/browser.txt", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "odysseia-stage-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const out = join(temp, "closed");
  const dist = join(temp, "client");
  const site = read(new URL("./site.wrangler.example.json", import.meta.url));
  const internal = read(new URL("./origin.wrangler.example.json", import.meta.url));
  site.name = "fixture-public";
  site.services[0].service = internal.name = "fixture-internal";
  internal.vpc_services[0].service_id = "synthetic-service";
  const env = {
    ODYSSEIA_ORIGIN: origin,
    ODYSSEIA_SOURCE_URL: sourceUrl,
    ODYSSEIA_REVISION: revision,
  };
  const siteFile = join(temp, "site.wrangler.json");
  const internalFile = join(temp, "origin.wrangler.json");
  function plan(destination = out) {
    writeFileSync(siteFile, JSON.stringify(site));
    writeFileSync(internalFile, JSON.stringify(internal));
    return inputs([siteFile, internalFile, destination], env);
  }
  const files = new Map([
    ["index.html", '<script type="module" src="/assets/index-demo.js"></script>'],
    [
      "assets/index-demo.js",
      JSON.stringify([origin, sourceUrl, "本版本源码", "/THIRD_PARTY_NOTICES.txt"]),
    ],
    ["assets/table-demo.css", ".table{}"],
    ["THIRD_PARTY_NOTICES.txt", notice],
  ]);
  mkdirSync(join(dist, "assets"), { recursive: true });
  for (const [path, data] of files) writeFileSync(join(dist, path), data);
  const run = () => assemble(plan(), dist, files);
  return { out, dist, site, internal, env, plan, files, run };
}

test("站点与内部 Worker 共用同一新来源，固定清单只打包公开文件", async (t) => {
  const f = fixture(t);
  const summary = f.run();
  assert.equal(summary.deployed, false);
  const manifest = read(join(f.out, "stage.json"));
  assert.equal(manifest.revision, revision);
  assert.equal(manifest.origin, origin);
  assert.equal(manifest.sourceUrl, sourceUrl);
  assert.deepEqual(read(join(f.out, "site.wrangler.json")), f.site);
  assert.deepEqual(read(join(f.out, "origin.wrangler.json")), f.internal);
  assert.ok(!Object.hasOwn(f.site, "vars"));
  assert.deepEqual(f.site.routes, []);
  assert.deepEqual(f.internal.routes, []);
  for (const [path, digest] of Object.entries(manifest.files))
    assert.equal(sha(readFileSync(join(f.out, path))), digest);
  assert.deepEqual(readFileSync(join(f.out, "static/THIRD_PARTY_NOTICES.txt")), notice);
  const entry = await import(pathToFileURL(join(f.out, "site-worker.mjs")));
  const internal = await import(pathToFileURL(join(f.out, "origin.js")));
  const env = {
    ASSETS: {
      fetch(request) {
        const path = new URL(request.url).pathname;
        assert.equal(request.headers.has("cookie"), false);
        return new Response(
          readFileSync(join(f.out, "static", path === "/" ? "index.html" : path.slice(1))),
        );
      },
    },
    INTERNAL: {
      fetch(request) {
        return internal.default.fetch(request, {
          GAME: {
            fetch(upstream) {
              assert.equal(upstream.url, "http://127.0.0.1:3061/api/v1/session");
              return Response.json({ ok: false }, { status: 401 });
            },
          },
        });
      },
    },
  };
  const request = (path) => new Request(origin + path, { headers: { cookie: "ignored=data" } });
  for (const path of ["/", "/invite", "/THIRD_PARTY_NOTICES.txt", "/api/v1/session"])
    assert.equal((await entry.default.fetch(request(path), env)).status, 503);
  // 仅在内存中检查现有入口，不把开放标志写入任何配置。
  const mock = { ...env, COMMUNITY_OPEN: "approved" };
  const fetchPath = (path) => entry.default.fetch(request(path), mock);
  assert.equal(await (await fetchPath("/invite")).text(), f.files.get("index.html"));
  assert.ok((await (await fetchPath("/assets/index-demo.js")).text()).includes(sourceUrl));
  assert.equal(await (await fetchPath("/THIRD_PARTY_NOTICES.txt")).text(), notice.toString());
  assert.equal((await fetchPath("/api/v1/session")).status, 401);
  for (const path of ["/stage.json", "/origin.wrangler.json", "/pages/_worker.js"])
    assert.equal((await fetchPath(path)).status, 403);
  const old = new Request("https://games.example.invalid/");
  assert.equal((await entry.default.fetch(old, mock)).status, 403);
  assert.match(
    readFileSync(new URL("./pages/_worker.js", import.meta.url), "utf8"),
    /games\.example\.invalid/,
  );
  assert.throws(f.run);
});

test("站点、源码或版本不符时不写目录", (t) => {
  for (const change of [
    { NODE_ENV: "test" },
    { ODYSSEIA_ORIGIN: "https://games.example.invalid" },
    { ODYSSEIA_ORIGIN: "https://127.0.0.1" },
    { ODYSSEIA_ORIGIN: "http://play.example.org" },
    { ODYSSEIA_ORIGIN: "https://play.example.org/" },
    { ODYSSEIA_ORIGIN: "https://another.example.org" },
    { ODYSSEIA_ORIGIN: "https://play.example.or" },
    { ODYSSEIA_SOURCE_URL: origin + "/tree/" + revision },
    { ODYSSEIA_SOURCE_URL: sourceUrl + "?token=fixture" },
    { ODYSSEIA_SOURCE_URL: sourceUrl.replace("/tree/", "/other/") },
    { ODYSSEIA_REVISION: "b".repeat(40) },
    { ODYSSEIA_REVISION: undefined },
  ]) {
    const f = fixture(t);
    Object.assign(f.env, change);
    assert.throws(f.run);
    assert.equal(existsSync(f.out), false);
  }
});

test("拒绝公开路由、开放标志、额外字段、错误或缺失绑定", (t) => {
  for (const change of [
    (f) => (f.site.routes = ["example.org/*"]),
    (f) => (f.site.vars = { COMMUNITY_OPEN: "approved" }),
    (f) => (f.site.workers_dev = true),
    (f) => (f.site.assets.directory = "./"),
    (f) => (f.site.assets.run_worker_first = false),
    (f) => (f.site.services[0].service = "another"),
    (f) => (f.site.name = f.internal.name),
    (f) => (f.internal.preview_urls = true),
    (f) => (f.internal.routes = [{ pattern: "example.org" }]),
    (f) => (f.internal.upload_source_maps = true),
    (f) => (f.internal.observability.enabled = true),
    (f) => (f.internal.main = "./other.js"),
    (f) => (f.internal.extra = "synthetic"),
    (f) => (f.internal.vpc_services[0].service_id = "<正式六款服务 ID>"),
    (f) => (f.internal.vpc_services[0].binding = "OTHER"),
  ]) {
    const f = fixture(t);
    change(f);
    assert.throws(f.run);
    assert.equal(existsSync(f.out), false);
  }
});

test("拒绝旧文件、缺件、残留文件、无源码入口及过期声明", (t) => {
  for (const change of [
    (f) => writeFileSync(join(f.dist, "assets/index-demo.js"), "stale"),
    (f) => rmSync(join(f.dist, "index.html")),
    (f) => writeFileSync(join(f.dist, "assets/stale.js"), "extra"),
    (f) => mkdirSync(join(f.dist, "old")),
    (f) => writeFileSync(join(f.dist, "assets/table-demo.css.map"), "old"),
    (f) => rmSync(join(f.dist, "THIRD_PARTY_NOTICES.txt")),
    (f) => writeFileSync(join(f.dist, "THIRD_PARTY_NOTICES.txt"), "old"),
    (f) => {
      const data = JSON.stringify([origin, sourceUrl, "/THIRD_PARTY_NOTICES.txt"]);
      f.files.set("assets/index-demo.js", data);
      writeFileSync(join(f.dist, "assets/index-demo.js"), data);
    },
  ]) {
    const f = fixture(t);
    change(f);
    assert.throws(f.run);
    assert.equal(existsSync(f.out), false);
  }
});

test("输出只能是树外全新目录，拒绝缺失参数或覆盖已有路径", (t) => {
  const f = fixture(t);
  assert.throws(() => f.plan("deploy/community/staged"));
  assert.throws(() => f.plan(f.dist));
  assert.throws(() => inputs(["deploy/community/site.wrangler.example.json", "bad", f.out], f.env));
  assert.throws(() => inputs([], f.env));
  assert.deepEqual(readFileSync(join(f.dist, "THIRD_PARTY_NOTICES.txt")), notice);
});

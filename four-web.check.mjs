import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { fourWeb, webCatalog } from "./four-web.mjs";
import { plan } from "./local-run.ts";

const html = await readFile(new URL("./apps/web/index.html", import.meta.url), "utf8");
test("同服入口不硬编码玩法，拒绝重复装配", () => {
  const transform = fourWeb().plugins[0].transformIndexHtml.handler;
  const out = transform(html);
  assert.equal(out.split("/src/launch-main.ts").length, 2);
  assert(out.includes("mountFourClub();"));
  assert(!out.includes("/src/main.ts") && !out.includes("mountFreeClub("));
  assert(out.includes('name="referrer" content="no-referrer"'));
  assert.throws(() => transform(html.replace("/src/main.ts", "/src/other.ts")));
  assert.throws(() => transform(html + html));
  assert.throws(() => transform(out + html));
  assert.throws(() => transform(out));
});

test("首发客户端独立出包，不读取环境文件或公共目录", () => {
  const options = fourWeb();
  assert.equal(options.envDir, false);
  assert.equal(options.publicDir, false);
  assert.equal(options.build.outDir, ".cache/four-client/dist");
});

test("六款正式目录固定，离线验收不会改写正式产物", () => {
  const prior = process.env.NODE_ENV;
  try {
    for (const [mode, folder] of [
      ["production", "six-client"],
      ["test", "six-qa-client"],
    ]) {
      process.env.NODE_ENV = mode;
      const config = fourWeb("six");
      assert.equal(config.build.outDir, `.cache/${folder}/dist`);
      assert.equal(
        config.define["import.meta.env.ODYSSEIA_LOOPBACK"],
        JSON.stringify(mode === "test" ? "yes" : "no"),
      );
      assert.equal(config.envDir, false);
      assert.equal(config.publicDir, false);
      const page = config.plugins[0].transformIndexHtml.handler(html);
      assert.equal(page.split("/src/six-main.ts").length, 2);
      assert.doesNotMatch(page, /\/(?:launch-main|main|seven-main)\.ts/);
    }
  } finally {
    if (prior === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prior;
  }
  assert.throws(() => fourWeb("six", "other"));
});

test("四、六、七款各自选择唯一入口，拒绝混装与目录回退", () => {
  const entries = { four: "launch-main", six: "six-main", seven: "seven-main" };
  assert.equal(webCatalog([]), undefined);
  assert.throws(() => webCatalog(["--other"]));
  assert.throws(() => fourWeb("other"));
  for (const [catalog, entry] of Object.entries(entries)) {
    const flag = `--${catalog}`;
    assert.equal(webCatalog([flag]), catalog);
    const options = fourWeb(catalog);
    assert.equal(options.envDir, false);
    assert.equal(options.publicDir, false);
    const folder = catalog === "six" && process.env.NODE_ENV === "test" ? "six-qa" : catalog;
    assert.equal(options.build.outDir, `.cache/${folder}-client/dist`);
    if (catalog === "seven")
      assert.equal(options.define["import.meta.env.ODYSSEIA_LOOPBACK"], JSON.stringify("yes"));
    const transform = options.plugins[0].transformIndexHtml.handler;
    const output = transform(html);
    assert.equal(output.split(`/src/${entry}.ts`).length, 2);
    for (const other of Object.keys(entries)) {
      assert.throws(() => webCatalog([flag, `--${other}`]));
      assert.throws(() => fourWeb(other).plugins[0].transformIndexHtml.handler(html + output));
    }
  }
});

test("七款预编译图鉴，四款与六款沿用原有依赖", async () => {
  const { scripts } = JSON.parse(await readFile(new URL("./package.json", import.meta.url)));
  for (const catalog of ["four", "six", "seven"]) {
    const name = `build:${catalog}-web`;
    assert.equal(scripts[name], `node local-run.ts ${name}`);
    for (const ci of [false, true]) {
      const [[tsc, ...inputs], web] = plan(ci)[name].build;
      assert.match(tsc, /typescript.*tsc$/);
      assert.deepEqual(inputs, [
        "-b",
        "packages/core",
        ...(catalog === "seven" ? ["games/fenghuo-sanguo"] : []),
      ]);
      assert.deepEqual(web, ["build-web.mjs", `--${catalog}`]);
    }
  }
});

test("七款只加载公开图鉴和 101 张原画，旧入口不解析新图", async () => {
  const assets = await readdir(new URL("./apps/web/src/fenghuo/art/", import.meta.url));
  assert.equal(assets.length, 101);
  for (const catalog of ["four", "six", "seven"]) {
    const check = fourWeb(catalog).plugins[0].transform;
    const inspect = (id) => () => check("", id);
    assert.doesNotThrow(inspect("apps/web/src/fenghuo/frame.ts"));
    assert.doesNotThrow(inspect("apps/web/src/fenghuo/room-clock.ts"));
    for (const file of ["index", "deck", "engine", "board", "speech"]) {
      assert.throws(inspect(`games/fenghuo-sanguo/dist/${file}.js`));
      assert.throws(inspect(`node_modules/@odysseia/fenghuo-sanguo/dist/${file}.js`));
    }
    const allowed = catalog === "seven" ? assert.doesNotThrow : assert.throws;
    allowed(inspect("games/fenghuo-sanguo/dist/catalog.js"));
    allowed(inspect("apps/web/src/fenghuo/FenghuoTable.vue"));
    for (const name of assets) allowed(inspect(`apps/web/src/fenghuo/art/${name}?url`));
    allowed(inspect("C:\\game\\apps\\web\\src\\fenghuo\\art\\S01.webp?url"));
  }
});

test("七款发行入口拒绝合成环境，试玩和正式构建互不覆盖", () => {
  const prior = process.env.NODE_ENV;
  try {
    assert.equal(webCatalog(["--seven-live"]), "seven-live");
    assert.throws(() => webCatalog(["--seven-live", "--seven"]));
    process.env.NODE_ENV = "test";
    assert.throws(() => fourWeb("seven-live"), /测试环境/);
    process.env.NODE_ENV = "production";
    const trial = fourWeb("seven");
    const live = fourWeb("seven-live");
    const flag = "import.meta.env.ODYSSEIA_LOOPBACK";
    assert.equal(trial.define[flag], JSON.stringify("yes"));
    assert.equal(live.define[flag], JSON.stringify("no"));
    assert.equal(trial.build.outDir, ".cache/seven-client/dist");
    assert.equal(live.build.outDir, ".cache/seven-live-client/dist");
    assert.equal(live.envDir, false);
    assert.equal(live.publicDir, false);
    const page = live.plugins[0].transformIndexHtml.handler(html);
    assert.equal(page.split("/src/seven-main.ts").length, 2);
    assert.throws(() => live.plugins[0].transform("", "games/fenghuo-sanguo/dist/deck.js"));
  } finally {
    if (prior === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prior;
  }
});

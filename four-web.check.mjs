import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fourWeb } from "./four-web.mjs";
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
  assert.throws(() => fourWeb("seven"));
  assert.throws(() => fourWeb("six", "other"));
});

test("六款仅保留一个构建命令，先准备公共包", () => {
  const commands = plan(false);
  assert.deepEqual(
    Object.keys(commands).filter((k) => /^build:.+-web$/.test(k)),
    ["build:four-web", "build:six-web"],
  );
  const steps = commands["build:six-web"].build;
  assert.deepEqual(steps[0].slice(1), ["-b", "packages/core"]);
  assert.deepEqual(steps[1], ["build-web.mjs", "--six"]);
});

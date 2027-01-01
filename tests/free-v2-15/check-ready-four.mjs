// 使用实际 Fastify 和四款引擎。身份与存储均为内存替身，不读本机配置，不开端口。
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFourServer, buildSixServer } from "@odysseia/server/four";

const local = "127.0.0.1";
const config = Object.freeze({
  host: local,
  port: 3000,
  origin: "http://127.0.0.1:5173",
  mode: "development",
  oauth: Object.freeze({
    mode: "discord-test",
    redirectUri: "http://127.0.0.1:3000/api/v1/auth/discord/callback",
  }),
  database: Object.freeze({ host: local, port: 55531, database: "odysseia_y005_9bbb7b2e" }),
  redis: Object.freeze({ host: local, port: 56531 }),
  createAdapter: forbidden,
});
function forbidden() {
  assert.fail("就绪检查不能登录或写入");
}
const bridge = {
  kind: "discord",
  begin: forbidden,
  finish: forbidden,
  complete: forbidden,
  inspect: forbidden,
  logout: forbidden,
  originalSeat: forbidden,
  session: forbidden,
};

const partyConfig = Object.freeze({
  ...config,
  database: Object.freeze({ host: local, port: 55561, database: "odysseia_party_test" }),
  redis: Object.freeze({ host: local, port: 56561 }),
});

for (const [entry, server, source, broken] of [
  ["四款", buildFourServer, config, false],
  ["四款", buildFourServer, config, true],
  ["六款", buildSixServer, partyConfig, false],
]) {
  test(entry + (broken ? "恢复失败后持有原句柄并可关闭" : "交接后显式就绪才读取房间"), async () => {
    const calls = [];
    const services = {
      catalog: server === buildSixServer ? "six" : "four",
      auth: { read: forbidden },
      invitations: {},
      rooms: {
        receipt: forbidden,
        save: forbidden,
        async load() {
          calls.push("load");
          if (broken) throw Error("合成恢复失败");
          return [];
        },
      },
      async check() {
        calls.push("check");
      },
      async close() {
        calls.push("close");
      },
    };
    if (server === buildSixServer) {
      // 错误端口和四款专库不能被六款入口借用。拒绝须早于首次访问存储。
      await assert.rejects(server(config, services, bridge));
      await assert.rejects(buildFourServer(partyConfig, services, bridge));
      await assert.rejects(server(partyConfig, { ...services, catalog: "four" }, bridge));
      for (const [key, port] of [
        ["database", 55419],
        ["redis", 56419],
      ]) {
        const mixed = Object.freeze({ ...source, [key]: Object.freeze({ ...source[key], port }) });
        await assert.rejects(server(mixed, services, bridge));
      }
      assert.deepEqual(calls, []);
    }
    const { app } = await server(source, services, bridge);
    let listened = false;
    try {
      app.server.once("listening", () => {
        listened = true;
      });
      assert.deepEqual(calls, ["check"]);
      if (broken) await assert.rejects(app.ready(), /合成恢复失败/);
      else await app.ready();
      assert.deepEqual(calls, ["check", "load"]);
    } finally {
      await app.close();
    }
    assert.equal(listened, false);
    assert.deepEqual(calls, ["check", "load", "close"]);
  });
}

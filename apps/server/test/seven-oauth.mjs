// 构建后执行。只检验登录地址的路由选择，不发起网络请求。
import assert from "node:assert/strict";
import { test } from "node:test";
import cookie from "@fastify/cookie";
import { webPaths } from "@odysseia/core";
import Fastify from "fastify";
import { registerWeb } from "../dist/web.js";

for (const catalog of ["six", "seven"]) {
  for (const temporary of [false, true]) {
    test(`${catalog} 目录${temporary ? "本机" : "正式"}登录跳转遵守宿主绑定`, async () => {
      const app = Fastify();
      await app.register(cookie);
      const origin = temporary ? "http://127.0.0.1:5173" : "https://games.example.invalid";
      const redirectUri = origin + webPaths.callback;
      const clientId = "100000000000000001";
      const state = "s".repeat(43);
      const query = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "identify guilds.members.read",
        state,
        code_challenge_method: "S256",
        code_challenge: "c".repeat(43),
      });
      const authorizationUrl = `https://discord.com/oauth2/authorize?${query}`;
      registerWeb(
        app,
        {
          mode: temporary ? "test" : "community",
          origin,
          oauth: { mode: temporary ? "isolated" : "discord-production", clientId, redirectUri },
        },
        { catalog },
        {
          kind: temporary ? "fixture" : "discord",
          finish: assert.fail,
          begin: async () => ({ authorizationUrl }),
        },
      );
      try {
        const bootstrap = await app.inject({
          method: "POST",
          url: webPaths.bootstrap,
          headers: { origin },
        });
        assert.equal(bootstrap.statusCode, 200);
        const pre = bootstrap.cookies.find((c) => c.name === "od_pre");
        assert(pre);
        assert.equal(!!pre.secure, !temporary);
        const reply = await app.inject({
          method: "POST",
          url: webPaths.begin,
          headers: { origin, "x-csrf-token": bootstrap.json().csrfToken },
          cookies: { od_pre: pre.value },
          payload: { version: 1, destination: "home" },
        });
        assert.equal(reply.statusCode, 200);
        assert.equal(
          reply.json().authorizationUrl,
          temporary && catalog === "seven" ? `${redirectUri}?state=${state}` : authorizationUrl,
        );
      } finally {
        await app.close();
      }
    });
  }
}

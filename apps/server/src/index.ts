import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import cookie from "@fastify/cookie";
import type { AuthAdapter, WebAuthBridge } from "@odysseia/core/server";
import type { GameEngine } from "@odysseia/game-sdk";
import Fastify, { type FastifyReply } from "fastify";
import { verifyCommunity } from "./community.js";
import type { Config } from "./config.js";
import { type FreeFactory, mountRooms } from "./realtime.js";
import type { Services } from "./services.js";
import { registerWeb, reject } from "./web.js";

export { readConfig } from "./config.js";
export { connectServices } from "./services.js";

function protect(reply: FastifyReply) {
  reply
    .header("x-request-id", reply.request.id)
    .header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer");
}

export function buildServer<S = unknown>(
  config: Config,
  services: Services,
  adapter?: AuthAdapter | WebAuthBridge,
  stream?: Writable,
  engine?: GameEngine<S>,
  free?: FreeFactory,
) {
  if (config.mode === "community" || config.oauth.mode === "discord-production") {
    if (!free || engine || !verifyCommunity(config, services, adapter))
      throw Error("正式服只允许专用房间装配");
  } else if (config.oauth.mode === "discord-test") {
    if (config.mode !== "development" || adapter?.kind !== "discord" || !("finish" in adapter))
      throw Error("独立测试应用需要正式适配器");
  } else if (adapter && (config.mode !== "test" || adapter.kind !== "fixture"))
    throw Error("仅测试模式允许注入隔离身份");
  const app = Fastify({
    requestIdHeader: false,
    // 畸形 URL 在普通请求钩子之前失败，禁止框架回显查询串。
    frameworkErrors(_error, _req, reply) {
      protect(reply);
      return reject(reply, "BAD_REQUEST");
    },
    genReqId: () => randomUUID(),
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    logger: {
      base: null,
      ...(stream ? { stream } : {}),
      level: "info",
      redact: {
        paths: ["req", "res", "err", "headers", "cookie", "password", "token", "body", "query"],
        remove: true,
      },
    },
    bodyLimit: 16384,
    requestTimeout: 10000,
    connectionTimeout: 10000,
    forceCloseConnections: "idle",
  });
  app.addHook("onRequest", async (_req, reply) => {
    protect(reply);
  });
  app.addHook("onResponse", async (req, reply) => {
    req.log.info(
      { requestId: req.id, status: reply.statusCode, elapsedMs: Math.round(reply.elapsedTime) },
      "请求结束",
    );
  });
  app.setErrorHandler((err, _req, reply) => {
    const clientError =
      err instanceof Error &&
      "statusCode" in err &&
      typeof err.statusCode === "number" &&
      err.statusCode >= 400 &&
      err.statusCode < 500;
    return reject(reply, clientError ? "BAD_REQUEST" : "INTERNAL");
  });
  app.setNotFoundHandler((_req, reply) => reject(reply, "NOT_FOUND"));
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async (_req, reply) => {
    try {
      await services.check();
    } catch {
      return reject(reply, "NOT_READY");
    }
    return { status: "ready" };
  });
  app.register(cookie);
  const gate = mountRooms(app, config, services, adapter, engine, free);
  const socketCsrf = registerWeb(app, config, services, adapter, gate.join, gate.renew);
  gate.initialize(socketCsrf);
  app.addHook("onClose", async () => {
    // preClose 超时不等于落盘完成。关库必须等待同一次清理，包括在途命令及连接。
    try {
      if (gate.waitForDrain) await gate.waitForDrain();
    } finally {
      await services.close();
    }
  });
  return app;
}

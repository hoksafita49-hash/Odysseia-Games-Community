import { createLogger, createServer } from "vite";
import { expect, it } from "vitest";

it("开发代理拒绝回调和查询串，后端断开时也不向日志写入凭据", async () => {
  const logger = createLogger("silent");
  const errors: string[] = [];
  logger.error = (message) => {
    errors.push(message);
  };
  const dev = await createServer({
    customLogger: logger,
    server: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: "http://127.0.0.1:1" } } },
  });
  try {
    await dev.listen();
    const address = dev.httpServer?.address();
    if (!address || typeof address === "string") throw Error("监听失败");
    for (const path of [
      "/api/v1/auth/discord/callback?code=sensitive",
      "/api/v1/auth/discord/callback",
      "/api/v1/session?state=sensitive",
    ]) {
      const res = await fetch(`http://127.0.0.1:${address.port}${path}`, { redirect: "manual" });
      expect(errors.join(" ")).not.toContain("sensitive");
      expect(res.status).toBe(404);
    }
  } finally {
    await dev.close();
  }
}, 20000);

import { buildServer, connectServices, readConfig } from "./index.js";

async function main() {
  const config = readConfig(process.env);
  const services = connectServices(config);
  let app: ReturnType<typeof buildServer>;
  try {
    const adapter = await config.createAdapter?.(services.auth);
    app = buildServer(config, services, adapter);
  } catch (error) {
    await services.close();
    throw error;
  }
  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    try {
      await app.close();
    } catch {
      app.log.error("服务关闭失败");
      process.exitCode = 1;
    }
  }
  try {
    await app.listen({ host: config.host, port: config.port });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    await stop();
    throw error;
  }
}
main().catch(() => {
  console.error(JSON.stringify({ level: "error", message: "启动失败，请检查本地配置和监听端口" }));
  process.exitCode = 1;
});

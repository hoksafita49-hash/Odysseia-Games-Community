import { chmod } from "node:fs/promises";
import { createServer } from "node:http";
import type { FriendEntry, PrivateDirectory } from "./friend-entry.js";

// 只接受本机项目账户的进程间请求。入口不可通过游戏的监听端口到达。
export async function listenDiscord(
  path: string,
  entry: Pick<FriendEntry, "request">,
  directory: PrivateDirectory,
) {
  let stopping = false;
  const pending = new Set<Promise<unknown>>();
  const server = createServer({ requestTimeout: 5000, maxHeaderSize: 2048 }, async (req, res) => {
    try {
      if (
        req.method !== "POST" ||
        req.url !== "/entry" ||
        req.headers["content-type"] !== "application/json"
      ) {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) {
          res.writeHead(413).end();
          return;
        }
      }
      if (stopping) {
        res.writeHead(503).end();
        return;
      }
      const task = entry.request(JSON.parse(body), directory);
      pending.add(task);
      try {
        const result = await task;
        if (!res.destroyed)
          res
            .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
            .end(JSON.stringify(result));
      } finally {
        pending.delete(task);
      }
    } catch {
      if (!res.destroyed) res.writeHead(503).end();
    }
  });
  server.maxConnections = 32;
  server.timeout = 7000;
  const close = async () => {
    stopping = true;
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    } finally {
      // 连接先断不代表本机写入已完成。由服务停机上限裁定卡死，不提前报告成功或关库。
      await Promise.allSettled(pending);
    }
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  try {
    if (process.platform !== "win32") await chmod(path, 0o600);
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

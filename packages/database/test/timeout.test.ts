import { createServer, type Socket } from "node:net";
import { expect, it } from "vitest";
import { checkSchema, dbConfig, openPool } from "../src/index.js";

it("服务端握手成功但不回复查询时，客户端停止等待并释放连接池", async () => {
  let peer: Socket | undefined;
  const server = createServer((socket) => {
    peer = socket;
    // 仅模拟本机握手完成，之后不再发送查询结果。
    socket.once("data", () => socket.write(Buffer.from([90, 0, 0, 0, 5, 73])));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("无测试端口");
  const config = dbConfig({ NODE_ENV: "test", LOCAL_PG_PASSWORD: "d".repeat(48) });
  const db = openPool({ ...config, port: addr.port });
  try {
    await expect(checkSchema(db)).rejects.toThrow(/Query read timeout/i);
    await db.end();
    expect(db.ended).toBe(true);
  } finally {
    peer?.destroy();
    server.close();
    if (!db.ended) await db.end();
  }
}, 10000);

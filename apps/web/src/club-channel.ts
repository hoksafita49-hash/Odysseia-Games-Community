import type { Socket } from "socket.io-client";

// 大厅和互动各自等待回执，不占用牌桌的单写锁、操作序号或重连接管凭证。
export function clubChannel() {
  let active: Socket | undefined;
  const waiting = new Set<() => void>();

  function close() {
    active = undefined;
    for (const stop of waiting) stop();
    waiting.clear();
  }

  function open(client: Socket) {
    if (active === client) return false;
    close();
    active = client;
    return true;
  }

  function ask(event: "web:areas" | "web:lobby" | "room:social", request: object) {
    const client = active;
    if (!client?.connected) return Promise.resolve(undefined);
    return new Promise<unknown>((resolve) => {
      function done(reply?: unknown) {
        if (waiting.delete(cancel)) resolve(reply);
      }
      function cancel() {
        done();
      }
      waiting.add(cancel);
      try {
        // 获取区域证明与显式通知最多各等一次本机 Bot。回执丢失时仍只查询结果。
        const wait = event === "room:social" ? 8000 : event === "web:areas" ? 14000 : 27000;
        client.timeout(wait).emit(event, request, (err: Error | null, reply?: unknown) => {
          done(!err && active === client ? reply : undefined);
        });
      } catch {
        cancel();
      }
    });
  }

  return { open, close, ask };
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const label = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

export const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

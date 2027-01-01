// 仅供 workerd test 使用。两席独立登录，只处理本局所需的 Socket.IO 默认命名空间文本消息。
// 正式前端仍用 socket.io-client。测试不使用额外回环通道、服务端状态或事件日志。

import { playChess } from "./workerd-chess-game.mjs";
import { chessLogin } from "./workerd-login-probe.mjs";

function need(ok) {
  if (!ok) throw Error("象棋双席状态不符");
}

async function bounded(promise) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error("等待超时")), 5000);
  });
  try {
    return await Promise.race([promise, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function player(browser) {
  const pushes = [];
  let active;
  let sequence = 0;

  async function connect() {
    need(!active);
    const { channel, handshake } = await browser.open();
    const connected = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const link = { channel, closed, phase: "open", pending: null };
    active = link;
    function fail() {
      link.phase = "failed";
      connected.reject(Error("连接失败"));
      link.pending?.reject(Error("回执中断"));
      if (channel.readyState === 1) channel.close(1000);
    }
    channel.addEventListener("error", fail);
    channel.addEventListener("close", ({ code }) => {
      const normal = link.phase === "closing" && [1000, 1005].includes(code);
      if (!normal) fail();
      closed.resolve(normal);
    });
    channel.addEventListener("message", ({ data }) => {
      try {
        need(active === link && typeof data === "string");
        if (data === "2") return channel.send("3");
        if (link.phase === "open") {
          need(data.startsWith("0{") && JSON.parse(data.slice(1)).sid);
          link.phase = "joining";
          channel.send("40" + handshake);
        } else if (link.phase === "joining") {
          need(data.startsWith("40{") && JSON.parse(data.slice(2)).sid);
          link.phase = "playing";
          connected.resolve();
        } else if (data.startsWith("42[")) {
          const tuple = JSON.parse(data.slice(2));
          need(tuple.length === 2 && tuple[0] === "room:state");
          // 双席同时收尾时，对手离线的推送可能先于本端关闭帧到达。
          if (link.phase === "closing") return;
          need(link.phase === "playing");
          pushes.push(tuple[1]);
        } else {
          const ack = link.pending;
          const prefix = "43" + ack?.id;
          need(link.phase === "playing" && ack && data.startsWith(prefix + "["));
          // 只在探针内吞掉一次回执正文，保留双席可独立核对的房间推送。
          if (ack.dropReply) {
            link.pending = null;
            ack.resolve(undefined);
            return;
          }
          const entries = JSON.parse(data.slice(prefix.length));
          need(entries.length === 1 && entries[0]?.ok === true);
          if (ack.sync) need(entries[0].scope === "full" && entries[0].offers.length === 4);
          link.pending = null;
          ack.resolve(entries[0].room);
        }
      } catch {
        fail();
      }
    });
    channel.accept();
    await bounded(connected.promise);
  }

  async function send(command, dropReply = false) {
    need(active?.phase === "playing" && !active.pending);
    need(!dropReply || command.type === "act");
    const ack = Promise.withResolvers();
    const id = sequence++;
    active.pending = { ...ack, id, sync: command.type === "sync", dropReply };
    active.channel.send("42" + id + JSON.stringify(["room:command", command]));
    return bounded(ack.promise);
  }

  async function disconnect(transportOnly = false) {
    if (!active) return;
    const link = active;
    const orderly = link.phase === "playing" && !link.pending;
    if (orderly) {
      link.phase = "closing";
      if (!transportOnly) link.channel.send("41");
    }
    if (link.channel.readyState === 1) link.channel.close(1000);
    const normal = await bounded(link.closed.promise);
    active = undefined;
    need(orderly && normal);
  }
  return { pushes, connect, disconnect, send };
}

export default {
  async test(_ctx, env) {
    need(env.CASE === "chess");
    const clients = [];
    const browsers = [];
    async function seat(locator) {
      const account = await chessLogin(env.PAGES, locator);
      browsers.push(account);
      const client = player(account);
      clients.push(client);
      await client.connect();
      if (locator) {
        // 与四桌页面相同，先从已认证连接确认空席，再兑换邀请。
        need((await client.send({ type: "sync" })) === null);
        await account.join();
      }
      return client;
    }
    try {
      const host = await seat();
      const waiting = await host.send({
        type: "create",
        mode: "free",
        preset: "standard",
        game: "x1",
        actionId: crypto.randomUUID(),
      });
      need(
        waiting.game === "x1" &&
          waiting.phase === "waiting" &&
          waiting.self === 0 &&
          waiting.locator,
      );
      const guest = await seat(waiting.locator);
      // 命名空间就绪早于席位在线落盘。先等访客本人的推送，避免房主过早读取旧状态。
      const until = Date.now() + 5000;
      while (
        !guest.pushes.some(
          (r) =>
            r?.roomId === waiting.roomId &&
            r.self === 1 &&
            r.members.length === 2 &&
            r.members.every((m) => m.online),
        )
      ) {
        need(Date.now() < until);
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      await playChess(clients);
    } finally {
      const closed = await Promise.allSettled(clients.map((c) => c.disconnect()));
      const ended = await Promise.allSettled(browsers.map((b) => b.logout()));
      need([...closed, ...ended].every((r) => r.status === "fulfilled"));
    }
    return true;
  },
};

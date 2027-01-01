import { writeFileSync, writeSync } from "node:fs";

// 仅常驻服务启动 Gateway。注册和刷新只能由各自的正式服维护单元执行。
export function botTask(args) {
  if (!args.length) return { service: "odysseia-bot", action: "start" };
  if (args.length !== 1) return;
  if (args[0] === "--register")
    return { service: "odysseia-bot-register-production", action: "register" };
  if (args[0] === "--refresh-panels")
    return { service: "odysseia-bot-refresh-production", action: "refresh" };
}

export function sevenBot() {
  return launch(true);
}

async function launch(seven) {
  const task = botTask(process.argv.slice(2));
  if (!task) process.exitCode = 1;
  else {
    const { run } = await import("./linux-runtime.mjs");
    await run(task.service, async (read, signal, stopped) => {
      const { createGuildBot, BotConfigurationError } = await import("./dist/live.js");
      const friend = await import("./dist/friend.js");
      signal.throwIfAborted();
      const ports = seven ? friend.sevenFriendPorts() : friend.friendPorts();
      const token = read("botToken");
      if (task.action === "refresh") {
        const { discordRest } = await import("./dist/discord-rest.js");
        const { refreshPublished } = await import("./dist/refresh.js");
        if (!ports.recruitAllowed) throw new BotConfigurationError("未确认面板刷新目标。");
        const n = await refreshPublished(
          ports,
          ports.recruitAllowed,
          discordRest(token, fetch, signal),
          signal,
        );
        writeSync(1, `REFRESHED_${n}\n`);
        return;
      }
      // createGuildBot 会冻结端口副本。先绑定同服网页通道，指令预检通过才开始监听。
      if (task.action === "start") {
        const { attachWeb } = await import("./dist/web-socket.js");
        const { privatePolicy } = await import("./dist/private-policy.js");
        signal.throwIfAborted();
        attachWeb(
          ports,
          privatePolicy(),
          () => bot.status().state === "ready",
          () => writeSync(1, "WEB_UNAVAILABLE\n"),
        );
      }
      const bot = createGuildBot(ports, token);
      // 防止查询指令期间停机后仍然启动连接。
      signal.addEventListener("abort", () => void bot.stop(), { once: true });
      try {
        if (task.action === "register") {
          await bot.register();
          signal.throwIfAborted();
          return;
        }
        const stalled = Promise.withResolvers();
        await bot.start((state) => {
          // 就绪标记随实际 Gateway 状态更新。套接字已创建不代表已连接。
          writeFileSync(`/run/user/${process.getuid()}/odysseia-bot/gateway-state`, state, {
            mode: 0o600,
          });
          if (state === "ready") writeSync(1, "READY\n");
          if (state === "retrying") writeSync(1, "RETRYING\n");
          if (state === "blocked") stalled.resolve();
        });
        await Promise.race([stopped, stalled.promise]);
        if (!signal.aborted) throw new BotConfigurationError("Discord 连接未确认");
      } finally {
        await bot.stop();
      }
    });
  }
}

if (import.meta.main) await launch(false);

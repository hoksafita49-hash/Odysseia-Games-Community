export type BotConfig = Readonly<{
  applicationId: string;
  guildId: string;
  channelId: string;
  panelId?: string;
  origin: string;
}>;

export function isId(id: unknown): id is string {
  return (
    typeof id === "string" && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n
  );
}

function requiredId(id: unknown, key: string) {
  if (!isId(id)) throw Error(`请检查 ${key}，须填写有效的 Discord ID 字符串。`);
  return id;
}

// 本阶段只接受本机 Web 和保留示例域名。新增测试域名须与 Web 端共同核准。
export function approvedOrigin(origin: string | undefined) {
  if (origin !== "http://127.0.0.1:5173" && origin !== "https://game.example.com") {
    throw Error("请检查 APP_ORIGIN，只能使用指定的离线入口。");
  }
  return origin;
}

export function readConfig(env: NodeJS.ProcessEnv): BotConfig {
  if (env.NODE_ENV !== "test" && env.NODE_ENV !== "development") {
    throw Error("离线样例仅支持开发和测试环境。");
  }
  if (env.DISCORD_BOT_TOKEN || env.BOT_TOKEN || env.DISCORD_CLIENT_SECRET || env.SESSION_SECRET) {
    throw Error("离线样例禁止载入凭据。");
  }
  const origin = approvedOrigin(env.APP_ORIGIN);
  const panelId = env.BOT_PANEL_MESSAGE_ID;
  return Object.freeze({
    applicationId: requiredId(env.DISCORD_CLIENT_ID, "DISCORD_CLIENT_ID"),
    guildId: requiredId(env.BOT_GUILD_ID, "BOT_GUILD_ID"),
    channelId: requiredId(env.BOT_CHANNEL_ID, "BOT_CHANNEL_ID"),
    ...(panelId === undefined ? {} : { panelId: requiredId(panelId, "BOT_PANEL_MESSAGE_ID") }),
    origin,
  });
}

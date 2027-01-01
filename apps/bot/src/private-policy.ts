import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { deployment } from "@odysseia/core/deployment";
import { allowsGuild, loginRules } from "./access.js";
import { areaStore } from "./area-store.js";
import { authorization, botApplicationId } from "./config/authorization.js";
import { isId } from "./config.js";

// 日常常驻，无须写入任何开站文件。维护后换一个标记，防止维护前的短期邀请重新生效。
function entryRevision(directory: string): string | null {
  try {
    const mode = readFileSync(join(directory, "entry-mode"), "utf8").trim();
    return /^open:[a-z0-9-]{1,64}$/.test(mode) ? mode : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    try {
      return statSync(directory).isDirectory() ? "normal" : null;
    } catch {
      return null;
    }
  }
}

// 站点由受保护的启动配置固定，网页请求不能指定。
const origin = deployment()?.origin ?? "https://games.example.invalid";
const panelDirectory = join(homedir(), "odysseia", "production", "state", "discord");

export function privatePolicy() {
  const { guildId } = authorization;
  const rules = loginRules(guildId);
  if (!isId(botApplicationId) || rules.length !== 1)
    throw Error("未确认正式服的应用或玩家准入规则。");
  const areas = areaStore(panelDirectory, botApplicationId, guildId);
  const policyVersion =
    1 +
    createHash("sha256")
      .update(JSON.stringify([botApplicationId, rules]))
      .digest()
      .readUInt32BE();
  return {
    origin,
    guildId,
    applicationId: botApplicationId,
    rules,
    policyVersion,
    panelDirectory,
    entryRevision: () => entryRevision(panelDirectory),
    areas,
    tableAllowed: areas.tableAllowed,
  };
}

// 用户级服务的目录由 systemd 创建并在停止时回收，不加入任何 HTTP 或 Cloudflare 路由。
export function discordSocket() {
  if (!allowsGuild(authorization.guildId)) throw Error("未确认正式服授权。");
  const uid = process.getuid?.();
  if (!uid || process.platform !== "linux") throw Error("需要独立的本机用户服务。");
  return `/run/user/${uid}/odysseia-production/discord.sock`;
}

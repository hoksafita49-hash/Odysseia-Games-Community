import { randomBytes } from "node:crypto";
import { chmod, lstat, readdir, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import process from "node:process";
import type { AreaRules } from "./access.js";
import type { FriendResult } from "./cards.js";
import { isId } from "./config.js";
import { record } from "./discord-rest.js";
import type { BotPorts } from "./live-types.js";
import { games, invitees } from "./lobby.js";
import { panelBinding } from "./panel-binding.js";
import { isTeamId } from "./team-panels.js";
import { createWebBridge, type ExistingArea, type WebBatch } from "./web-bridge.js";

type Bridge = ReturnType<typeof createWebBridge>;
type Policy = {
  origin: string;
  guildId: string;
  applicationId: string;
  panelDirectory: string;
  areas: { read: () => Promise<AreaRules> };
};
const routes = new Set(["/areas", "/proof", "/invite", "/recruit"]);
const denied = { ok: false } as const;
const exact = (data: Record<string, unknown>, keys: string[]) =>
  Object.keys(data).length === keys.length && keys.every((k) => Object.hasOwn(data, k));

// 本机服务端必须自行取已登录者身份、原房与邀请记录，不能透传浏览器的请求体。
// 接受的字段按操作穷举，不接受服务路径、角色、可见性、消息正文或任意链接。
export async function dispatchWeb(
  bridge: Bridge,
  guildId: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
) {
  if (signal.aborted || !record(body) || !isId(body.actorId) || !routes.has(path)) return denied;
  const { actorId, source, targetId } = body;
  if (path === "/areas") {
    const { existing = [] } = body;
    const area = (value: unknown): value is ExistingArea =>
      record(value) &&
      isId(value.channelId) &&
      (value.parentId === undefined
        ? exact(value, ["channelId"])
        : isId(value.parentId) && exact(value, ["channelId", "parentId"]));
    if (
      body.guildId !== guildId ||
      !exact(
        body,
        body.existing === undefined ? ["guildId", "actorId"] : ["guildId", "actorId", "existing"],
      ) ||
      !Array.isArray(existing) ||
      existing.length > 32 ||
      !existing.every(area)
    )
      return denied;
    return { ok: true, areas: await bridge.getVisibleAreas(actorId, signal, existing) };
  }
  if (
    !record(source) ||
    source.guildId !== guildId ||
    !isId(source.channelId) ||
    (source.parentId !== undefined && !isId(source.parentId)) ||
    !exact(
      source,
      source.parentId === undefined
        ? ["guildId", "channelId"]
        : ["guildId", "channelId", "parentId"],
    )
  )
    return denied;
  const region = {
    guildId,
    channelId: source.channelId,
    ...(source.parentId ? { parentId: source.parentId } : {}),
  };
  if (path === "/proof") {
    if (
      (targetId !== undefined && !isId(targetId)) ||
      !exact(
        body,
        targetId === undefined ? ["source", "actorId"] : ["source", "actorId", "targetId"],
      )
    )
      return denied;
    const area = await bridge.pairProof(region, actorId, targetId, signal);
    return area ? { ok: true, area } : denied;
  }
  const { teamId, revision, via, type, invitations } = body;
  const game = bridge.enabledGames.find((g) => g === body.game);
  if (
    !game ||
    !isTeamId(teamId) ||
    typeof revision !== "string" ||
    !revision ||
    revision.length > 80
  )
    return denied;
  const keys = ["source", "revision", "actorId", "teamId", "game"];
  // 仅供既有消息绑定使用的本机 nonce。业务去重仍由原服务按邀请引用及原招募记录完成。
  const interactionId = (randomBytes(8).readBigUInt64BE() || 1n).toString();
  const base = { ...region, actorId, revision, game, teamId, interactionId };
  if (path === "/recruit") {
    const { recruitVersion } = body;
    if (
      !exact(body, [...keys, "type", "recruitVersion"]) ||
      (type !== "recruit" && type !== "withdraw") ||
      typeof recruitVersion !== "number" ||
      !Number.isSafeInteger(recruitVersion) ||
      recruitVersion < 1
    )
      return denied;
    return { ok: await bridge.recruit({ ...base, type, recruitVersion }, signal) };
  }
  if (
    !exact(body, [...keys, "via", "invitations"]) ||
    (via !== "dm" && via !== "channel") ||
    !Array.isArray(invitations)
  )
    return denied;
  const batch: WebBatch["invitations"] = [];
  for (const item of invitations) {
    if (
      !record(item) ||
      !exact(item, ["targetId", "inviteId", "expiresAt"]) ||
      !isId(item.targetId) ||
      typeof item.inviteId !== "string" ||
      !/^[\w-]{22}$/.test(item.inviteId) ||
      typeof item.expiresAt !== "number" ||
      !Number.isSafeInteger(item.expiresAt) ||
      item.expiresAt % 1000 !== 0 ||
      item.expiresAt <= Date.now()
    )
      return denied;
    batch.push({ targetId: item.targetId, inviteId: item.inviteId, expiresAt: item.expiresAt });
  }
  if (
    !invitees(
      batch.map((i) => i.targetId),
      games[game][2] - 1,
    )
  )
    return denied;
  return { ok: await bridge.invite({ ...base, via, invitations: batch }, signal) };
}

const limit = 4096;
function respond(res: ServerResponse, status: number, result: unknown = denied) {
  if (!res.destroyed && !res.headersSent)
    res
      .writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Connection: "close",
      })
      .end(JSON.stringify(result));
}

export async function serveWebRequest(
  req: IncomingMessage,
  res: ServerResponse,
  stop: AbortSignal,
  online: () => boolean,
  bridge: Bridge,
  guildId: string,
) {
  const cancel = new AbortController();
  const signal = AbortSignal.any([stop, cancel.signal, AbortSignal.timeout(12000)]);
  res.once("close", () => cancel.abort());
  try {
    if (
      req.method !== "POST" ||
      !req.url ||
      !routes.has(req.url) ||
      req.headers["content-type"] !== "application/json" ||
      req.headers.authorization !== undefined ||
      req.headers.cookie !== undefined ||
      req.headers.forwarded !== undefined ||
      Object.keys(req.headers).some((key) => key.startsWith("x-")) ||
      req.socket.remoteAddress !== undefined
    )
      return respond(res, 404);
    if (signal.aborted || !online()) return respond(res, 503);
    if (Number(req.headers["content-length"]) > limit) return respond(res, 413);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) return respond(res, 413);
      chunks.push(chunk);
    }
    if (!req.complete || !size) return respond(res, 400);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return respond(res, 400);
    }
    if (signal.aborted || !online()) return respond(res, 503);
    const result = await dispatchWeb(bridge, guildId, req.url, body, signal);
    if (signal.aborted || !online()) return respond(res, 503);
    respond(res, 200, result);
  } catch {
    respond(res, 503);
  }
}

// 固定 systemd 用户服务目录。拒绝软链接、其他属主、宽权限和已有端点，绝不主动删除另一个进程的套接字。
async function socketPath() {
  const uid = process.getuid?.();
  if (process.platform !== "linux" || !uid || uid !== process.geteuid?.()) throw Error();
  const directory = `/run/user/${uid}/odysseia-bot`;
  const dir = await lstat(directory);
  if (
    !dir.isDirectory() ||
    dir.uid !== uid ||
    (dir.mode & 0o7777) !== 0o700 ||
    (await realpath(directory)) !== directory
  )
    throw Error();
  return `${directory}/production.sock`;
}

async function listen(guildId: string, bridge: Bridge, stop: AbortSignal, online: () => boolean) {
  const path = await socketPath();
  if (stop.aborted) return;
  const pending = new Set<Promise<void>>();
  const local = new AbortController();
  const closing = AbortSignal.any([stop, local.signal]);
  let accepting = false;
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 2048 },
    (req, res) => {
      const job = serveWebRequest(req, res, closing, () => accepting && online(), bridge, guildId);
      pending.add(job);
      const done = () => pending.delete(job);
      void job.then(done, done);
    },
  );
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 1;
  server.timeout = 14000;
  const failed = () => local.abort();
  server.on("error", failed);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  try {
    await chmod(path, 0o600);
    const socket = await lstat(path);
    if (!socket.isSocket() || socket.uid !== process.getuid?.() || (socket.mode & 0o7777) !== 0o600)
      throw Error();
    accepting = true;
    if (!closing.aborted)
      await new Promise<void>((resolve) =>
        closing.addEventListener("abort", () => resolve(), { once: true }),
      );
    if (local.signal.aborted) throw Error();
  } finally {
    accepting = false;
    local.abort();
    try {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    } finally {
      await Promise.allSettled(pending);
    }
  }
}

// 由 friend-linux 常驻进程注入。仅在正式服指令核对成功后进入监听。
export function attachWeb(
  ports: BotPorts<FriendResult>,
  policy: Policy,
  online: () => boolean,
  failed: () => void,
) {
  const { applicationId, guildId, panelDirectory } = ports;
  if (
    ports.openWeb ||
    !ports.allowsGuild(guildId) ||
    policy.applicationId !== applicationId ||
    policy.guildId !== guildId ||
    policy.panelDirectory !== panelDirectory ||
    policy.origin !== ports.origin
  )
    throw Error("网页通道配置不符。");
  ports.openWeb = async (rest, publish, recruit, stop) => {
    const panels = panelBinding(panelDirectory, applicationId, guildId, rest);
    const prefix = `${applicationId}-${guildId}-`;
    const bridge = createWebBridge(
      { ...ports, allowsGuild: (id) => online() && id === guildId && ports.allowsGuild(id) },
      rest,
      {
        read: policy.areas.read,
        publish,
        recruit,
        async panels() {
          const ids: string[] = [];
          for (const file of await readdir(panelDirectory, { withFileTypes: true }).catch(
            () => [],
          )) {
            if (!file.isFile() || !file.name.startsWith(prefix) || !file.name.endsWith(".panel"))
              continue;
            const id = file.name.slice(prefix.length, -6);
            if (isId(id) && (await panels.read(id).catch(() => undefined))) ids.push(id);
          }
          return ids;
        },
      },
    );
    await listen(guildId, bridge, stop, () => online() && ports.allowsGuild(guildId)).catch(failed);
  };
}

import { lstat, realpath } from "node:fs/promises";
import { request } from "node:http";
import type { AreaPort, VisibleArea } from "./club-channels.js";
import { id } from "./provider.js";

type Route = "/areas" | "/invite" | "/recruit";
type Payload = Record<string, unknown>;
type Call = (
  path: Route,
  body: Payload,
  signal: AbortSignal,
  current: () => boolean,
) => Promise<unknown>;
const object = (x: unknown): x is Payload => !!x && typeof x === "object" && !Array.isArray(x);

// 只接同一 systemd 用户的正式 Bot 通道，不使用请求参数寻址。
export function webAreaPort(...args: [guildId: string]): AreaPort {
  const [guildId] = args;
  const uid = process.getuid?.();
  if (
    !uid ||
    uid !== process.geteuid?.() ||
    process.platform !== "linux" ||
    args.length !== 1 ||
    !id(guildId)
  )
    throw Error("网页大厅需要本机独立运行目录");
  const root = `/run/user/${uid}/odysseia-bot`;
  const socketPath = `${root}/production.sock`;
  return webPort(guildId, "正式服", async (path, body, signal, current) => {
    const [dir, socket, actual] = await Promise.all([
      lstat(root),
      lstat(socketPath),
      realpath(root),
    ]);
    if (
      !dir.isDirectory() ||
      actual !== root ||
      dir.uid !== uid ||
      (dir.mode & 0o7777) !== 0o700 ||
      !socket.isSocket() ||
      socket.uid !== uid ||
      (socket.mode & 0o7777) !== 0o600 ||
      signal.aborted ||
      !current()
    )
      return null;
    const data = Buffer.from(JSON.stringify(body), "utf8");
    if (data.length > 4096) return null;
    return new Promise<unknown>((resolve) => {
      const req = request(
        {
          method: "POST",
          socketPath,
          path,
          agent: false,
          signal,
          headers: {
            "content-type": "application/json",
            "content-length": data.length,
            connection: "close",
          },
        },
        (res) => {
          let size = 0;
          const chunks: Buffer[] = [];
          res.on("error", () => resolve(null));
          res.on("close", () => {
            if (!res.complete) resolve(null);
          });
          if (res.statusCode !== 200 || res.headers["content-type"] !== "application/json") {
            res.destroy();
            resolve(null);
            return;
          }
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 65536) {
              res.destroy();
              resolve(null);
            } else chunks.push(chunk);
          });
          res.on("end", () => {
            try {
              resolve(
                res.complete && !signal.aborted && current()
                  ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
                  : null,
              );
            } catch {
              resolve(null);
            }
          });
        },
      );
      req.on("error", () => resolve(null));
      if (signal.aborted || !current()) {
        req.destroy();
        resolve(null);
        return;
      }
      req.end(data);
    });
  });
}

// 只在大厅选区与玩家明确选择 Discord 通知时使用。桥接失败不能改动现有对局。
export function webPort(guildId: string, title: string, call: Call): AreaPort {
  function active(value: unknown): value is Payload {
    return object(value) && value.ok === true;
  }
  async function post(path: Route, body: Payload, current: () => boolean, abort?: AbortSignal) {
    const timeout = AbortSignal.timeout(12500);
    const signal = abort ? AbortSignal.any([timeout, abort]) : timeout;
    if (!current() || signal.aborted) return null;
    const value = await call(path, body, signal, current).catch(() => null);
    return !signal.aborted && current() && active(value) ? value : null;
  }
  return {
    via: ["channel", "dm"],
    async visible(actorId, signal, existing) {
      if (!id(actorId)) return [];
      const closed = (existing ?? [])
        .filter((r) => r.guildId === guildId)
        .map(({ channelId, parentId }) => ({ channelId, ...(parentId ? { parentId } : {}) }));
      // 分批满足本机接口的消息大小限制。关闭前已招募的原帖仍须由 Bot 复核真实可见性。
      const areas: unknown[] = [];
      for (let i = 0; i < Math.max(1, closed.length); i += 32) {
        const reply = await post(
          "/areas",
          { guildId, actorId, ...(closed.length ? { existing: closed.slice(i, i + 32) } : {}) },
          () => !signal.aborted,
          signal,
        );
        if (!reply || !Array.isArray(reply.areas)) throw Error("暂时无法读取游戏区域");
        areas.push(...reply.areas);
      }
      const visible: VisibleArea[] = [];
      const ids = new Set<string>();
      for (const area of areas) {
        if (
          !object(area) ||
          area.guildId !== guildId ||
          !id(area.id) ||
          area.id === guildId ||
          typeof area.name !== "string" ||
          !area.name.trim() ||
          area.name.length > 200 ||
          ids.has(area.id)
        )
          continue;
        const source = { guildId, channelId: area.id };
        if (area.kind === "text" && area.parentId === undefined)
          visible.push({ source, name: area.name, guild: title });
        else if (
          (area.kind === "thread" || area.kind === "post") &&
          id(area.parentId) &&
          area.parentId !== area.id &&
          area.parentId !== guildId
        )
          visible.push({
            source: { ...source, parentId: area.parentId },
            name: area.name,
            guild: title,
          });
        else continue;
        ids.add(area.id);
      }
      return visible;
    },
    async invite({ source, revision, actorId, teamId, game, via, invitations, current }) {
      if (source.guildId !== guildId) return false;
      return !!(await post(
        "/invite",
        {
          source,
          revision,
          actorId,
          teamId,
          game,
          via,
          // Discord 卡片只精确到整秒。保留本房原始毫秒截止，仅对通知副本对齐。
          invitations: invitations.map(({ targetId, inviteId, expiresAt }) => ({
            targetId,
            inviteId,
            expiresAt: Math.floor(expiresAt / 1000) * 1000,
          })),
        },
        current,
      ));
    },
    async recruit({ source, revision, actorId, teamId, game, type, recruitVersion, current }) {
      if (
        source.guildId !== guildId ||
        !recruitVersion ||
        !Number.isSafeInteger(recruitVersion) ||
        recruitVersion < 1
      )
        return false;
      return !!(await post(
        "/recruit",
        { source, revision, actorId, teamId, game, type, recruitVersion },
        current,
      ));
    },
  };
}

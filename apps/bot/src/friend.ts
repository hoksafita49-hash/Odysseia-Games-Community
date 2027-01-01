import { readFileSync } from "node:fs";
import { request } from "node:http";
import { allowsGuild } from "./access.js";
import { areaInteractions } from "./area-interactions.js";
import { createFriendCards, type FriendResult, friendGames, privateInvitation } from "./cards.js";
import { isId } from "./config.js";
import { record } from "./discord-rest.js";
import type { BotPorts, CardRequest, GameRequest } from "./live-types.js";
import { fenghuo } from "./lobby.js";
import { postInteractions } from "./post-interactions.js";
import { discordSocket, privatePolicy } from "./private-policy.js";

// 仅向本机房间服务发送业务意图。身份凭据、Discord 原始消息、交互令牌均不进入该通道。
type RoomInput =
  GameRequest | (Omit<CardRequest, "inviteRef" | "messageId"> & { inviteId: string });
function requestRoom(socketPath: string, input: RoomInput, signal: AbortSignal) {
  return new Promise<FriendResult>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: "/entry",
        method: "POST",
        agent: false,
        signal,
        headers: { "Content-Type": "application/json" },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 4096) res.destroy(Error("房间回复过长"));
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            if (!res.complete || res.statusCode !== 200) throw Error();
            const data: unknown = JSON.parse(body);
            if (!record(data) || typeof data.status !== "string") throw Error();
            if (
              data.status === "ok" &&
              ((input.op === "create" && !("game" in input && input.game)) ||
                ["panel", "publish", "game", "help"].includes(input.op)) &&
              !Array.isArray(data.games)
            )
              throw Error();
            resolve(data as FriendResult);
          } catch {
            reject(Error("房间服务暂不可用"));
          }
        });
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(input));
  });
}

function panelBanner() {
  try {
    return readFileSync(new URL("../assets/panel-banner.png", import.meta.url));
  } catch (error) {
    if (record(error) && error.code === "ENOENT") return;
    throw Error("无法读取游戏面板横幅。");
  }
}

// 菜单仅显示 Bot 和当前房间服务都支持的游戏。
export function friendPorts(): BotPorts<FriendResult> {
  return roomPorts(friendGames);
}

export function sevenFriendPorts(): BotPorts<FriendResult> {
  return roomPorts(Object.freeze([...friendGames, ...fenghuo]));
}

function roomPorts(released: typeof friendGames): BotPorts<FriendResult> {
  const { guildId, applicationId, origin, panelDirectory, areas, tableAllowed, entryRevision } =
    privatePolicy();
  const socketPath = discordSocket();
  const callRoom = (input: RoomInput, signal: AbortSignal) => {
    if (input.guildId !== guildId || !allowsGuild(guildId))
      throw Error("房间请求与当前服务器不符。");
    return requestRoom(socketPath, input, signal).then((result) => {
      if (result.game && !released.includes(result.game)) throw Error("当前游戏尚未开放。");
      return result;
    });
  };
  const banner = panelBanner();
  return {
    guildId,
    applicationId,
    panelDirectory,
    tableAreas: areas,
    recruitAllowed: tableAllowed,
    entryRevision,
    ...(banner ? { banner } : {}),
    allowsGuild,
    origin,
    ...createFriendCards(released, origin),
    authorize: areas.authorize,
    classifyText: areas.classifyText,
    postArea: postInteractions(areas),
    manageArea: areaInteractions(areas, callRoom),
    game: { request: callRoom },
    cards: {
      reference: (result) => (result.status === "invited" ? result.inviteId : undefined),
      async request({ inviteRef, messageId: _messageId, ...entry }, signal) {
        const result = await callRoom({ ...entry, inviteId: inviteRef }, signal);
        if (entry.op === "join") return { kind: "join", result };
        if (result.status !== "ok" || (entry.game && result.game !== entry.game))
          return { kind: "unavailable" };
        if (entry.op === "decline")
          return { kind: "declined", ...(result.teamId ? { teamId: result.teamId } : {}) };
        const summary = privateInvitation(result);
        if (!summary || !isId(result.targetId) || !result.expiresAt) return { kind: "unavailable" };
        return {
          kind: "send",
          targetId: result.targetId,
          summary,
          expiresAt: result.expiresAt,
          ...(result.teamId ? { teamId: result.teamId } : {}),
        };
      },
    },
  };
}

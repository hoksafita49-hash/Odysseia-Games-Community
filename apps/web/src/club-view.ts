import type { WebLobbyCounts, WebLobbyState } from "@odysseia/core/web-lobby";
import type { ClubArea } from "./club-lobby.js";
import { avatar } from "./gateway.js";
import type { LobbyCounts, LobbyRoom, LobbyView } from "./lobby/lobby.js";

function counts(data: WebLobbyCounts): LobbyCounts {
  return {
    online: data.online,
    waiting: data.waiting,
    playing: data.playing,
    joinable: data.available,
    watchable: data.watching,
  };
}
function portrait(source: string | undefined) {
  const url = avatar(source ?? null);
  return url ? { avatar: url } : {};
}

// 只把已公开的房主资料转给列表。观战凭据和邀请句柄留在当前连接的投影中。
export function lobbyView(
  data: WebLobbyState,
  areas: readonly ClubArea[],
  region: string,
): LobbyView {
  const rooms: LobbyRoom[] = [];
  for (const row of data.rooms) {
    if (row.mode === "friends") continue;
    rooms.push({
      roomId: row.roomId,
      game: row.game,
      phase: "waiting",
      mode: row.mode,
      host: row.owner,
      ...portrait(row.avatar),
      members: row.members,
      capacity: row.capacity,
      publicSlots: row.publicSlots,
      joinable: row.publicSlots > 0,
      watchable: false,
    });
  }
  for (const row of data.spectating) {
    rooms.push({
      roomId: row.roomId,
      game: row.game,
      phase: "playing",
      mode: "watch",
      ...(row.owner ? { host: row.owner, ...portrait(row.avatar) } : {}),
      members: row.count,
      capacity: data.games.find((g) => g.game === row.game)?.capacity ?? row.count,
      publicSlots: 0,
      joinable: false,
      watchable: true,
    });
  }
  const games: LobbyView["games"][number][] = data.games.map((g) => ({
    game: g.game,
    counts: counts(g),
    actions: ["quick", "friends", "create", "browse", "watch", "rules"],
  }));
  // 区域关闭后，服务端仍可返回本页有效的旧招募。仅开放浏览，不恢复创建入口。
  for (const row of rooms) {
    if (row.joinable && !games.some((g) => g.game === row.game)) {
      games.push({ game: row.game, counts: {}, actions: ["browse", "rules"] });
    }
  }
  const seat = data.seat;
  return {
    region,
    server: areas.find((a) => a.id === region)?.guild ?? "",
    regions: areas.map((a) => ({ id: a.id, name: a.name, server: a.guild })),
    counts: counts(data.counts),
    games,
    rooms,
    page: data.page,
    pages: data.pages,
    ...(seat ? { resume: { roomId: seat.roomId, game: seat.game, phase: seat.phase } } : {}),
    settings: true,
  };
}

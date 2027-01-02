import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  banSource,
  emptyAccess,
  gameOpen,
  isGameAccess,
  type TableGame,
  tableGames,
} from "./access.js";

// Bot 独占写入并原子换档。游戏服务在建房、入座和开局时读取当前值，在局操作不依赖该文件。
export function tablePolicy(
  directory: string,
  allowed: (channelId: string, parentId?: string) => boolean,
  guildId?: string,
) {
  const path = join(directory, "game-access.json");
  function local(channelId: string, parentId?: string) {
    let state: unknown;
    try {
      state = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
      state = emptyAccess();
    }
    if (!isGameAccess(state)) return;
    const area = {
      ...(guildId ? { guildId } : {}),
      channelId,
      ...(parentId ? { parentId } : {}),
      excluded: false,
      tableAllowed: true,
    };
    return { state, area };
  }
  // 帖主快捷开启只授予位置，不得覆盖已存的单款设置或禁止。
  function postPolicy(channelId: string, parentId: string) {
    const here = local(channelId, parentId);
    if (!here) return;
    return {
      permitted: gameOpen(here.state, here.area, "table"),
      blockedBy: banSource(here.state, here.area, "table"),
    };
  }
  function gamesFor(channelId: string, parentId?: string): readonly TableGame[] {
    if (!allowed(channelId, parentId)) return [];
    const here = local(channelId, parentId);
    return here ? tableGames.filter((key) => gameOpen(here.state, here.area, key)) : [];
  }
  return Object.assign(
    (channelId: string, parentId?: string, game?: string): boolean => {
      return gamesFor(channelId, parentId).some((key) => game === undefined || game === key);
    },
    {
      gamesFor,
      postPolicy,
    },
  );
}

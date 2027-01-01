import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyAccess, gameOpen, isGameAccess, type TableGame, tableGames } from "./access.js";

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
  function categoryOpen(channelId: string, parentId?: string) {
    const here = local(channelId, parentId);
    return !!here && gameOpen(here.state, here.area, "table");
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
      categoryOpen,
      canInherit: (id: string) => {
        const file = local(id);
        return !!file && file.state.areas[id]?.owner?.table === undefined;
      },
    },
  );
}

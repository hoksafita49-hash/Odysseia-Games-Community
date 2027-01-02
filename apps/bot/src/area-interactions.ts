import { areaPanel } from "./area-panel.js";
import type { areaStore } from "./area-store.js";
import { record } from "./discord-rest.js";
import type { BotPorts, GameRequest } from "./live-types.js";

type Summary = { status: string; waiting: number; playing: number; siteClosed?: true };

export function areaInteractions(
  store: Pick<ReturnType<typeof areaStore>, "read" | "manage">,
  summary: (input: GameRequest, signal: AbortSignal) => Promise<Summary>,
): NonNullable<BotPorts<Summary>["manageArea"]> {
  return async (request, signal, rest) => {
    const { guildId, actorId, channelId, interactionId, parentId } = request;
    signal.throwIfAborted();
    const [rules, guild] = await Promise.all([
      store.read(),
      rest("GET", `/guilds/${guildId}`).catch(() => null),
    ]);
    signal.throwIfAborted();
    if (rules.guildId !== guildId) throw Error("无法核实本服配置。");
    const guildName =
      record(guild) && guild.id === guildId && typeof guild.name === "string"
        ? guild.name
        : "本服务器";
    const state = await summary(
      {
        op: "admin",
        guildId,
        actorId,
        channelId,
        interactionId,
        ...(parentId ? { parentId } : {}),
      },
      signal,
    ).catch(() => null);
    const values =
      state?.status === "ok" &&
      [state.waiting, state.playing].every((x) => Number.isSafeInteger(x) && x >= 0);
    return areaPanel({
      guildName,
      rules,
      running: values ? true : null,
      siteClosed: state?.siteClosed === true,
      roomCount: state && values ? state.waiting + state.playing : null,
    });
  };
}

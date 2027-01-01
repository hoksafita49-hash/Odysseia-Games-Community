import type { WebLobbyGame, WebLobbyRequest } from "@odysseia/core/web-lobby";

const room = (x: unknown) =>
  typeof x === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const handle = (x: unknown) => typeof x === "string" && /^[\w-]{32}$/.test(x);
const optional = (x: unknown, check: (value: unknown) => boolean) => x === undefined || check(x);

/** 只接受协议明示的字段。不允许从网页注入资格、席号、房间来源或 Bot 指令。 */
export function webCommand(raw: unknown, games: readonly WebLobbyGame[]): WebLobbyRequest | null {
  if (!raw || typeof raw !== "object" || Object.getPrototypeOf(raw) !== Object.prototype)
    return null;
  const x = raw as Record<string, unknown>;
  const keys = Reflect.ownKeys(x);
  if (
    keys.some(
      (k) => typeof k !== "string" || Object.getOwnPropertyDescriptor(x, k)?.value === undefined,
    )
  )
    return null;
  const game = (g: unknown) => games.some((item) => item === g);
  const writing = x.type !== "state" && x.type !== "search" && x.type !== "receipt";
  if (writing && !room(x.actionId)) return null;
  const match = (ok: boolean, ...fields: string[]) =>
    ok &&
    keys.every(
      (key) => key === "type" || (writing && key === "actionId") || fields.includes(String(key)),
    )
      ? (x as WebLobbyRequest)
      : null;
  switch (x.type) {
    case "receipt":
      return match(room(x.actionId), "actionId");
    case "state":
      return match(
        optional(x.game, game) &&
          optional(x.page, (p) => typeof p === "number" && Number.isSafeInteger(p) && p > 0),
        "game",
        "page",
      );
    case "search":
      return match(
        typeof x.query === "string" &&
          x.query.trim().length > 0 &&
          x.query.length <= 64 &&
          !/[\p{Cc}\p{Bidi_Control}]/u.test(x.query),
        "query",
      );
    case "create":
      return match(
        game(x.game) &&
          (x.mode === "public" || x.mode === "friends") &&
          optional(x.recruit, (v) => v === false || (v === true && x.mode === "public")),
        "mode",
        "game",
        "recruit",
      );
    case "quick":
      return match(game(x.game), "game");
    case "join":
      return match(
        room(x.roomId) && game(x.game) && optional(x.switchFrom, room),
        "roomId",
        "game",
        "switchFrom",
      );
    case "watch":
      return match(
        room(x.roomId) && game(x.game) && handle(x.watchId),
        "roomId",
        "game",
        "watchId",
      );
    case "invite": {
      const ids = x.targetIds;
      return match(
        room(x.roomId) &&
          ["web", "channel", "dm"].some((via) => via === x.via) &&
          Array.isArray(ids) &&
          ids.length > 0 &&
          ids.length <= (games.includes("fh8") ? 7 : 4) &&
          ids.every(handle) &&
          new Set(ids).size === ids.length,
        "roomId",
        "via",
        "targetIds",
      );
    }
    case "cancel":
      return match(room(x.roomId) && handle(x.inviteId), "roomId", "inviteId");
    case "accept":
      return match(handle(x.inviteId) && optional(x.switchFrom, room), "inviteId", "switchFrom");
    case "decline":
      return match(handle(x.inviteId), "inviteId");
    case "social":
      return match(room(x.roomId) && typeof x.enabled === "boolean", "roomId", "enabled");
    case "transfer":
    case "kick":
      return match(room(x.roomId) && handle(x.targetId), "roomId", "targetId");
    case "enter":
    case "leave":
    case "disband":
    case "openWatch":
    case "closeWatch":
    case "publishRoom":
    case "recruit":
    case "stopPublic":
    case "withdraw":
    case "lock":
    case "unlock":
      return match(room(x.roomId), "roomId");
    default:
      return null;
  }
}

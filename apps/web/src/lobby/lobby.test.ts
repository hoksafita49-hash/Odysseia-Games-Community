import { describe, expect, test } from "vitest";
import {
  catalog,
  initialState,
  type LobbyRoom,
  type LobbyView,
  matches,
  pageRows,
  tableRows,
} from "./lobby.js";

const counts = { online: 7, waiting: 2, playing: 1, joinable: 2, watchable: 1 };
const mixed: LobbyRoom = {
  roomId: "混合桌",
  game: "fog",
  phase: "waiting",
  mode: "mixed",
  members: 1,
  capacity: 4,
  publicSlots: 1,
  joinable: true,
  watchable: false,
};
const view: LobbyView = {
  server: "合成服",
  region: "a",
  regions: [{ id: "a", name: "获准区" }],
  counts,
  games: [
    { game: "fog", counts, actions: ["browse", "watch"] },
    { game: "d1", counts, actions: ["browse", "watch"] },
  ],
  rooms: [
    mixed,
    { ...mixed, roomId: "公开桌", game: "d1", mode: "public", capacity: 3, publicSlots: 2 },
    {
      ...mixed,
      roomId: "观战桌",
      members: 4,
      phase: "playing",
      publicSlots: 0,
      joinable: false,
      watchable: true,
    },
  ],
};

describe("大厅只使用当前区域的可见桌和公开余席", () => {
  test("服务端同页两组各十桌都保留，筛完为空也可翻页", () => {
    const list: LobbyRoom[] = Array.from({ length: 10 }, (_, i) => ({
      ...mixed,
      roomId: `候桌${i}`,
    }));
    for (let i = 0; i < 10; i++)
      list.push({
        ...mixed,
        mode: "watch",
        roomId: `观战${i}`,
        members: 4,
        phase: "playing",
        publicSlots: 0,
        joinable: false,
        watchable: true,
      });
    const rows = tableRows(list, catalog(view));
    const remote = { page: 2, pages: 4 };
    const result = pageRows(remote, 1, rows);
    expect(result).toMatchObject({ ...remote, remote: true });
    expect(result.shown).toHaveLength(20);
    expect(result.shown.filter((row) => matches(row, "fog", "watchable"))).toHaveLength(10);
    expect(result.shown.filter((row) => matches(row, "fog", "near"))).toHaveLength(10);
    expect(pageRows(remote, 1, [])).toEqual({ ...remote, remote: true, shown: [] });
    expect(pageRows({}, 2, rows)).toEqual({
      remote: false,
      page: 2,
      pages: 2,
      shown: rows.slice(10),
    });
  });
  test("仅观战条目不产生加入操作，关闭观战后不再列出", () => {
    const watch: LobbyRoom = { ...mixed, mode: "watch", watchable: true, phase: "playing" };
    const rows = tableRows(
      [watch, { ...watch, phase: "waiting" }, { ...watch, watchable: false }],
      catalog(view),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ join: false, watch: true });
    expect(rows.filter((row) => matches(row, "all", "open"))).toEqual([]);
    expect(rows.filter((row) => matches(row, "all", "near"))).toEqual([]);
  });
  test("最后一个公开名额包含在即将满员中，定向留位不能推成可加入名额", () => {
    const rows = tableRows(view.rooms, catalog(view));
    const list = (filter: Parameters<typeof matches>[2]) =>
      rows.filter((r) => matches(r, "all", filter)).map((r) => r.room.roomId);
    expect(list("near")).toEqual(["混合桌"]);
    expect(list("open")).toEqual(["混合桌", "公开桌"]);
    expect(list("waiting")).toEqual(["混合桌", "公开桌"]);
    expect(list("playing")).toEqual(["观战桌"]);
    expect(list("watchable")).toEqual(["观战桌"]);
    expect(rows.filter((r) => matches(r, "d1", "all")).map((r) => r.room.roomId)).toEqual([
      "公开桌",
    ]);
  });
  test("仅预留、满员、失去加入许可、未开放玩法和不可观战均不生成操作", () => {
    expect(
      tableRows(
        [
          { ...mixed, publicSlots: 0 },
          { ...mixed, members: 4 },
          { ...mixed, joinable: false },
          { ...mixed, game: "m1" },
          { ...mixed, phase: "playing" },
          { ...mixed, phase: "waiting", watchable: true, joinable: false },
        ],
        catalog(view),
      ),
    ).toEqual([]);
    expect(
      tableRows(
        view.rooms,
        catalog({ ...view, games: [{ game: "fog", counts, actions: ["rules"] }] }),
      ),
    ).toEqual([]);
  });
  test("旧区域不再获准时，即使旧列表尚在也不能继续显示", () => {
    const entries = catalog({ ...view, region: "b" });
    expect(entries).toEqual([]);
    expect(tableRows(view.rooms, entries)).toEqual([]);
  });
  test("原席优先，返回状态不包含个人房号和列表", () => {
    const state = initialState({
      ...view,
      resume: { game: "fog", roomId: "原席", phase: "playing" },
    });
    expect(state).toEqual({
      region: "a",
      view: "games",
      selected: "fog",
      game: "all",
      filter: "all",
      page: 1,
      gamesTop: 0,
      roomsTop: 0,
    });
  });
});

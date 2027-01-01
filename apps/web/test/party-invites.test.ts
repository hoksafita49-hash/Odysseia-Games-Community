import { afterEach, expect, it, vi } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import FreeTableRoom from "../src/FreeTableRoom.vue";
import { type FreeRoom, partyOutcomeKey } from "../src/free-room.js";
import PartyOutcome from "../src/party/PartyOutcome.vue";

const members = ([0, 1, 2, 3, 4] as const).map((seat) => ({
  seat,
  displayName: `测试席${seat}`,
  online: true,
  ready: false,
  reconnectUntil: null,
}));
function table(game: "fuse" | "fog", count: number) {
  return {
    game,
    roomId: "测试房",
    mode: "free",
    timing: "标准",
    self: 0,
    host: 0,
    epoch: 1,
    version: 1,
    readyEpoch: 1,
    members: members.slice(0, count),
  } as const;
}
async function page(room: FreeRoom, viaDiscord: boolean) {
  const app = createSSRApp(() =>
    h(FreeTableRoom, {
      room,
      epoch: room.epoch,
      viaDiscord,
      originalOnly: false,
      pending: false,
      error: "",
    }),
  );
  app.provide(partyOutcomeKey, PartyOutcome);
  return (await renderToString(app)).replaceAll(/<!--.*?-->/g, "");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each(["fuse", "fog"] as const)("%s 仅房主有空位时提示定向邀请", async (game) => {
  vi.stubGlobal("location", { origin: "https://game.example.invalid" });
  const room = {
    ...table(game, 2),
    phase: "waiting",
    gameId: null,
    locator: "a".repeat(24),
  } as const satisfies FreeRoom;
  const host = await page(room, true);
  expect(host).toContain("邀请好友");
  expect(host).not.toMatch(/邀请链接|#locator=/);
  expect(host).toMatch(/>\s*准备\s*<\/button>/);
  const guest = await page({ ...room, self: 1 }, true);
  expect(guest).not.toMatch(/邀请链接|#locator=|邀请好友/);
  expect(guest).toMatch(/>\s*准备\s*<\/button>/);
  const full = await page({ ...room, members: members.slice(0, game === "fuse" ? 5 : 4) }, true);
  expect(full).not.toMatch(/邀请链接|#locator=|邀请好友/);
  const local = await page(room, false);
  expect(local).toContain("复制邀请链接");
  expect(local).toContain("#locator=");
  expect(local).not.toContain("邀请好友");
});

it.each(["fuse", "fog"] as const)("%s 结算保留胜者和再开，缺人时按入口提示补邀", async (game) => {
  const room = {
    ...table(game, game === "fuse" ? 1 : 3),
    phase: "finished",
    gameId: "测试局",
    summary: "已结束",
    partyResult: { winner: 0, paint: null },
  } as const satisfies FreeRoom;
  const outcome = await page(room, true);
  expect(outcome).toContain("测试席0");
  expect(outcome).toMatch(/>\s*再来一局\s*<\/button>/);
  expect(outcome).toContain("邀请好友");
  expect(outcome).not.toContain("邀请链接");
  expect(await page(room, false)).toContain("再分享新邀请链接");
  if (game === "fog") {
    const guest = await page({ ...room, self: 1 }, true);
    expect(guest).toContain("请房主");
    expect(guest).not.toMatch(/邀请链接|邀请好友/);
  }
  const enough = { ...room, members: members.slice(0, game === "fuse" ? 2 : 4) };
  expect(await page(enough, true)).not.toMatch(/人数不足|邀请好友/);
});

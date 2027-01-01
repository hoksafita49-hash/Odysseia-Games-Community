// 同一大厅、同一后端，按款开浏览器，避免一次驻留 13 个页面。
import { checkRefresh } from "../free-v2-03/refresh.mjs";
import { checkFreeV2 } from "../free-v2-03/rooms.mjs";

const requested = process.argv.slice(2);
const refresh = requested[0] === "--refresh";
if (refresh) requested.shift();
const all = ["x1", "d1", "m1", "m2"];
const games = requested.length ? requested : all;
if (
  process.env.NODE_ENV !== "test" ||
  !games.every((g) => all.includes(g)) ||
  new Set(games).size !== games.length
) {
  console.error("只接受隔离测试及不重复的首发玩法");
  process.exitCode = 2;
} else {
  let index = 0;
  let stage = "装配";
  try {
    const { withFourPlayers } = await import("./players.mjs");
    const results = await withFourPlayers(games, async (ctx) => {
      stage = "四款目录、邀请与开局";
      const { seats } = await checkFreeV2({ ...ctx, shared: true });
      stage = "同房同局与账号席位";
      const verify = ctx.checkpoint();
      if (refresh) {
        stage = "受邀席原局刷新与本人操作区";
        await checkRefresh(ctx);
      }
      verify();
      index++;
      stage = "回收或进入下一桌";
      return { game: ctx.game, seats };
    });
    for (const { game, seats } of results) {
      console.log(
        game,
        seats,
        "席，共用大厅、受邀开局和席位核对通过",
        refresh ? "受邀席刷新通过" : "",
      );
    }
  } catch (error) {
    const detail = error?.message?.startsWith("免费私房验收未通过 · ") ? error.message : "";
    console.error(games[index] ?? "收尾", stage, "未通过", detail);
    process.exitCode = 1;
  }
}

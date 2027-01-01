// 先构建六款大厅。只使用临时浏览器和合成身份，交还后由玩家本人完成所有操作。
import assert from "node:assert/strict";
import { deskControls, labelWindows, waitForPlayers } from "../free-v2-00/desk.mjs";
import { checkFreeV2, isolatedSite } from "../free-v2-03/rooms.mjs";
import { firstCaller } from "../free-v2-15/d1-local.mjs";
import { handOver as handOverMahjong } from "../free-v2-15/mahjong-local.mjs";

const games = {
  x1: ["中国象棋", "2", "执红先行"],
  d1: ["斗地主", "3", "首叫"],
  m1: ["大众麻将", "4", "为庄家，请先弃牌"],
  m2: ["四川麻将", "4", "已置前，请四窗分别换三张"],
  fuse: ["炸弹猫", "2345", "先手"],
  fog: ["骗子酒馆", "4", "先手"],
};

// 同一帧只读本人时钟和操作区，不滚屏、不点选。象棋以对方尚未启动的主钟为初始时限。
async function remaining(page, game, start) {
  const [clock, area, limit] = {
    x1: [".xv-bottom.xv-red.current time", ".x-grid"],
    d1: [".near .v-seat.current .v-clock", ".d-controls .moves", 8],
    m1: [".mj-dial time", ".m-hand", 15],
    m2: [".mj-dial time", ".m-hand", 20],
    fuse: [".fw-hints time", ".fw-actions", 30],
    fog: [".fh-clock time", ".fh-hand", 30],
  }[game];
  const [shown, budget] = await page.locator(".club.playing").evaluate(
    (table, { clock, area, limit, game }) => {
      function visible(el) {
        if (!el?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.left >= -1 &&
          r.top >= -1 &&
          r.right <= innerWidth + 1 &&
          r.bottom <= innerHeight + 1
        );
      }
      const time = table.querySelector(clock);
      const panel = table.querySelector(area);
      if (!visible(time) || !visible(panel) || table.querySelector("dialog[open], [role=alert]"))
        return [0, 0];
      const playable = [...panel.querySelectorAll("button:enabled")].some((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      if (!playable) return [0, 0];
      if (game === "fog" && !visible(table.querySelector(".fh-moves .fh-gold"))) return [0, 0];
      const read = (el) => {
        const value = el?.textContent.trim();
        if (game !== "x1") return Number(/^(\d+)\s*秒?$/.exec(value)?.[1]);
        const parts = /^(\d+):([0-5]\d)$/.exec(value);
        return parts ? Number(parts[1]) * 60 + Number(parts[2]) : 0;
      };
      return [read(time), limit ?? read(table.querySelector(".xv-top:not(.current) time"))];
    },
    { clock, area, limit, game },
    { timeout: 2000 },
  );
  const elapsed = Date.now() - start;
  assert(
    elapsed >= 0 && shown > 0 && shown <= budget && elapsed < budget * 1000,
    "交还时首轮已过期或操作不可见",
  );
  return Math.min(shown, Math.ceil(budget - elapsed / 1000));
}

async function focusOpening(ctx, signal, first) {
  const { game, pages } = ctx;
  // 首叫、弃牌及换三张复用首发交还检查，包含从最后一席准备起算的限时。
  if (game === "m1" || game === "m2") return handOverMahjong(ctx, signal);
  const [name] = games[game];
  await labelWindows(pages, name, signal);
  if (game === "d1") return firstCaller({ ...ctx, firstCallAt: ctx.openingAt }, signal);
  assert.deepEqual(
    await Promise.all(pages.map((page) => page.title())),
    pages.map((_, i) => `第 ${i + 1} 窗 · ${name}`),
  );
  signal.throwIfAborted();
  await pages[first].bringToFront();
  return first + 1;
}

async function handOver(ctx, signal) {
  const { game, pages } = ctx;
  signal.throwIfAborted();
  isolatedSite(ctx, pages.length);
  const opening = await checkFreeV2({ ...ctx, six: true, signal });
  assert(opening.started && opening.inviteRemoved && opening.seats === pages.length);
  const start = ctx.openingAt();
  const stable = ctx.checkpoint();
  const first = await focusOpening(ctx, signal, opening.first);
  signal.throwIfAborted();
  const active = game === "m2" ? pages : [pages[first - 1]];
  const seconds = Math.min(
    ...(await Promise.all(active.map((page) => remaining(page, game, start)))),
  );
  assert.equal(ctx.openingAt(), start);
  stable();
  for (const page of pages) assert.equal(ctx.countActs(page), 0);
  signal.throwIfAborted();
  return { first, seconds };
}

async function main() {
  const [game, raw, mode, ...extra] = process.argv.slice(2);
  if (
    process.env.NODE_ENV !== "test" ||
    process.env.PWDEBUG ||
    process.env.DEBUG ||
    !Object.hasOwn(games, game) ||
    !/^[2-5]$/.test(raw) ||
    !games[game][1].includes(raw) ||
    (mode !== undefined && mode !== "--verify") ||
    extra.length
  ) {
    console.error(
      "请在 NODE_ENV=test 下运行 node tests/party/local.mjs 玩法 人数。支持 x1 2、d1 3、m1 4、m2 4、fuse 2 至 5、fog 4。",
    );
    process.exitCode = 2;
    return;
  }
  const verify = mode === "--verify";
  const seats = Number(raw);
  const [name, , lead] = games[game];
  const { signal, close } = deskControls();
  let stage = "准备本机六款大厅";
  try {
    const { withSixPlayers } = await import("../free-v2-00/players.mjs");
    if (!verify)
      console.log(
        `${name} · 正在安排 ${seats} 席。等 READY 后按窗口标题切换，计时不中断。输入 STOP 或关闭所有窗口可结束。`,
      );
    await withSixPlayers(
      game,
      async (ctx) => {
        stage = "建房、邀请与首轮交还";
        const { first, seconds } = await handOver(ctx, signal);
        console.log(
          `${verify ? "VERIFIED" : "READY"} ${name} · 第 ${first} 窗${lead}。尚未代为行动。交还时剩余 ${seconds} 秒。`,
        );
        stage = "关闭试桌";
        if (!verify) await waitForPlayers(ctx.pages, signal);
      },
      { seats, desk: !verify, signal },
    );
    console.log("STOPPED 本机试桌已关闭。");
  } catch (error) {
    if (signal.aborted && error === signal.reason) console.log("STOPPED 已取消。");
    else {
      console.error(`本机试桌未正常完成（${stage}）。`);
      process.exitCode = 1;
    }
  } finally {
    close();
  }
}
if (import.meta.main) await main();

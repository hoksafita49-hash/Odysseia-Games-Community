// NODE_ENV=test，先按同一版本编译 Bot、服务端与 six-client。首参数 --four 改用四桌装配和 four-client。
// 替代 Discord 网关、消息传输与进程间通道。不会注册指令或操作真实账号。
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { need, withFour } from "../tests/free-v2-01/fixture-four.mjs";
import { opening, peer } from "../tests/free-v2-01/play-four.mjs";
import {
  checkArrival,
  checkEmpty,
  checkQueries,
  mixedRace,
  prepareTeam,
  solo,
} from "./friend-cases.mjs";
import { checkMahjongExit, checkNewTeams } from "./friend-exit.mjs";
import { friendService, withTeamBot } from "./friend-team.mjs";

const six = process.argv[2] !== "--four";
const args = process.argv.slice(six ? 2 : 3);
const [mode, game] = args;
const firstGames = ["x1", "d1", "m1", "m2"];
const party = six && mode === "--browser" && ["fuse", "fog"].includes(game);
need(
  process.env.NODE_ENV === "test" &&
    (party ||
      args.length === 0 ||
      (args.length === 1 && mode === "--matching") ||
      (args.length === 2 &&
        (((mode === "--browser" || mode === "--visibility") && firstGames.includes(game)) ||
          (mode === "--mixed" && ["d1", "m1", "m2"].includes(game)) ||
          (mode === "--change" && game === "m2") ||
          (mode === "--repeat" && game === "x1")))),
  "仅限本机隔离验证",
);

const sync = { type: "sync" };
const scope = six ? "六款共服" : "四款共服";
let stage = scope;

async function play(lab, service) {
  const sockets = [];
  const tables = [];
  const { dispatch } = service;
  try {
    // 保留完整装配供 Bot 菜单和同步回执核对，仅在首发四款上创建本次停启用的 13 个席位。
    const plans = lab.plans.filter((p) => firstGames.includes(p.game));
    need(
      lab.plans.length === (six ? 6 : 4) &&
        new Set(plans.map((p) => p.game)).size === firstGames.length,
      "首发玩法与本次装配不一致",
    );
    for (const plan of plans) {
      const { game, identities, count } = plan;
      stage = `${game} · Discord 先建队并接受`;
      const { roomId, rows, locators } = await withTeamBot(lab, service, (bot) =>
        prepareTeam(lab, bot, plan),
      );
      const clients = [];
      for (let i = 0; i < count; i++) {
        stage = `${game} · 第 ${i + 1} 席登录及转发拒绝`;
        const p = await peer({ ...lab, plan }, i, sockets);
        clients.push(p);
        checkQueries(lab, sockets.length, stage);
        // 每张卡片在实际到场前先由另一位成员打开。拒绝不能使本人的入口失效。
        await p.join(locators[(i + 1) % count], true);
        need((await p.send(sync)) === null, "其他成员的入口不能代入席");
        checkArrival(lab, plan, rows, 0);
      }
      for (const [i, p] of clients.entries()) {
        stage = `${game} · 第 ${i + 1} 席本人到场`;
        await p.join(locators[i]);
        await p.join(locators[i], true);
        const room = await p.send(sync);
        need(
          room.game === game &&
            room.roomId === roomId &&
            room.self === i &&
            room.host === 0 &&
            room.phase === "waiting" &&
            room.gameId === null &&
            room.locator === null &&
            room.members.length === count &&
            room.members.every(
              (member, seat) =>
                member.seat === seat &&
                !member.ready &&
                (seat <= i
                  ? member.online && member.reserved === undefined
                  : !member.online && member.reserved === true),
            ),
          "本人落原席，已加入但尚未到场者保留名额，网页不得分享入口",
        );
        checkArrival(lab, plan, rows, i + 1);
        checkQueries(lab, sockets.length, "个人入口及重复兑换");
      }
      const full = await dispatch(identities[0].id, "invite");
      need(full.status === "full" && full.members === count, "满席停止邀请");
      const { readyEpoch } = await clients[0].send(sync);
      stage = `${game} · 全员逐席准备`;
      for (const [i, client] of clients.entries()) {
        const cmd = {
          type: "ready",
          gameId: null,
          roomId,
          readyEpoch,
          ready: true,
          actionId: randomUUID(),
        };
        const r = await client.send(cmd);
        need(r.phase === (i === count - 1 ? "playing" : "waiting"), "全员就绪才开局");
        if (i !== count - 1) {
          const mine = await dispatch(identities[0].id, "mine");
          need(
            r.gameId === null &&
              mine.team.seats.every((s, j) => s.status === (j <= i ? "ready" : "online")),
            "已到场与已准备须逐一对应",
          );
        }
        checkQueries(lab, sockets.length, stage);
      }
      const views = await Promise.all(clients.map((p) => p.send(sync)));
      const { gameId } = views[0];
      need(gameId && views.every((v) => v.gameId === gameId), "开局确认");
      const [actor, action] = opening(
        game,
        views.map((v) => v.frame.view),
        lab.installed[game],
      );
      stage = `${game} · 首步与同号查重`;
      const cmd = {
        type: "act",
        roomId,
        gameId,
        actionId: randomUUID(),
        expectedVersion: views[actor].stateVersion,
        action,
      };
      const n = rows.length;
      await clients[actor].send(cmd);
      await clients[actor].send(cmd);
      let before = await Promise.all(clients.map((p) => p.send(sync)));
      need(
        rows.length === n + 1 &&
          rows[n].event.kind === "act" &&
          rows[n].receipts.length === 1 &&
          rows[n].receipts[0].actionId === cmd.actionId &&
          rows.filter((row) => row.event.kind === "ready").length === count,
        "准备或首步重复生效",
      );
      checkQueries(lab, sockets.length, stage);
      // 大众麻将首弃无人可响应时，恢复基准应取动画节拍之后的权威局面。
      // 先逐席核对确实没有选项，再检查仅一次服务端裁决。原席与版本断言保持严格。
      if (game === "m1" && before.every((r) => r.frame.view.mine.actions.length === 0)) {
        const due = rows[n].event.at + 600;
        await delay(Math.max(0, due - Date.now()) + 40);
        const after = await Promise.all(clients.map((p) => p.send(sync)));
        need(
          rows.length === n + 2 &&
            rows[n + 1].event.kind === "boundary" &&
            rows[n + 1].event.at === due &&
            rows[n + 1].receipts.length === 0 &&
            after.every(
              (r, i) =>
                r.gameId === gameId &&
                r.self === i &&
                r.stateVersion === before[i].stateVersion + 1,
            ) &&
            after.filter((r) => r.frame.view.mine.actions.some((a) => a.kind === "discard"))
              .length === 1,
          "无人响应时应按首个完整节拍仅裁决一次并交给下一席出牌",
        );
        before = after;
      }
      tables.push({ plan, before });
      console.log(game, count, "席完成 Discord 建队、本人入座、逐席准备和首步");
    }
    need(lab.logs.size === 4 && sockets.length === 13 && lab.accounts.size === 13, "跨桌账号数");
    stage = "同实例停启及原席恢复";
    const next = await lab.restart();
    need(
      sockets.every((s) => !s.connected),
      "原连接释放",
    );
    for (const { plan, before } of tables) {
      for (const [i, previous] of before.entries()) {
        const p = await peer({ ...next, plan }, i, sockets, previous);
        const original = await p.send(sync);
        const mine = await dispatch(plan.identities[i].id, "mine");
        need(
          original.gameId === previous.gameId &&
            original.self === i &&
            mine.game === plan.game &&
            mine.members === plan.count &&
            mine.teamId === previous.roomId &&
            mine.link === "https://game.invalid/",
          "恢复原桌并从 Bot 找回本人",
        );
      }
    }
    const summary = await dispatch(tables[0].plan.identities[0].id, "panel");
    need(summary.playing === 4 && summary.waiting === 0 && summary.online === 13, "恢复后面板汇总");
    console.log(
      "初次和停启后重新授权分别计数",
      checkQueries(lab, 13, "初次"),
      checkQueries(next, 13, "恢复"),
    );
  } finally {
    for (const socket of sockets) socket.disconnect();
  }
}

// 接续整局原有的自然结束、同房再开断言，再从新局逐席退出。浏览器关闭不能代替离席。
async function leaveRound(ctx, rows, lab, bot, plan) {
  const { inputFor, isolatedSite } = await import("../tests/free-v2-03/rooms.mjs");
  isolatedSite(ctx, plan.count);
  const touch = inputFor(ctx);
  const start = rows.length;
  const match = rows.at(-1).event.gameId;
  need(
    rows.filter((r) => r.event.kind === "ready").length === plan.count &&
      rows.filter((r) => r.event.kind === "again").length === plan.count &&
      rows.at(-1).event.kind === "again" &&
      rows.at(-1).event.seq === 1 &&
      new Set(rows.map((r) => r.event.gameId).filter(Boolean)).size === 2,
    "原桌应只有初局和全员再开的一局",
  );
  for (const [i, page] of ctx.pages.entries()) {
    stage = `第 ${i + 1} 席主动离开再开局`;
    const click = async (target) => (touch(page) ? target.tap() : target.press("Enter"));
    const button = (parent, name) => parent.getByRole("button", { name, exact: true });
    await click(button(page.locator(".club-bar"), "离开"));
    const dialog = page.getByRole("dialog", { name: "离开房间", exact: true });
    await click(button(dialog, "确认离开"));
    await page.locator("main.catalog").waitFor();
    const who = page.locator(".person bdi");
    await who.waitFor({ state: "attached" });
    need(
      (await who.textContent()) === plan.identities[i].username &&
        (await page.locator("main.waiting, .club.playing, .club [role=alert]").count()) === 0,
      "离开后页面仍占席",
    );
    const left = rows.slice(start).filter((r) => r.event.kind === "leave");
    need(
      left.length === i + 1 &&
        left[i].event.gameId === match &&
        left[i].receipts.length === 1 &&
        left[i].receipts[0].owner === lab.accounts.get(plan.identities[i].id)?.accountId,
      "离开只能由本人提交一次，不能产生新局",
    );
    checkQueries(lab, plan.count, stage);
  }
  if (plan.game === "m2" || plan.game === "m1") {
    stage = "再开麻将全退，核对原窗和终局占席";
    await checkMahjongExit(lab, bot, plan, rows, start);
  }
  await checkEmpty(bot, plan, rows);
}

async function browserRound(key, service) {
  const { loopback } = await import("../tests/phase1/loopback.mjs");
  const { roomUpgrade } = await import("../tests/y03/socket-proxy.mjs");
  const { playFriends } = await import("../tests/free-v2-00/players.mjs");
  const { checkRound } =
    mode === "--visibility"
      ? await import("./friend-visibility.mjs")
      : await import("../tests/free-v2-00/check-round.mjs");
  stage = `载入同版${scope}网页`;
  await withFour(
    async (lab) =>
      withTeamBot(lab, service, async (bot) => {
        const plan = lab.plans.find((p) => p.game === key);
        stage = "Discord 建房、邀请、接受及留位";
        const team = await prepareTeam(lab, bot, plan, mode === "--mixed");
        const { locators, rows } = team;
        const before = bot.stats.reads;
        const verifyRelease = mode !== "--visibility" && (key === "m2" || key === "m1");
        stage = "各席从本人卡片打开网页并登录";
        const seats = await playFriends(
          lab,
          key,
          (i) => {
            checkArrival(lab, plan, rows, i);
            checkQueries(lab, i, "到场前");
            return locators[i];
          },
          async (view) => {
            need(view.fromDiscord === true, "本次必须使用个人入口入座");
            const ctx = { ...view, six };
            checkArrival(lab, plan, rows, plan.count);
            checkQueries(lab, plan.count, "满席未准备");
            const step = (next) => {
              stage = next;
              checkQueries(lab, plan.count, next);
            };
            let count;
            if (mode === "--change") {
              const { checkChange } = await import("./friend-change.mjs");
              count = await checkChange(ctx, lab, bot, plan, team, step);
            } else {
              count = await checkRound(ctx, step);
              if (mode !== "--visibility" || key === "x1")
                await leaveRound(ctx, rows, lab, bot, plan);
            }
            need(before === bot.stats.reads, "普通操作不应触发 Bot 额外查询");
            if (verifyRelease) {
              step("终局释放后四人各自首次建队并解散");
              await checkNewTeams(lab, bot, plan, rows);
            }
            if (mode === "--repeat") {
              const { repeatX1 } = await import("./friend-repeat.mjs");
              await repeatX1(ctx, lab, bot, plan, team, leaveRound, step);
            }
            return count;
          },
          { retryMobileLogin: six && mode === "--visibility" && key === "x1" },
        );
        need(
          lab.logs.size === (mode === "--repeat" ? 2 : 1) + (verifyRelease ? plan.count : 0) &&
            seats === plan.count,
          "每轮首局和再开必须在原桌",
        );
        console.log(
          key,
          "合成 Bot 交互与网页上游计数",
          bot.stats,
          checkQueries(lab, plan.count, "结束"),
        );
      }),
    {
      six,
      friend: service.friend,
      loopback: (app, observe, upgrade) =>
        loopback(
          app,
          observe,
          upgrade,
          six ? "apps/web/.cache/six-client" : "apps/web/.cache/four-client",
        ),
      roomUpgrade,
    },
  );
}

try {
  if (party) {
    // 旧 --browser fuse [人数] / fog 入口与派对专项共用同一个验收流程。
    await import("./friend-party.mjs");
  } else if (mode === "--matching") {
    for (const test of [mixedRace, solo]) {
      const service = friendService();
      stage = test === mixedRace ? "混合麻将末席争抢" : "单人找桌和满员改投";
      await withFour((lab) => withTeamBot(lab, service, (bot) => test(lab, bot)), {
        six,
        friend: service.friend,
      });
      service.checkClosed();
    }
  } else if (mode) {
    const service = friendService();
    await browserRound(game, service);
    service.checkClosed();
    console.log(
      game,
      mode === "--change"
        ? "合成四席切换至大众麻将并保留原桌通过"
        : mode === "--visibility" && game !== "x1"
          ? "合成身份从个人入口入座、切屏、旋转、首轮和回收通过"
          : "合成身份组队、本人登录、旋转、自然终局、原房再开与逐席离开通过",
    );
  } else {
    const service = friendService();
    await withFour((lab) => play(lab, service), { six, friend: service.friend, restartable: true });
    service.checkClosed();
    console.log("合成四桌完成同实例停机、恢复、原席核对和面板汇总，回环已关闭");
  }
} catch (error) {
  // 底层异常可能含页面、身份、手牌或个人链接，只输出固定的验收步骤与代码位置。
  const detail =
    /^第 \d+ 席合成登录或会话核验失败(?:，行 (?:\d+|未知))?$|^免费私房验收未通过 · |^[xdm][12] · /.test(
      error?.message,
    )
      ? error.message
      : "";
  const trace = String(error?.stack);
  const line =
    /(?:friend-(?:four|team|cases|repeat|change|exit|visibility|party)|players|play-four)\.mjs:\d+:\d+/.exec(
      trace,
    )?.[0] ?? /fixture-four\.mjs:\d+:\d+/.exec(trace)?.[0];
  console.error(game ?? scope, stage, "未通过", detail, line ?? "");
  process.exitCode = 1;
}

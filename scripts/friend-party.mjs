// 运行前按同版编译 Bot、服务端与 six-client。使用一次性内存账号和回环代理，不接外服或专库。
// NODE_ENV=test 下，参数为 fuse [2|3|4|5] 或 fog [4]，每次只启动一桌。
import { need } from "../tests/free-v2-01/fixture-four.mjs";
import { checkBrowser } from "../tests/party/browser.mjs";
import { checkArrival, checkEmpty, prepareTeam } from "./friend-cases.mjs";
import { friendService, withTeamBot } from "./friend-team.mjs";

const [game, raw, ...extra] = process.argv.slice(process.argv[2] === "--browser" ? 3 : 2);
need(
  process.env.NODE_ENV === "test" &&
    !extra.length &&
    (game === "fuse"
      ? raw === undefined || /^[2-5]$/.test(raw)
      : game === "fog" && (raw === undefined || raw === "4")),
  "仅接受隔离合成炸弹猫 2–5 席或骗子酒馆 4 席",
);
const count = raw ? Number(raw) : game === "fuse" ? 5 : 4;
const service = friendService();
let stage = "装配六款";
let observe;

async function leave(ctx, plan, rows, owners) {
  const { pages, isTouchPage } = ctx;
  const again = rows.at(-1).event.gameId;
  for (let i = pages.length - 1; i >= 0; i--) {
    stage = "再开后逐席离开";
    const start = rows.length;
    const p = pages[i];
    const press = async (root, name) => {
      const button = root.getByRole("button", { name, exact: true });
      if (isTouchPage(p)) await button.tap();
      else await button.click();
    };
    await press(p.locator(".club-bar"), "离开");
    await press(p.getByRole("dialog", { name: "离开房间", exact: true }), "确认离开");
    await p.locator("main.catalog").waitFor();
    const who = p.locator(".person bdi");
    await who.waitFor({ state: "attached" });
    const exits = rows.slice(start).filter((r) => r.event.kind === "leave");
    need(
      (await who.textContent()) === plan.identities[i].username &&
        exits.length === 1 &&
        exits[0].event.gameId === again &&
        exits[0].receipts.length === 1 &&
        exits[0].receipts[0].owner === owners[i] &&
        exits[0].members.length === i &&
        exits[0].members.every((m) => m.seat < i && owners[m.seat] === m.id),
      "本人离席仅提交一次，剩余席位不得被替换",
    );
  }
}

async function withTeam(lab, plan, enter) {
  stage = "六款 Discord 面板建队、邀请及全员接受";
  need(
    plan.game === game && plan.count === count && lab.plans.length === 6 && lab.requests() === 0,
    "首次登录前建队",
  );
  return withTeamBot(lab, service, async (bot) => {
    const { locators, roomId, rows } = await prepareTeam(lab, bot, plan);
    checkArrival(lab, plan, rows, 0);
    const owners = plan.identities.map((u) => lab.accounts.get(u.id)?.accountId);
    need(new Set(owners).size === count && owners.every(Boolean), "组队后每人占一席");
    const stats = { ...bot.stats };
    const total = (kind) => rows.filter((r) => r.event.kind === kind);
    const linked = async (phase) => {
      const state = await bot.dispatch(plan.identities[0].id, "mine");
      need(
        state.status === "ok" &&
          state.game === game &&
          state.teamId === roomId &&
          state.members === count &&
          state.capacity === plan.capacity &&
          state.link === "https://game.invalid/" &&
          Boolean(state.team.playing) === (phase !== "waiting") &&
          Boolean(state.team.finished) === (phase === "finished") &&
          state.team.seats.length === count &&
          state.team.seats.every((m, i) => m.id === plan.identities[i].id && m.status === "online"),
        "组队名单、个人入口、房间和局内状态不一致",
      );
    };
    let start;
    const phases = [];
    observe = async (ctx, phase) => {
      stage = phase;
      phases.push(phase);
      need(
        lab.requests() === 3 * count && ctx.fromDiscord && ctx.pages.length === count,
        "合成授权次数或席位不符",
      );
      if (phase === "waiting") {
        checkArrival(lab, plan, rows, count);
        start = rows.length;
      } else if (phase === "playing") {
        const ready = rows.slice(start);
        need(
          ready.length === count &&
            ready.every(
              ({ event, receipts }, i) =>
                event.kind === "ready" &&
                receipts.length === 1 &&
                receipts[0].owner === owners[i] &&
                (i === count - 1
                  ? event.gameId && event.seq === 1
                  : event.gameId === null && event.seq === null),
            ),
          "须逐席自行准备且仅末席确认时发牌",
        );
      } else if (phase === "finished") {
        const history = rows.slice(start + count);
        const offline = history.findIndex(
          (r) =>
            r.event.kind === "presence" &&
            r.record.snapshot.members.some((m) => m.seat === 1 && m.offline === true),
        );
        need(
          offline >= 0 &&
            history
              .slice(offline + 1)
              .some(
                (r) =>
                  r.event.kind === "presence" &&
                  r.record.snapshot.members.some(
                    (m) => m.seat === 1 && !m.offline && m.until === null,
                  ),
              ),
          "模拟手机必须在原局真实掉线并自动接回",
        );
      }
      await linked(phase);
      if (phase === "rematch") {
        need(
          total("again").length === count &&
            new Set(rows.map((r) => r.event.gameId).filter(Boolean)).size === 2,
          "原桌再开只能产生一局",
        );
        await leave(ctx, plan, rows, owners);
        await checkEmpty(bot, plan, rows);
      }
    };
    stage = "逐席个人卡片及 OAuth 返回";
    const result = await enter((i) => {
      need(lab.requests() === i * 3, "每人仅一次登录");
      checkArrival(lab, plan, rows, i);
      return locators[i];
    });
    need(
      phases.join(",") === "waiting,playing,finished,rematch" &&
        lab.logs.size === 1 &&
        lab.logs.get(roomId) === rows &&
        total("claim").length === count &&
        total("ready").length === count &&
        total("leave").length === count &&
        lab.requests() === 3 * count &&
        Object.entries(stats).every(([key, v]) => bot.stats[key] === v),
      "入席、准备、退出或普通操作上游计数异常",
    );
    return result;
  });
}

try {
  const summary = await checkBrowser(game, (ctx, phase) => observe(ctx, phase), count, {
    friend: service.friend,
    withTeam,
  });
  service.checkClosed();
  need(summary.seats === count && summary.rematch, "未完成同房再开");
  console.log(
    JSON.stringify({
      ...summary,
      viaDiscord: true,
      logins: count,
      extraIdentityRequests: 0,
      exits: count,
    }),
  );
} catch (error) {
  // 不输出卡片、个人入口、牌面或浏览器调用日志。只保留浏览器脚本已过滤的步骤。
  const detail = error?.message?.startsWith(`${game} · `) ? error.message : "";
  console.error(game, count, stage, "未通过", detail);
  process.exitCode = 1;
}

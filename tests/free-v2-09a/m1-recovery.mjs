// 仅使用单浏览器四个隔离上下文。首弃三家可胡，下家在首弃窗锁过后短断。
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { checkFreeV2, inputFor, isolatedSite } from "../free-v2-03/rooms.mjs";
import { play } from "./continue.mjs";
import { lockDeal } from "./response-time.mjs";

const table = '.club.playing .m-table[aria-label="大众麻将"]';
const turn = `${table}[data-stage="turn"]`;
const response = `${table}[data-stage="response"]`;
const pass = '.m-bar button[data-move="pass"]:enabled';
const locked = (root) =>
  root.locator(".m-bar [role=status]").filter({ hasText: /^已锁定，等待统一揭晓$/ });
const visible = (node) => node.waitFor({ state: "visible", timeout: 8500 });

function check(ok) {
  if (!ok) throw Error("短断状态不符");
}

const fields = (value, names) => same(Object.keys(value).sort(), names.split(" ").sort());

// 在入厅前挂监听，开局后才核业务事件。跳过握手，不缓存帧、手牌、身份或请求内容。
// 发送数与宿主持久化受理数分开核对，避免服务端去重掩盖页面重发。
function observe(page, seat) {
  const cleanup = [];
  const sent = [],
    pushes = [];
  let dealer,
    first,
    failed = false,
    synced = 0;
  function room(r, push, sync) {
    const { view, clock } = r.frame;
    const { mine } = view;
    const next = (dealer + 1) % 4;
    const version = r.stateVersion;
    check(
      r.game === "m1" &&
        r.self === seat &&
        r.gameId === view.gameId &&
        r.epoch === r.frame.epoch &&
        view.viewerSeat === seat &&
        view.dealer === dealer &&
        version === view.version &&
        version === clock.version &&
        Number.isSafeInteger(clock.now) &&
        Number.isSafeInteger(clock.deadline) &&
        clock.now < clock.deadline &&
        view.seconds === Math.ceil((clock.deadline - clock.now) / 1000),
    );
    if (version === 2) {
      check(
        view.stage === "response" &&
          view.offer.kind === "discard" &&
          view.offer.source === dealer &&
          view.river.length === 1 &&
          view.remaining === 83,
      );
      first ??= { deadline: clock.deadline, revision: r.version };
      const delta = r.version - first.revision;
      check(
        clock.deadline === first.deadline &&
          clock.deadline - clock.now <= 6000 &&
          [0, 1, 2].includes(delta) &&
          fields(r.frame, "game epoch view clock") &&
          fields(
            view,
            "gameId variant version stage actor dealer seconds busy remaining counts viewerSeat river melds offer result mine seats",
          ) &&
          r.members.length === 4 &&
          r.members.every((m) => fields(m, "seat displayName ready online reconnectUntil")) &&
          view.seats.length === 4 &&
          view.seats.every(
            (s, i) => s.offline === (delta === 1 && i === next) && fields(s, "name offline"),
          ) &&
          fields(mine, "actions drawn hand locked"),
      );
      const own = seat === next && (sent.length > 0 || delta === 2);
      check(same(mine.locked, own ? { kind: "pass" } : null));
      if (own || seat === dealer) check(mine.actions.length === 0);
      else {
        check(mine.actions.some((a) => a.kind === "respond" && a.choice.kind === "pass"));
        check(mine.actions.some((a) => a.kind === "respond" && a.choice.kind === "win"));
      }
      if (sync) {
        check(delta === 2 && own);
        synced++;
      }
      if (push) pushes.push(delta === 2 ? "复座" : delta === 1 ? "离线" : own ? "私锁" : "首弃");
    } else if (version === 3) {
      check(
        view.stage === "turn" &&
          view.actor === next &&
          view.remaining === 82 &&
          mine.locked === null &&
          clock.now >= first.deadline &&
          clock.deadline === first.deadline + 15000 &&
          r.version === first.revision + 3,
      );
      if (push) pushes.push("摸牌");
    } else {
      check(
        version === 4 &&
          view.stage === "response" &&
          view.offer.source === next &&
          view.river.length === 2 &&
          mine.locked === null &&
          r.version === first.revision + 4,
      );
      if (push) pushes.push("次弃");
    }
  }
  function packet(payload, outgoing) {
    if (dealer === undefined || typeof payload !== "string") return;
    const match = /^4([23])\d*(\[.*\])$/s.exec(payload);
    if (!match) return;
    try {
      const [event, data] = JSON.parse(match[2]);
      if (outgoing) {
        if (event === roomEvents.command && data.type === "act") sent.push(data.expectedVersion);
      } else if (match[1] === "3") {
        check(event.ok && event.room?.phase === "playing");
        room(event.room, false, event.scope === "full");
      } else {
        check(event === roomEvents.state && data?.phase === "playing");
        room(data, true, false);
      }
    } catch {
      failed = true;
    }
  }
  function listen(target, event, fn) {
    target.on(event, fn);
    cleanup.push(() => target.off(event, fn));
  }
  listen(page, "websocket", (ws) => {
    listen(ws, "framesent", ({ payload }) => packet(payload, true));
    listen(ws, "framereceived", ({ payload }) => packet(payload, false));
  });
  return {
    start(source) {
      dealer = source;
      listen(page, "framenavigated", () => {
        failed = true;
      });
    },
    verify(steps, acts, restored) {
      check(!failed && same(pushes, steps) && same(sent, acts) && synced === Number(restored));
      return first;
    },
    close() {
      for (const stop of cleanup) stop();
    },
  };
}

export async function checkM1Recovery(ctx, observers) {
  let stage = "隔离四席";
  try {
    check(process.env.NODE_ENV === "test" && ctx.game === "m1");
    isolatedSite(ctx, 4);
    const { pages } = ctx;
    const touch = inputFor(ctx);
    check(observers.length === 4);
    stage = "共用大厅与首弃三家可胡";
    await checkFreeV2({ ...ctx, shared: true });
    const flags = await Promise.all(
      pages.map((p) => p.locator(`${turn} .m-seat.current.mj-pos-0`).isVisible()),
    );
    const dealer = flags.indexOf(true);
    check(flags.filter(Boolean).length === 1);
    const next = (dealer + 1) % 4;
    const player = pages[next];
    const peers = pages.filter((p) => p !== player);
    const root = player.locator(response);
    const away = (p) =>
      p.locator(`${response} .side-${next} .v-offline .v-away`).filter({ hasText: /^离线$/ });
    const ready = (p) =>
      visible(p.locator(".club.playing .club-bar button:enabled").filter({ hasText: /^离开$/ }));
    await Promise.all(pages.map(ready));
    for (const observer of observers) observer.start(dealer);
    function verify(phase) {
      const continued = phase === "续打";
      const restored = phase === "复座" || continued;
      const windows = observers.map((o, i) => {
        const own = i === next;
        const steps = own ? ["首弃", "私锁"] : ["首弃"];
        if (!own && phase !== "私锁") steps.push("离线");
        if (restored) steps.push("复座");
        if (continued) steps.push("摸牌", "次弃");
        const acts = i === dealer ? [1] : own ? (continued ? [2, 3] : [2]) : [];
        check(ctx.countActs(pages[i]) === acts.length);
        return o.verify(steps, acts, own && restored);
      });
      check(windows.every((w) => same(w, windows[0])));
    }
    async function discard(page, n) {
      const board = page.locator(turn);
      await play(
        ctx,
        touch,
        page,
        board,
        board.locator(".m-hand > button:enabled").last(),
        /^确认打/,
        page.locator(`${response} .mj-pos-0 .mj-latest`),
      );
      await Promise.all(
        pages.map(async (p) => {
          await visible(p.locator(`${response} .mj-latest`));
          check((await p.locator(`${response} .mj-river-grid > span`).count()) === n);
        }),
      );
    }
    async function checkPeers(offline) {
      await Promise.all(
        peers.map(async (p) => {
          await away(p).waitFor({ state: offline ? "visible" : "hidden", timeout: 5000 });
          const board = p.locator(response);
          await visible(board.locator(`.side-${dealer} .mj-latest`));
          check((await locked(board).count()) === 0);
          if (p === pages[dealer]) check((await board.locator(".m-bar .moves").count()) === 0);
          else await visible(board.locator(pass));
        }),
      );
    }
    // 已锁席静默显示，从仍可选择的同窗席核对倒计时。
    const active = pages[(next + 1) % 4].locator(response);
    async function ownLock() {
      await visible(locked(root));
      await ready(player);
      check((await root.locator(".m-bar .moves, .m-hand button:enabled").count()) === 0);
      check((await root.locator(".mj-dial time").count()) === 0);
      await visible(active.locator(pass));
      const seconds = Number.parseInt(await active.locator(".mj-dial time").innerText(), 10);
      check(seconds > 0 && seconds <= 6);
      return seconds;
    }
    stage = "庄首弃与下家单席锁过";
    await discard(pages[dealer], 1);
    await play(ctx, touch, player, root, root.locator(pass), "确认过", locked(root));
    const before = await ownLock();
    await checkPeers(false);
    verify("私锁");
    const unchanged = ctx.checkpoint();
    stage = "短断保座与他席响应隔离";
    try {
      await player.context().setOffline(true);
      await checkPeers(true);
      await visible(player.locator(".link-recovery"));
      await visible(player.locator(`.club-stage[inert] ${response}`));
      unchanged();
      verify("离线");
      await active
        .locator(".mj-dial time")
        .filter({ hasNotText: new RegExp(`^${before}\\b`) })
        .waitFor({ state: "visible", timeout: 2000 });
    } finally {
      await player.context().setOffline(false);
    }
    stage = "原席自动同步、私锁与同窗截止";
    await checkPeers(false);
    await player.locator(".link-recovery").waitFor({ state: "hidden", timeout: 3000 });
    check((await ownLock()) < before);
    unchanged();
    verify("复座");
    stage = "自然收窗与下家续打";
    await Promise.all(
      pages.map(async (p) => {
        const board = p.locator(turn);
        await visible(board.locator(`.side-${next}.current`));
        await visible(board.getByText("余 82 张", { exact: true }));
        check((await board.locator(".mj-river-grid > span").count()) === 1);
      }),
    );
    await discard(player, 2);
    await ready(player);
    verify("续打");
    ctx.checkpoint()();
    return { game: "m1", recovered: true, acts: 3, discards: 2 };
  } catch {
    throw Error(`m1 · 短断恢复 · ${stage}`);
  } finally {
    for (const observer of observers) observer.close();
  }
}

if (import.meta.main) {
  try {
    check(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFourPlayers } = await import("../free-v2-00/players.mjs");
    const observers = [];
    const [result] = await withFourPlayers(
      ["m1"],
      (ctx) => checkM1Recovery(ctx, observers),
      undefined,
      {
        mahjongDeal: lockDeal(),
        observe: (page, i) => {
          observers[i] = observe(page, i);
        },
      },
    );
    check(result.recovered && result.acts === 3 && result.discards === 2);
    console.log("大众麻将首弃短断、私锁隔离、原截止收窗及原席续打通过");
  } catch (error) {
    console.error(
      error?.message?.startsWith("m1 · 短断恢复 · ") ? error.message : "大众麻将隔离装配或回收失败",
    );
    process.exitCode = 1;
  }
}

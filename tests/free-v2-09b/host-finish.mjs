// 单页真实控件和三席独立连接。只在本机合成大厅运行，旁听页面消息，不代发房主请求。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { closeAt } from "../free-v2-09a/response-time.mjs";
import { monitor, stable } from "./check-swap-recovery.mjs";
import { hit } from "./continue.mjs";
import { playM2 } from "./socket-finish.mjs";

const seats = [0, 1, 2, 3];
const visible = (node) => node.waitFor({ state: "visible", timeout: 4000 });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const normal = (room) => (room.phase === "playing" ? stable(room) : room);

// 选牌只依赖当前页面启用的控件。同门不足三张就撤销第一张再选。
async function pickThree(hand) {
  const tiles = hand.locator("button");
  const rest = hand.locator('button:enabled[aria-pressed="false"]');
  const n = await tiles.count();
  for (let i = 0; i < n; i++) {
    const first = tiles.nth(i);
    await hit(first, false);
    if ((await rest.count()) >= 2) {
      await hit(rest.first(), false);
      await hit(rest.first(), false);
      need((await hand.locator('button[aria-pressed="true"]').count()) === 3);
      return;
    }
    await hit(first, false);
  }
  throw Error("换牌没有合法选择");
}

function browserControls(page) {
  const board = (stage) => page.locator(`.club.playing .m-sichuan[data-stage="${stage}"]`);
  const end = page.locator("main.waiting.outcome");
  async function inspect(v, canRespond) {
    const root = board(v.stage);
    await visible(root);
    // 换牌、定缺时中心留给选择控件。仍核对牌墙张数，进入摸打后必须可见。
    const remaining = root
      .locator(".mj-remain")
      .and(root.getByText(`余 ${v.remaining} 张`, { exact: true }));
    if (v.stage === "exchange" || v.stage === "declare") {
      await remaining.waitFor({ state: "attached", timeout: 4000 });
      need(await remaining.isHidden());
    } else {
      await visible(remaining);
    }
    if (v.stage === "response" && !canRespond) {
      need(!(await root.locator(".mj-dial time,.m-bar .moves,.mj-guide").count()));
      need(
        !(await root
          .locator(".m-bar [role=status]")
          .filter({ hasText: /请选择|确认/ })
          .count()),
      );
    } else {
      await visible(root.locator(".mj-dial time"));
    }
    await visible(root.locator('.mj-pos-0 .v-seat-button[aria-label^="查看座位资料，1 号位，"]'));
    need(
      (await page.locator(".club [role=alert], .club dialog[open], .mj-rejected").count()) === 0,
    );
    if (v.stage === "turn") await visible(root.locator(`.side-${v.actor}.current .v-seat-button`));
    if (v.stage === "response") await visible(root.locator(`.side-${v.offer.source} .mj-latest`));
    need(
      (await root.locator(".mj-river-grid > span").count()) ===
        v.river.filter((r) => !r.taken).length,
    );
    const won = v.batches.flatMap((b) => b.wins.map((w) => w.seat));
    need((await root.locator(".mj-profile > small.mj-finished").count()) === won.length);
    if (won.includes(0)) {
      await visible(root.locator(".mj-pos-0 .mj-profile > small.mj-finished"));
      need((await root.locator(".m-hand,.m-exchange,.moves,.v-shortcut,.v-counter").count()) === 0);
      return;
    }
    need((await root.locator(".m-hand > button").count()) === v.counts[0]);
    if (v.stage === "exchange") {
      await visible(root.getByText("换三张 · 同门 0 / 3", { exact: true }));
      need((await root.locator(".m-exchange,.sc-note,[data-route],[data-missing]").count()) === 0);
      need((await root.locator('.m-hand [aria-pressed="true"]').count()) === 0);
    } else if (v.stage === "declare") {
      await visible(root.locator(".m-exchange summary"));
      await visible(
        root
          .locator(".sc-note")
          .filter({ hasText: ["", "换给下家", "对家互换", "换给上家"][v.direction] }),
      );
      need((await root.locator("[data-missing]").count()) === 0);
    } else {
      for (const i of seats)
        need(
          (await root
            .locator(`.side-${i} .mj-profile > small[data-missing="${v.missing[i]}"]`)
            .count()) === 1,
        );
      if (v.stage === "turn" ? v.actor !== 0 : v.offer.source === 0)
        need((await root.locator(".m-bar .moves,.m-hand button:enabled").count()) === 0);
    }
  }
  async function play(stage, unchanged) {
    const root = board(stage),
      panel = root.locator(".m-bar .moves");
    const option = (kind) => panel.locator(`button[data-move="${kind}"]:enabled`).first();
    let caption, pick, kind;
    if (stage === "exchange") {
      await pickThree(root.locator(".m-hand"));
      kind = "swap";
      caption = "确认换牌";
    } else if (stage === "declare") {
      pick = panel.locator('button[data-move="missing"][data-suit="0"]');
      kind = "missing";
      caption = "确认缺万";
    } else if (stage === "turn") {
      const discard = root.locator(".m-hand > button:enabled").last();
      await visible(discard);
      const self = await option("self").isVisible();
      kind = self ? "self" : "discard";
      pick = self ? option(kind) : discard;
      caption = self ? "确认自摸" : /^确认打/;
    } else {
      need(stage === "response");
      await visible(option("pass"));
      kind = (await option("win").isVisible())
        ? "win"
        : (await option("pong").isVisible())
          ? "pong"
          : "pass";
      pick = option(kind);
      caption = { win: "确认胡", pong: "确认碰", pass: "确认过" }[kind];
    }
    if (pick) {
      await hit(pick, false);
      need((await pick.getAttribute("aria-pressed", { timeout: 2000 })) === "true");
    }
    unchanged();
    await hit(button(panel, caption), false);
    if (stage !== "turn") {
      await visible(
        root.locator(".m-bar [role=status]").filter({ hasText: /^已锁定，等待统一揭晓/ }),
      );
      need((await root.locator(".moves,.m-hand button:enabled").count()) === 0);
    }
    return kind;
  }
  async function again(summary) {
    await visible(end.getByRole("heading", { name: "对局结束", exact: true }));
    await visible(end.getByText(summary, { exact: true }));
    need((await page.locator(".m-sichuan,.m-hand,.v-counter").count()) === 0);
    await hit(button(end, "再来一局"), false);
    const waiting = button(end, "等待其他玩家");
    await visible(waiting);
    need(await waiting.isDisabled());
  }
  return { inspect, play, again };
}

async function waitForItem(queue, ms = 4500, index = 0) {
  const end = performance.now() + ms;
  while (queue.length <= index && performance.now() < end) await delay(20);
  need(queue.length > index);
  return queue[index];
}

// 适配现有 playM2。窗口结束前保留逐席游标，核多收、漏收和私锁广播，随后释放已消费的投影。
export async function finishMixed({ guests, views, table, clean }, wire, events, api, ui, step) {
  const clients = [wire, ...guests],
    cursor = [0, 0, 0, 0];
  const rows = table.changes,
    start = rows.length,
    first = rows.at(-1);
  const { roomId, gameId } = views[0];
  const owners = seats.map((i) => first.members.find((m) => m.seat === i).id);
  let consumed = start,
    hostActs = 0,
    hostReadOnly = 0,
    rooms,
    deadline = first.event.at + 20000;
  function settled() {
    wire.check(1, 0);
    need(clean() && guests.every((g) => g.socket.connected));
    need(!wire.acks.length && rows.length === consumed);
    need(clients.every((client, i) => client.pushes.length === cursor[i]));
  }
  function release() {
    settled();
    for (const i of seats) {
      clients[i].pushes.length = cursor[i] = 0;
      if (i) clients[i].replies.length = 0;
    }
  }
  async function next(i, version, initial = false, ms) {
    let r;
    do {
      const packet = await waitForItem(clients[i].pushes, ms, cursor[i]++);
      if (i) {
        need(packet.name === events.state && packet.args.length === 1);
        r = packet.args[0];
      } else r = packet;
    } while (initial && i && (!r || r.phase === "waiting"));
    need(
      r.self === i &&
        r.version === version &&
        r.roomId === roomId &&
        r.host === 0 &&
        r.mode === "free" &&
        r.game === "m2",
    );
    need(
      r.members.length === 4 &&
        r.members.every((m, j) => m.seat === j && m.online && m.reconnectUntil === null),
    );
    return r;
  }
  const all = (version, initial = false, ms) =>
    Promise.all(seats.map((i) => next(i, version, initial, ms)));
  function event(kind, i, id) {
    const { event: e, receipts, record } = rows[consumed++];
    need(e.kind === kind && record.id === roomId);
    if (kind !== "again") need(e.gameId === gameId && e.seq === consumed - start + 1);
    if (kind === "boundary") need(!receipts.length && e.at === deadline);
    else {
      need(receipts.length === 1 && receipts[0].owner === owners[i] && receipts[0].actionId === id);
      if (kind === "act") need(e.at < deadline);
    }
    return e.at;
  }
  async function send(i, fields) {
    let ack, actionId;
    if (i === 0) {
      // 只核页面真实请求与回执。本分支没有 Socket 发送入口。
      const { link, actionId: id, ...body } = wire.commands.shift();
      need(link === 1 && same(body, { roomId, ...fields }));
      actionId = id;
      await waitForItem(wire.acks);
      ack = wire.acks.shift();
      if (fields.type === "act") hostActs++;
    } else {
      need(i >= 1 && i <= 3);
      actionId = randomUUID();
      ack = await guests[i - 1].send({ ...fields, roomId, actionId });
    }
    const at = event(fields.type, i, actionId);
    return { ack, at };
  }
  function advanced(after, at) {
    if (after[0].phase === "playing") {
      const stage = after[0].frame.view.stage;
      deadline = at + { response: 6000, turn: 15000, declare: 10000 }[stage];
      need(after.every((r) => r.frame.clock.now >= at && r.frame.clock.deadline === deadline));
    }
    rooms = after;
    settled();
    return rooms;
  }
  async function secret(i, fields) {
    step(`第${i + 1}席私锁与回执`);
    const { ack } = await send(i, fields);
    const pushed = await next(i, rooms[0].version);
    need(same(stable(pushed), stable(ack)));
    settled();
    return pushed;
  }
  async function broadcast(version, ms) {
    step("权威截止收窗");
    if (rooms[0].frame.view.stage === "response")
      deadline = closeAt(deadline, rows[consumed - 1].event.at);
    const after = await all(version, false, ms);
    return advanced(after, event("boundary"));
  }
  async function submit(i, fields) {
    step(`第${i + 1}席摸打推进`);
    const { ack, at } = await send(i, fields);
    const after = await all(rooms[0].version + 1);
    need(same(normal(ack), normal(after[i])));
    return advanced(after, at);
  }
  async function inspect(v) {
    release();
    step(`第${v.version}窗 · ${v.stage} · 房主牌桌`);
    if (v.batches.some((b) => b.wins.some((w) => w.seat === 0))) hostReadOnly++;
    const choices = rooms[0].frame.view.mine?.responses;
    await ui.inspect(
      v,
      choices?.some((c) => c.kind !== "pass"),
    );
    settled();
  }
  async function hostAction(stage) {
    step(`房主页面操作 · ${stage}`);
    const clicked = await ui.play(stage, settled);
    const cmd = await waitForItem(wire.commands);
    need(
      cmd.type === "act" && cmd.gameId === gameId && cmd.expectedVersion === rooms[0].stateVersion,
    );
    const a = cmd.action;
    need((a.kind === "respond" ? a.choice.kind : a.kind) === clicked);
    if (a.kind === "missing") need(a.suit === 0);
    return a;
  }
  async function ready(previous) {
    if (!previous) {
      step("四席首窗与本人视角");
      rooms = await all(views[0].version, true);
      need(views.every((r, j) => same(stable(r), stable(rooms[j + 1]))));
      need(rooms.every((r) => r.frame.clock.deadline === deadline));
      settled();
      return rooms;
    }
    step("房主终局页与原房再开");
    release();
    const verify = table.beginRematch(),
      old = previous[0];
    await ui.again(old.summary);
    await waitForItem(wire.commands);
    for (const i of seats) {
      step(`第${i + 1}席原房再开`);
      const { ack, at } = await send(i, { type: "again", gameId, readyEpoch: old.readyEpoch });
      rooms = await all(old.version + i + 1);
      need(same(normal(ack), normal(rooms[i])));
      need(
        rooms.every(
          (r, j) =>
            r.members.every((m, k) => m.ready === (i < 3 && k <= i)) &&
            (i < 3
              ? r.phase === "finished" &&
                r.gameId === gameId &&
                r.summary === previous[j].summary &&
                r.epoch === old.epoch &&
                r.readyEpoch === old.readyEpoch &&
                !("frame" in r)
              : r.phase === "playing" &&
                r.readyEpoch > old.readyEpoch &&
                r.frame.clock.deadline === at + 20000),
        ),
      );
      settled();
    }
    verify();
    return rooms;
  }
  const stats = await playM2(
    { roomId, clients, ready, submit, secret, broadcast, inspect, hostAction },
    api,
  );
  step("新局换三张与本人重置");
  const { mine, viewerSeat, seconds, ...publicView } = rooms[0].frame.view;
  need(viewerSeat === 0 && mine.locked === null && seconds > 0);
  await inspect(publicView);
  return { ...stats, hostActs, hostReadOnly };
}

export class M2Failure extends Error {}
export async function checkM2Host(host, { narrow = false, observeBoard } = {}) {
  need(process.env.NODE_ENV === "test");
  const { checkHost, hostStep } = await import("../free-v2-01/check-host.mjs");
  const { roomEvents } = await import("@odysseia/core/room");
  const { site } = await import("../phase1/loopback.mjs");
  const wire = monitor(site, roomEvents, { finish: true });
  let stage, result;
  try {
    const count = await checkHost(host, "m2", {
      observe: wire.observe,
      async play(ctx) {
        stage = "单页首窗";
        if (narrow) await ctx.page.setViewportSize({ width: 844, height: 390 });
        const verify = await observeBoard?.(ctx.page);
        result = await finishMixed(
          ctx,
          wire,
          roomEvents,
          host.installed.m2,
          browserControls(ctx.page),
          (label) => {
            stage = label;
          },
        );
        if (verify) {
          stage = "首胡只读、续局和终局可见性";
          await verify();
        }
      },
    });
    need(count === 4 && result?.restarted);
    return result;
  } catch (error) {
    throw new M2Failure(stage ?? hostStep(error) ?? "宿主未就绪");
  }
}
if (import.meta.main) {
  try {
    const narrow = process.argv[2] === "--narrow";
    need(process.env.NODE_ENV === "test" && process.argv.length === (narrow ? 3 : 2));
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    const stats = await withFreeWeb("four", (loopback) =>
      withFour((host) => checkM2Host(host, { narrow }), { loopback, roomUpgrade }),
    );
    console.log(
      "四川麻将单页房主与三受邀席自然终局、原房再开通过",
      narrow ? "844×390" : "1440×900",
      stats,
    );
  } catch (error) {
    console.error(
      "四川麻将单页整局未通过",
      error instanceof M2Failure ? error.message : "隔离装配或回收",
    );
    process.exitCode = 1;
  }
}

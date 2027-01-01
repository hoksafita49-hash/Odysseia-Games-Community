// 仅首局 init 消耗此随机源。庄为 0，洗牌只有四处交换。收窗方向仍由房间产生。
// 四席各送前三张同面万牌，任何方向都给庄一刻。庄打掉唯一的条后单钓四筒。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { closeAt } from "../free-v2-09a/response-time.mjs";
import { monitor, stable } from "./check-swap-recovery.mjs";
import { hit } from "./continue.mjs";

export function m2WinnerDeal() {
  let call = 0;
  const swaps = new Map([
    [105, 52],
    [39, 35],
    [38, 19],
    [37, 3],
  ]);
  return {
    game: "m2",
    random(limit) {
      if (call++ === 0) {
        need(limit === 4);
        return 0;
      }
      need(limit === 110 - call && limit >= 2);
      return swaps.get(limit) ?? limit - 1;
    },
  };
}

const visible = (node) => node.waitFor({ state: "visible", timeout: 4000 });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const view = (r) => r.frame.view;
const seats = [0, 1, 2, 3];

export function dealerControls(page, click = (node) => hit(node, false)) {
  const root = page.locator(".club.playing .m-sichuan");
  const stage = (name) => page.locator(`.club.playing .m-sichuan[data-stage="${name}"]`);
  const panel = root.locator(".v-counter"),
    shortcut = root.locator(".v-shortcut");
  const settings = button(root, "对局设置");
  const toggle = root.getByRole("switch", { name: "记牌器", exact: true });
  const status = root.locator(".m-bar [role=status]");
  async function play(kind, unchanged) {
    const hand = root.locator(".m-hand button");
    if (kind === "swap") {
      for (let i = 0; i < 3; i++) await click(hand.nth(i));
      need((await root.locator('.m-hand button[aria-pressed="true"]').count()) === 3);
    } else {
      const pick =
        kind === "discard"
          ? root.locator(".m-hand button:enabled")
          : button(root, kind === "missing" ? "缺条" : "胡");
      need((await pick.count()) === 1);
      if (kind === "discard") need((await pick.getAttribute("aria-label")).endsWith(" · 9条"));
      await click(pick);
      need((await pick.getAttribute("aria-pressed")) === "true");
    }
    unchanged();
    const caption = {
      swap: "确认换牌",
      missing: "确认缺条",
      discard: "确认打9条",
      respond: "确认胡",
    }[kind];
    await click(button(root, caption));
    if (kind !== "discard") {
      await visible(status.filter({ hasText: /^已锁定，等待统一揭晓/ }));
      need((await root.locator(".moves,.m-hand button:enabled").count()) === 0);
    }
  }
  async function counter(seen) {
    await visible(stage("turn").locator(`.side-${seen}.current .v-seat-button`));
    if (!seen) {
      await click(settings);
      await visible(toggle);
      need((await toggle.getAttribute("aria-checked")) === "false");
      await click(toggle);
    } else await click(button(root, "展开记牌器"));
    await visible(panel.getByText("仅统计弃牌和明示副露", { exact: true }));
    need((await shortcut.getAttribute("aria-expanded")) === "true");
    need((await panel.locator(".mj-count-row b").count()) === 27);
    // 预期独立于客户端记牌函数。三门逐一核实可见数字，手牌、换牌、摸牌都不计。
    for (const [index, suit] of ["万", "条", "筒"].entries()) {
      const tab = button(panel, suit);
      if (await tab.isVisible()) await click(tab);
      const row = panel.locator(".mj-count-row").nth(index);
      await visible(row);
      const expected = Array(9).fill("0");
      if (suit === "条") expected[8] = String(seen);
      need(same(await row.locator("b:visible").allTextContents(), expected));
      need(
        same(
          await row
            .locator(":scope > div")
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label"))),
          expected.map((n, j) => `${j + 1}${suit} 已见 ${n} 张`),
        ),
      );
    }
    if (!seen) await click(button(root, "收起记牌器"));
  }
  async function responding(source) {
    await visible(stage("response").locator(`.side-${source} .mj-latest`));
    need(!(await panel.count()));
    if (source === 0) {
      need(await shortcut.isEnabled());
      need(!(await root.locator(".moves,.mj-dial time").count()));
    } else {
      need(await shortcut.isDisabled());
      await visible(root.locator(".mj-dial time"));
      await visible(button(root, "胡"));
      await visible(button(root, "过"));
    }
  }
  async function readOnly(actor, responding = false) {
    if (responding) await visible(stage("response").locator(`.side-${actor} .mj-latest`));
    else {
      await visible(stage("turn").locator(`.side-${actor}.current .v-seat-button`));
      await visible(status.filter({ hasText: "仅查看公开牌桌" }));
    }
    await visible(root.locator(".mj-pos-0 .mj-finished").filter({ hasText: "第 1 批胡" }));
    if (responding) need(!(await root.locator(".mj-dial time").count()));
    else await visible(root.locator(".mj-dial time"));
    need(!(await root.locator(".m-hand,.m-exchange,.moves,.v-shortcut,.v-counter").count()));
    if (!responding && actor === 1) {
      await click(settings);
      await visible(root.locator(".v-settings"));
      need(!(await toggle.count()));
      await click(settings);
    }
    need(!(await page.locator(".club [role=alert], dialog[open], main.waiting").count()));
  }
  return {
    play,
    counter,
    responding,
    readOnly,
    async declare(direction) {
      await visible(stage("declare").locator(".m-exchange summary"));
      await visible(
        root
          .locator(".sc-note")
          .filter({ hasText: ["", "换给下家", "对家互换", "换给上家"][direction] }),
      );
    },
  };
}

async function waitItem(list, index, ms = 4500) {
  const end = performance.now() + ms;
  while (list.length <= index && performance.now() < end) await delay(20);
  need(list.length > index);
  return list[index];
}

// 只比较四席各自已收到的投影和脱敏事件序号。房主命令来自浏览器，绝不借用受邀席连接代发。
export async function openDealer({ guests, views, table, clean }, wire, events, ui, step, win) {
  const rows = table.changes,
    start = rows.length;
  const owners = seats.map((i) => rows.at(-1).members.find((m) => m.seat === i).id);
  const cursor = [1, ...guests.map((g) => g.pushes.length)];
  const queues = [wire.pushes, ...guests.map((g) => g.pushes)];
  let rooms = [wire.pushes[0], ...views],
    writes = 0,
    host = 0;
  const { gameId, roomId, epoch, version } = rooms[0];
  let deadline = rows.at(-1).event.at + 20000;
  function settled() {
    wire.check(1, host);
    need(clean() && guests.every((g) => g.socket.connected));
    need(
      rows.length === start + writes &&
        wire.acks.length === host &&
        queues.every((q, i) => q.length === cursor[i]),
    );
  }
  function commit(i, id) {
    const { event, receipts, record } = rows[start + writes++];
    need(record.id === roomId && event.gameId === gameId && event.seq === 1 + writes);
    if (i === null) need(event.kind === "boundary" && event.at === deadline && !receipts.length);
    else
      need(
        event.kind === "act" &&
          event.at < deadline &&
          receipts.length === 1 &&
          receipts[0].owner === owners[i] &&
          receipts[0].actionId === id,
      );
    return event.at;
  }
  async function next(i, ms) {
    const p = await waitItem(queues[i], cursor[i]++, ms);
    if (i === 0) return p;
    need(p.name === events.state && p.args.length === 1);
    return p.args[0];
  }
  function checkFrame(n, stage, actor) {
    const first = stable(rooms[0]);
    need(
      first.game === "m2" &&
        first.phase === "playing" &&
        first.roomId === roomId &&
        first.epoch === epoch &&
        first.gameId === gameId &&
        first.version === version + n - 1 &&
        first.stateVersion === n &&
        first.frame.clock.deadline === deadline,
    );
    const v = view(first);
    need(
      v.stage === stage &&
        v.actor === actor &&
        v.dealer === 0 &&
        v.gameId === gameId &&
        v.viewerSeat === 0,
    );
    need(same(v.batches, n < win.version ? [] : [{ kind: "discard", wins: [{ seat: win.seat }] }]));
    for (const [i, r] of rooms.entries()) {
      const expected = structuredClone(first);
      expected.self = i;
      view(expected).viewerSeat = i;
      view(expected).mine = view(r).mine;
      need(same(stable(r), expected));
      if (i === win.seat && n >= win.version) need(view(r).mine === null);
      else need(view(r).mine?.hand.concealed.length === v.counts[i]);
    }
    settled();
  }
  async function issue(i, action) {
    const prior = rooms[i],
      fields = { type: "act", roomId, gameId, expectedVersion: prior.stateVersion, action };
    let ack, id;
    if (i === 0) {
      await ui.play(action.kind, settled);
      const { link, actionId, ...actual } = await waitItem(wire.commands, host);
      need(link === 1 && same(actual, fields));
      id = actionId;
      ack = await waitItem(wire.acks, host++);
    } else {
      id = randomUUID();
      ack = await guests[i - 1].send({ ...fields, actionId: id });
    }
    const at = commit(i, id);
    if (action.kind === "concealedKong") {
      rooms = await Promise.all(seats.map((s) => next(s)));
      deadline = at + 15000;
      need(same(stable(ack), stable(rooms[i])) && view(rooms[0]).offer === null);
      checkFrame(prior.stateVersion + 1, "turn", i);
      return;
    }
    if (action.kind === "discard") {
      rooms = await Promise.all(seats.map((s) => next(s)));
      deadline = at + 6000;
      need(same(stable(ack), stable(rooms[i])) && view(rooms[0]).offer.source === i);
      checkFrame(prior.stateVersion + 1, "response", null);
      return;
    }
    const expected = structuredClone(stable(prior)),
      mine = view(expected).mine;
    mine.locked = action.tiles ?? action.suit ?? action.choice;
    if (action.kind === "respond") mine.responses = [];
    need(same(stable(ack), expected) && same(stable(await next(i)), expected));
    settled();
  }
  async function closeWindow(n, stage, actor) {
    step(`第${n - 1}窗权威截止合批`);
    if (view(rooms[0]).stage === "response")
      deadline = closeAt(deadline, rows[start + writes - 1].event.at);
    const ms = { exchange: 20000, declare: 10000, response: 6000 }[view(rooms[0]).stage] + 5000;
    rooms = await Promise.all(seats.map((i) => next(i, ms)));
    const at = commit(null);
    need(rooms.every((r) => r.frame.clock.now >= at));
    deadline = at + (stage === "declare" ? 10000 : 15000);
    checkFrame(n, stage, actor);
    return at;
  }
  const respond = async (i, kind) => {
    const { responses } = view(rooms[i]).mine;
    if (!responses.length && kind === "pass") return;
    need(responses.some((c) => c.kind !== "pass"));
    const choice = responses.find((c) => c.kind === kind);
    need(choice);
    await issue(i, { kind: "respond", choice });
  };
  step("首局同门三张与本人锁");
  checkFrame(1, "exchange", null);
  need(view(rooms[0]).direction === null);
  const sent = rooms.map((r) => view(r).mine.hand.concealed.slice(0, 3));
  for (const i of seats) await issue(i, { kind: "swap", tiles: sent[i] });
  await closeWindow(2, "declare", null);
  const { direction } = view(rooms[0]);
  need([1, 2, 3].includes(direction));
  for (const i of seats) {
    const m = view(rooms[i]).mine;
    need(same(m.sent, sent[i]) && same(m.received, sent[(i + 4 - direction) % 4]));
  }
  step("权威换牌方向与定缺条");
  await ui.declare(direction);
  for (const i of seats) await issue(i, { kind: "missing", suit: 2 });
  await closeWindow(3, "turn", 0);
  need(same(view(rooms[0]).missing, [2, 2, 2, 2]));
  return {
    get rooms() {
      return rooms;
    },
    get host() {
      return host;
    },
    issue,
    respond,
    closeWindow,
    settled,
  };
}

export async function winnerSegment(ctx, wire, events, ui, step) {
  const table = await openDealer(ctx, wire, events, ui, step, { version: 7, seat: 0 });
  const { issue, respond, closeWindow, settled } = table;
  step("房主开启记牌、零计数与唯一合法弃牌");
  await ui.counter(0);
  settled();
  const discards = (i) => view(table.rooms[i]).mine.actions.filter((a) => a.kind === "discard");
  const only = discards(0);
  need(only.length === 1);
  await issue(0, only[0]);
  need(same(view(table.rooms[0]).river, [{ seat: 0, face: 26, taken: false }]));
  await ui.responding(0);
  for (const i of [1, 2, 3]) await respond(i, "pass");
  await closeWindow(5, "turn", 1);
  step("记牌仅见九条一张，下一席打四筒");
  await ui.counter(1);
  settled();
  const four = discards(1).find((a) => Math.floor(a.tile / 4) === 12);
  need(four);
  await issue(1, four);
  need(view(table.rooms[0]).offer.face === 12);
  step("响应自动收起记牌器，房主点胡与私锁");
  await ui.responding(1);
  await respond(0, "win");
  for (const i of [2, 3]) await respond(i, "pass");
  await closeWindow(7, "turn", 1);
  step("房主首胡只读与在局席继续");
  await ui.readOnly(1);
  settled();
  await issue(1, discards(1)[0]);
  await ui.readOnly(1, true);
  for (const i of [2, 3]) await respond(i, "pass");
  await closeWindow(9, "turn", 2);
  step("已胡席不再参与响应，下一席实摸");
  await ui.readOnly(2);
  need(
    view(table.rooms[0]).remaining === 52 &&
      view(table.rooms[0]).river.length === 3 &&
      table.host === 4,
  );
  settled();
  return { hostActs: table.host, readOnly: 3, version: table.rooms[0].stateVersion };
}

class WinnerFailure extends Error {}
export async function checkM2Winner(host) {
  need(process.env.NODE_ENV === "test");
  const { checkHost, hostStep } = await import("../free-v2-01/check-host.mjs");
  const { roomEvents } = await import("@odysseia/core/room");
  const { site } = await import("../phase1/loopback.mjs");
  const wire = monitor(site, roomEvents);
  let stage, result;
  try {
    const count = await checkHost(host, "m2", {
      observe: wire.observe,
      async play(ctx) {
        stage = "横屏首窗";
        await ctx.page.setViewportSize({ width: 844, height: 390 });
        result = await winnerSegment(ctx, wire, roomEvents, dealerControls(ctx.page), (label) => {
          stage = label;
        });
      },
    });
    need(count === 4 && result?.version === 9);
    return result;
  } catch (error) {
    throw new WinnerFailure(stage ?? hostStep(error) ?? "单页装配");
  }
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    const result = await withFreeWeb("four", (loopback) =>
      withFour(checkM2Winner, { loopback, roomUpgrade, mahjongDeal: m2WinnerDeal() }),
    );
    console.log("四川麻将单页记牌器、首胡只读与续局通过", result);
  } catch (error) {
    console.error(
      "四川麻将房主首胡未通过",
      error instanceof WinnerFailure ? error.message : "隔离装配或回收",
    );
    process.exitCode = 1;
  }
}

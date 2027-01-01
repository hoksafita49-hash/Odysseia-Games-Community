// 仅供本机合成共服。顺序开三桌，每桌只定首局洗牌，之后全部走正式操作与截止。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { createWall, deal, faceOf } from "@odysseia/mahjong";
import { checkHost, hostStep } from "../free-v2-01/check-host.mjs";
import { response, turn } from "./continue.mjs";
import { hostWire, take } from "./host-finish.mjs";
import { closeAt } from "./response-time.mjs";
import { act, checkTable, stable } from "./socket-finish.mjs";

const landscape = { width: 844, height: 390 };
const cases = {
  chi: {
    tiles: [5, 8],
    labels: ["吃 2万 3万", "吃 3万 5万"],
    confirm: "确认吃 2万 3万",
  },
  pong: { tiles: [14, 15], labels: ["碰"], confirm: "确认碰" },
  openKong: { tiles: [13, 14, 15], labels: ["杠"], confirm: "确认杠" },
};
const seats = [0, 1, 2, 3];
const visible = (node) => node.waitFor({ state: "visible", timeout: 4000 });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const title = (face) =>
  face >= 27
    ? "东南西北中发白"[face - 27]
    : String((face % 9) + 1) + "万筒条"[Math.floor(face / 9)];
const hostHand = (kind) =>
  [
    ...(kind === "chi" ? [4, 5, 8, 16] : [13, 14, 15]),
    36,
    44,
    52,
    60,
    68,
    72,
    80,
    88,
    96,
    104,
  ].slice(0, 13);

// 用实体编号的恒等排列反求发牌位置，只安排房主手牌和庄家首摸。
// 逆推 Fisher-Yates 每次合法索引，调用次序变化或第二次初始化立即失败。
export function claimDeal(kind) {
  need(process.env.NODE_ENV === "test" && Object.hasOwn(cases, kind));
  const wall = createWall(136),
    slots = deal(wall, 3),
    hand = hostHand(kind);
  const put = (at, id) => {
    const pos = wall.indexOf(id);
    [wall[at], wall[pos]] = [wall[pos], wall[at]];
  };
  for (const [i, at] of slots.hands[0].entries()) put(at, hand[i]);
  put(slots.firstDraw, 12);
  const pool = createWall(136);
  let limit = 137;
  return {
    game: "m1",
    random(n) {
      if (limit === 137) {
        need(n === 4);
        limit--;
        return 3;
      }
      need(n === limit && n >= 2);
      const pos = pool.indexOf(wall[--limit]);
      need(pos >= 0 && pos < n);
      [pool[pos], pool[limit]] = [pool[limit], pool[pos]];
      return pos;
    },
  };
}

async function faces(root, expected) {
  const labels = await root
    .locator('.tile > svg[role="img"]:visible')
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("aria-label")));
  need(same(labels, expected.map(title)));
}

async function hand(root, ids, selected = []) {
  const actual = await root
    .locator(".m-hand > button:visible")
    .evaluateAll((nodes) =>
      nodes.map((n) => [
        n.getAttribute("aria-label"),
        n.getAttribute("aria-pressed"),
        n.classList.contains("marked"),
      ]),
    );
  need(
    same(
      actual,
      ids.map((id, i) => [
        `${i + 1} · ${title(faceOf(id))}`,
        String(selected.includes(id)),
        selected.includes(id),
      ]),
    ),
  );
}

// 在横屏下逐页实点。已领的河牌是历史引用，不能再次计入已见。
async function counter(root, tap, expected) {
  const panel = root.locator(".v-counter");
  await visible(panel);
  need((await panel.locator(".mj-count-row b").count()) === 34);
  for (const [name, offset, size] of [
    ["条", 18, 9],
    ["筒", 9, 9],
    ["风箭", 27, 7],
    ["万", 0, 9],
  ]) {
    const tab = button(panel, name);
    await tap(tab);
    await visible(panel.getByRole("button", { name, exact: true, pressed: true }));
    const row = panel.locator(".mj-count-row:visible");
    await visible(row);
    need((await tab.getAttribute("aria-pressed")) === "true");
    const values = await row.locator("b:visible").allTextContents();
    need(
      same(
        values,
        Array.from({ length: size }, (_, i) =>
          String(expected.filter((f) => f === i + offset).length),
        ),
      ),
    );
  }
  await tap(button(root, "收起记牌器"));
  await panel.waitFor({ state: "detached", timeout: 2000 });
}

async function choose(root, tap, kind, ids) {
  const { labels, tiles, confirm } = cases[kind];
  const moves = root.locator(".m-bar .moves");
  const choices = moves.locator(`button[data-move="${kind}"]`);
  await visible(choices.first());
  need(
    same(
      (await choices.allTextContents()).map((t) => t.replace(/\s+/g, " ")),
      labels,
    ),
  );
  need(
    (await button(root, "展开记牌器").isDisabled()) &&
      (await root.locator(".v-counter").count()) === 0,
  );
  if (kind === "chi") {
    const previews = root.locator(".mj-run-art");
    need((await previews.count()) === 2);
    for (const [i, run] of [
      [1, 2, 3],
      [2, 3, 4],
    ].entries()) {
      await faces(previews.nth(i), run);
      await visible(previews.nth(i).locator('.mj-incoming svg[aria-label="4万"]'));
    }
  }
  if (kind !== "openKong") {
    const other = kind === "chi" ? choices.nth(1) : moves.locator('button[data-move="openKong"]');
    await tap(other);
    await visible(moves.locator('button[aria-pressed="true"]'));
    need((await other.getAttribute("aria-pressed")) === "true");
    await hand(root, ids, kind === "chi" ? [8, 16] : [13, 14, 15]);
  }
  await tap(choices.first());
  await visible(moves.getByRole("button", { name: labels[0], exact: true, pressed: true }));
  need((await choices.first().getAttribute("aria-pressed")) === "true");
  need((await moves.locator('button[aria-pressed="true"]').count()) === 1);
  await hand(root, ids, tiles);
  if (kind === "chi") await visible(root.locator(".side-3 .mj-latest.mj-claimed"));
  return button(moves, confirm);
}

async function exercise({ page, guests, views, table, clean }, wire, tap, kind, step) {
  const queues = [wire.pushes, ...guests.map((g) => g.pushes)];
  const { roomId, gameId, version } = views[0];
  const rows = table.changes,
    base = rows.length;
  const start = rows[base - 1];
  const own = hostHand(kind);
  const choice = { kind, tiles: cases[kind].tiles };
  const meld = [3, ...choice.tiles.map(faceOf)].sort((a, b) => a - b);
  const kong = kind === "openKong";
  const kept = own.filter((id) => !choice.tiles.includes(id));
  if (kong) kept.push(135);
  const verify = (acts, writes) => {
    wire.check(acts, false);
    need(
      rows.length === base + writes &&
        clean() &&
        guests.every((g) => g.socket.connected) &&
        queues.every((q) => !q.length),
    );
  };
  async function next(i, shift) {
    let packet;
    do {
      packet = await take(queues[i], shift === 2 ? 9500 : 4000);
      need(packet.name === roomEvents.state && packet.args.length === 1);
    } while (!shift && (!packet.args[0] || packet.args[0].phase === "waiting"));
    const [r] = packet.args;
    need(
      r.phase === "playing" &&
        r.roomId === roomId &&
        r.gameId === gameId &&
        r.game === "m1" &&
        r.self === i &&
        r.frame.view.viewerSeat === i &&
        r.epoch === views[0].epoch &&
        r.version === version + shift &&
        r.stateVersion === shift + 1 &&
        r.members.length === 4 &&
        r.members.every((m, j) => m.online && m.seat === j),
    );
    stable(r);
    return r;
  }
  const all = (shift) => Promise.all(seats.map((i) => next(i, shift)));
  async function send(r, action) {
    need(r.self > 0 && r.self < 4 && action);
    return guests[r.self - 1].send({ ...act(r, action), roomId, actionId: randomUUID() });
  }
  step("首局实体与横屏记牌器");
  const initial = await all(0);
  need(views.every((r, i) => same(stable(r), stable(initial[i + 1]))));
  need(checkTable(initial, initial[0], [], false, start.event.at + 15000) === 3);
  need(same(initial[0].frame.view.mine.hand.concealed, own));
  const board = page.locator(turn),
    offer = page.locator(response);
  await hand(board, own);
  await tap(button(board, "对局设置"));
  await tap(board.getByRole("switch", { name: "记牌器", exact: true }));
  await counter(board, tap, []);
  verify(0, 0);
  step("上家首弃及候选");
  const dealer = initial[3];
  const ack = await send(
    dealer,
    dealer.frame.view.mine.actions.find((a) => a.kind === "discard" && a.tile === 12),
  );
  const offered = await all(1);
  need(same(stable(ack), stable(offered[3])));
  const deadline = rows[base].event.at + 6000;
  const entry = { seat: 3, face: 3, takenBy: null };
  checkTable(offered, initial[0], [entry], true, deadline);
  const legal = offered[0].frame.view.mine.actions;
  need(legal.some((a) => same(a, { kind: "respond", choice })));
  await visible(offer.locator(".side-3 .mj-latest"));
  step("选择实体并核手牌高亮");
  const confirm = await choose(offer, tap, kind, own);
  verify(0, 1);
  step("房主实点确认与响应私锁");
  await tap(confirm);
  await visible(offer.getByText("已锁定，等待统一揭晓", { exact: true }));
  const responders = [0, 1, 2].filter((i) => offered[i].frame.view.mine.actions.length);
  for (const [index, i] of responders.entries()) {
    const before = offered[i];
    const reply =
      i === 0
        ? await take(wire.acks)
        : await send(
            before,
            before.frame.view.mine.actions.find((a) => a.choice.kind === "pass"),
          );
    const locked = await next(i, 1);
    const expected = stable(before);
    expected.frame.view.mine = {
      ...before.frame.view.mine,
      locked: i === 0 ? choice : { kind: "pass" },
      actions: [],
    };
    need(same(stable(reply), expected) && same(stable(locked), expected));
    verify(1, index + 2);
  }
  step("裁决时刻、领取归属与补摸");
  const writes = responders.length + 2;
  const closed = closeAt(deadline, rows[base + responders.length].event.at);
  const after = await all(2);
  verify(1, writes);
  need(
    rows[base + writes - 1].event.kind === "boundary" &&
      rows[base + writes - 1].event.at === closed,
  );
  for (const r of after) {
    const { view: v, clock } = r.frame;
    need(
      v.stage === "turn" &&
        v.actor === 0 &&
        v.offer === null &&
        v.version === 3 &&
        clock.now >= closed &&
        clock.deadline === closed + 15000 &&
        v.remaining === (kong ? 82 : 83) &&
        same(v.counts, [11, 13, 13, 13]) &&
        same(v.river, [{ ...entry, takenBy: 0 }]) &&
        same(v.melds, [[{ kind, faces: meld }], [], [], []]) &&
        v.mine.locked === null,
    );
    if (r.self === 0)
      need(same(v.mine.hand.concealed, kept) && v.mine.drawn === (kong ? 135 : null));
    else need(same(v.mine.hand, offered[r.self].frame.view.mine.hand) && !v.mine.actions.length);
  }
  step("副露、手牌与逐门已见");
  const group = board.locator(".side-0 .mj-melds .discards");
  const actionName = { chi: "吃", pong: "碰", openKong: "杠" }[kind];
  await visible(group.getByText(`${actionName}·东`, { exact: true }));
  await faces(group, meld);
  need((await board.locator(".mj-river-grid > span").count()) === 0);
  need((await board.locator(".m-hand .mj-drawn").count()) === Number(kong));
  await hand(board, kept);
  await tap(button(board, "展开记牌器"));
  await counter(board, tap, meld);
  step("弃牌选择、转屏保留与唯一受理");
  const discard = board.locator('.m-hand button[aria-label$=" · 1筒"]');
  await tap(discard);
  await visible(button(board, "确认打1筒"));
  let seconds = Number.parseInt(await board.locator(".mj-dial time").innerText(), 10);
  need(seconds > 0 && seconds <= 15);
  for (const size of [{ width: 390, height: 844 }, landscape]) {
    await page.setViewportSize(size);
    await page.waitForFunction((s) => innerWidth === s.width && innerHeight === s.height, size);
    await hand(board, kept, [36]);
    await visible(board.locator(".side-0.mj-pos-0.current"));
    await faces(group, meld);
    const left = Number.parseInt(await board.locator(".mj-dial time").innerText(), 10);
    need(left > 0 && left <= seconds);
    seconds = left;
    verify(1, writes);
  }
  await tap(button(board, "确认打1筒"));
  const reply = await take(wire.acks);
  const final = await all(3);
  need(same(stable(reply), stable(final[0])));
  need(
    final.every(
      (r) =>
        same(r.frame.view.river, [
          { ...entry, takenBy: 0 },
          { seat: 0, face: 9, takenBy: null },
        ]) && r.frame.clock.deadline === rows[base + writes].event.at + 6000,
    ),
  );
  await visible(offer.locator(".side-0 .mj-latest"));
  await hand(
    offer,
    kept.filter((id) => id !== 36),
  );
  verify(2, writes + 1);
  for (const [index, owner] of [3, ...responders, null, 0].entries()) {
    const { event, receipts } = rows[base + index];
    need(event.gameId === gameId && event.seq === index + 2);
    if (owner !== null)
      need(
        event.kind === "act" &&
          receipts.length === 1 &&
          receipts[0].owner === start.members.find((m) => m.seat === owner).id,
      );
  }
}

// checkHost 的浏览器是 Chrome，原上下文没有 hasTouch。
// 只对本次房主目标开启触控模拟，不调用应用函数，不改 DOM。
async function withTouch(page, run) {
  const client = await page.context().newCDPSession(page);
  try {
    await page.setViewportSize(landscape);
    await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await page.waitForFunction(
      (s) => innerWidth === s.width && innerHeight === s.height,
      landscape,
    );
    await run(async (node) => {
      await node.click({ trial: true, timeout: 3000 });
      const point = await node.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const x = Math.floor(r.x + r.width / 2),
          y = Math.floor(r.y + r.height / 2);
        return r.left >= -1 &&
          r.top >= -1 &&
          r.right <= innerWidth + 1 &&
          r.bottom <= innerHeight + 1 &&
          el.contains(document.elementFromPoint(x, y))
          ? { x, y }
          : null;
      });
      need(point);
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    });
  } finally {
    await client.detach();
  }
}

class ClaimFailure extends Error {}
export async function checkM1Claim(host, kind) {
  need(process.env.NODE_ENV === "test" && Object.hasOwn(cases, kind));
  const wire = hostWire();
  let stage,
    done = false;
  try {
    const n = await checkHost(host, "m1", {
      observe: wire.observe,
      async play(ctx) {
        stage = "横屏触控模拟";
        await withTouch(ctx.page, (tap) =>
          exercise(ctx, wire, tap, kind, (label) => {
            stage = label;
          }),
        );
        done = true;
      },
    });
    need(done && n === 4);
  } catch (error) {
    throw new ClaimFailure(stage ?? hostStep(error) ?? "单页装配");
  }
}

if (import.meta.main) {
  let current = "装配";
  try {
    const names = process.argv.slice(2);
    need(
      process.env.NODE_ENV === "test" &&
        new Set(names).size === names.length &&
        names.every((n) => Object.hasOwn(cases, n)),
    );
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    await withFreeWeb("four", async (loopback) => {
      for (const kind of names.length ? names : Object.keys(cases)) {
        current = kind;
        await withFour((host) => checkM1Claim(host, kind), {
          loopback,
          roomUpgrade,
          mahjongDeal: claimDeal(kind),
        });
        console.log("大众麻将横屏触控模拟通过", kind, "私锁、手牌、副露、记牌器及转屏弃牌");
      }
    });
  } catch (error) {
    console.error(
      "大众麻将横屏专项未通过",
      current,
      error instanceof ClaimFailure ? error.message : "隔离装配或回收",
    );
    process.exitCode = 1;
  }
}

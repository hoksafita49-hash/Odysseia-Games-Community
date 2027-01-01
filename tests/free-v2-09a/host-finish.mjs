// NODE_ENV=test。单页房主只用真实控件，三个独立受邀席只用各自的 Socket.IO 连接。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { checkHost, hostStep } from "../free-v2-01/check-host.mjs";
import { site } from "../phase1/loopback.mjs";
import { respond, response, takeTurn, turn, verifyTable } from "./continue.mjs";
import { closeAt } from "./response-time.mjs";
import { act, checkTable, stable } from "./socket-finish.mjs";

const seats = [0, 1, 2, 3];
const desktop = () => false;
const visible = (node) => node.waitFor({ state: "visible", timeout: 5000 });

// 只旁听本次房主页面的业务推送及回执，不向页面注入数据或代发命令。
function hostWire() {
  const pushes = [],
    acks = [];
  let linked = false,
    failed = false,
    acts = 0,
    again = 0;
  function observe(page) {
    page.on("websocket", (ws) => {
      const inspect =
        (fn) =>
        ({ payload }) => {
          try {
            fn(payload);
          } catch {
            failed = true;
          }
        };
      const url = new URL(ws.url());
      if (linked || url.origin !== site.replace("http:", "ws:") || url.pathname !== "/socket.io/") {
        failed = true;
        return;
      }
      linked = true;
      ws.on(
        "framesent",
        inspect((text) => {
          if (!text.startsWith("42")) return;
          const [name, body] = JSON.parse(/^42\d+(\[.*\])$/s.exec(text)[1]);
          need(name === roomEvents.command);
          if (body.type === "act") acts++;
          if (body.type === "again") again++;
        }),
      );
      ws.on(
        "framereceived",
        inspect((text) => {
          if (text.startsWith("42")) {
            const [name, r] = JSON.parse(text.slice(2));
            need(name === roomEvents.state);
            if (r?.phase === "playing" || r?.phase === "finished") pushes.push({ name, args: [r] });
          } else if (text.startsWith("43")) {
            const [reply] = JSON.parse(/^43\d+(\[.*\])$/s.exec(text)[1]);
            need(reply.ok);
            if (reply.room?.phase === "playing" || reply.room?.phase === "finished")
              acks.push(reply.room);
          }
        }),
      );
    });
  }
  return {
    observe,
    pushes,
    acks,
    check(n, restarted) {
      need(linked && !failed && acts === n && again === Number(restarted) && !acks.length);
    },
  };
}

async function take(queue, ms = 4500) {
  const until = performance.now() + ms;
  while (!queue.length && performance.now() < until) await delay(20);
  need(queue.length);
  return queue.shift();
}

export { hostWire, take };

async function run({ page, guests, views, table, clean }, wire, step) {
  const queues = [wire.pushes, ...guests.map((g) => g.pushes)];
  const rows = table.changes,
    start = rows.at(-1);
  const owners = seats.map((i) => start.members.find((m) => m.seat === i).id);
  const { roomId, gameId } = views[0];
  let cursor = rows.length,
    hostActs = 0,
    again = false;
  const ctx = {
    countActs(p) {
      need(p === page);
      return rows.filter((r) => r.event.kind === "act" && r.receipts[0]?.owner === owners[0])
        .length;
    },
  };
  function settled() {
    need(clean() && guests.every((g) => g.socket.connected) && queues.every((q) => !q.length));
    need(rows.length === cursor && ctx.countActs(page) === hostActs);
    wire.check(hostActs, again);
  }
  function commit(i, deadline) {
    const { event, receipts } = rows[cursor++];
    need(event.gameId === gameId && event.seq === cursor - startIndex + 1);
    if (i === null) need(event.kind === "boundary" && event.at === deadline && !receipts.length);
    else {
      need(
        event.kind === "act" &&
          event.at < deadline &&
          receipts.length === 1 &&
          receipts[0].owner === owners[i],
      );
      if (i === 0) hostActs++;
    }
    return event.at;
  }
  const startIndex = cursor;
  async function next(i, version, initial = false, ms) {
    let packet;
    do {
      packet = await take(queues[i], ms);
      need(packet.name === roomEvents.state && packet.args.length === 1);
    } while (initial && (!packet.args[0] || packet.args[0].phase === "waiting"));
    const [r] = packet.args;
    need(
      r.self === i &&
        r.version === version &&
        r.roomId === roomId &&
        r.game === "m1" &&
        r.mode === "free" &&
        r.host === 0 &&
        r.members.length === 4 &&
        r.members.every((m, j) => m.seat === j && m.online),
    );
    return r;
  }
  const all = (v, initial = false, ms) => Promise.all(seats.map((i) => next(i, v, initial, ms)));
  async function guestSend(i, fields) {
    need(i >= 1 && i <= 3);
    const g = guests[i - 1];
    const ack = await g.send({ ...fields, roomId, actionId: randomUUID() });
    g.replies.length = 0;
    return ack;
  }
  let rooms = await all(views[0].version, true);
  const first = rooms[0];
  need(views.every((r, i) => same(stable(r), stable(rooms[i + 1]))));
  settled();
  let deadline = start.event.at + 15000;
  const river = [],
    winners = [];
  let self = false,
    locks = 0;
  function phase(label) {
    step(`河牌 ${river.length} · ${label}`);
  }
  for (;;) {
    phase("摸牌与房主同步");
    const actor = checkTable(rooms, first, river, false, deadline);
    need((await verifyTable(page, turn, river.length, 83 - river.length)) === (actor === 0));
    const revision = rooms[0].version;
    let ack;
    if (actor === 0) {
      phase("房主确认打牌或自摸");
      self = await takeTurn(ctx, desktop, page);
      ack = await take(wire.acks);
    } else {
      phase("受邀席摸打");
      const own = rooms[actor];
      const actions = own.frame.view.mine.actions;
      const move =
        actions.find((a) => a.kind === "self") ?? actions.find((a) => a.kind === "discard");
      self = move.kind === "self";
      ack = await guestSend(actor, act(own, move));
    }
    phase("四席公开推进");
    rooms = await all(revision + 1);
    need(same(stable(ack), stable(rooms[actor])));
    deadline = commit(actor, deadline) + 6000;
    settled();
    if (self) {
      winners.push(actor);
      break;
    }
    river.push({ seat: actor, face: rooms[0].frame.view.offer.face, takenBy: null });
    phase("首张至末张弃牌及响应同步");
    checkTable(rooms, first, river, true, deadline);
    need((await verifyTable(page, response, river.length, 84 - river.length)) === (actor === 0));
    for (const i of seats) {
      if (i === actor || !rooms[i].frame.view.mine.actions.length) continue;
      locks++;
      phase(`第${i + 1}席确认胡或过`);
      const own = rooms[i];
      let win;
      if (i === 0) {
        win = await respond(ctx, desktop, page);
        need(typeof win === "boolean");
        ack = await take(wire.acks);
      } else {
        const actions = own.frame.view.mine.actions;
        const move =
          actions.find((a) => a.choice.kind === "win") ??
          actions.find((a) => a.choice.kind === "pass");
        win = move.choice.kind === "win";
        ack = await guestSend(i, act(own, move));
      }
      phase(`第${i + 1}席私锁与广播范围`);
      const locked = await next(i, own.version);
      const expected = stable(own);
      expected.frame.view.mine = {
        ...own.frame.view.mine,
        locked: { kind: win ? "win" : "pass" },
        actions: [],
      };
      need(same(stable(ack), expected) && same(stable(locked), expected));
      commit(i, deadline);
      settled();
      if (win) winners.push(i);
    }
    phase("响应收齐后统一裁决");
    deadline = closeAt(deadline, rows[cursor - 1].event.at);
    rooms = await all(revision + 2, false, 11000);
    commit(null, deadline);
    settled();
    if (winners.length || river.length === 84) break;
    need(rooms.every((r) => r.frame.clock.now >= deadline));
    deadline += 15000;
  }
  phase("四席终局摘要及房主终局页");
  const end = page.locator("main.waiting.outcome");
  for (const [i, r] of rooms.entries()) {
    const label = winners.includes(i)
      ? "胡牌获胜"
      : winners.length
        ? "未胡牌，本局落败"
        : "本局流局";
    need(
      r.phase === "finished" &&
        r.gameId === gameId &&
        r.epoch === first.epoch &&
        !("frame" in r) &&
        r.summary === label &&
        r.members.every((m) => !m.ready),
    );
  }
  await visible(end.getByRole("heading", { name: "对局结束", exact: true }));
  await visible(end.getByText(rooms[0].summary, { exact: true }));
  need(cursor - startIndex === river.length * 2 + locks + Number(self));
  const verify = table.beginRematch();
  const old = rooms[0];
  for (const i of seats) {
    phase(`第${i + 1}席确认同房再开`);
    let ack;
    if (i === 0) {
      await end.getByRole("button", { name: "再来一局", exact: true }).click();
      const waiting = end.getByRole("button", { name: "等待其他玩家", exact: true });
      await visible(waiting);
      need(await waiting.isDisabled());
      ack = await take(wire.acks);
      again = true;
    } else {
      ack = await guestSend(i, { type: "again", gameId, readyEpoch: rooms[i].readyEpoch });
    }
    const updated = await all(old.version + i + 1);
    need(same(stable(ack), stable(updated[i])));
    need(
      updated.every(
        (r, j) =>
          r.members.every((m, k) => m.ready === (i < 3 && k <= i)) &&
          (i < 3
            ? r.phase === "finished" &&
              r.gameId === gameId &&
              r.summary === rooms[j].summary &&
              r.readyEpoch === old.readyEpoch
            : r.phase === "playing" &&
              r.gameId &&
              r.gameId !== gameId &&
              r.epoch > old.epoch &&
              r.readyEpoch > old.readyEpoch),
      ),
    );
    rooms = updated;
    cursor++;
    settled();
  }
  phase("四席新局重置");
  verify();
  const actor = checkTable(rooms, rooms[0], [], false, rows.at(-1).event.at + 15000);
  need((await verifyTable(page, turn, 0, 83)) === (actor === 0));
  need((await page.locator("main.waiting").count()) === 0);
  settled();
  return { windows: river.length, hostActs, winners: winners.length, self, rematch: true };
}

class M1Failure extends Error {}
export async function checkM1Host(host) {
  need(process.env.NODE_ENV === "test");
  const wire = hostWire();
  let stage, result;
  try {
    const count = await checkHost(host, "m1", {
      observe: wire.observe,
      async play(ctx) {
        stage = "首窗推送与四席同步";
        result = await run(ctx, wire, (label) => {
          stage = label;
        });
      },
    });
    need(count === 4 && result?.rematch);
    return result;
  } catch (error) {
    throw new M1Failure(stage ?? hostStep(error) ?? "房主装配");
  }
}

if (import.meta.main) {
  try {
    need(process.env.NODE_ENV === "test" && process.argv.length === 2);
    const { withFreeWeb } = await import("../free-v2-00/web.mjs");
    const { withFour } = await import("../free-v2-01/fixture-four.mjs");
    const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
    const result = await withFreeWeb("four", (loopback) =>
      withFour(checkM1Host, { loopback, roomUpgrade }),
    );
    console.log(
      "大众麻将单页与三受邀席整局通过，响应窗",
      result.windows,
      "房主动作",
      result.hostActs,
      "获胜席数",
      result.winners,
      "自摸",
      result.self,
      "同房再开通过",
    );
  } catch (error) {
    console.error(
      "大众麻将单页整局未通过",
      error instanceof M1Failure ? error.message : "隔离装配或回收",
    );
    process.exitCode = 1;
  }
}

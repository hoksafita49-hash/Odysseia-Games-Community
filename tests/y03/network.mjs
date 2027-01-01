import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { site } from "../phase1/loopback.mjs";
import { replyView } from "./projection.mjs";

// 只在本次页面的 Socket.IO 连接上拦截指定命令或回执。业务回复全部来自实际后端。
export async function network({ players, streams, observe, db, until, use, button }) {
  const sent = [],
    dropped = [],
    clocks = [];
  let plan,
    held,
    stale,
    conflicts = 0;
  const aim = (seat, type, mode) => {
    assert.ok(!plan);
    plan = { seat, type, mode };
  };
  const guard = (seat, fn) => (data) => {
    try {
      fn(data);
    } catch {
      players[seat].errors.push("断网夹具帧校验失败");
    }
  };
  async function attach(page, seat, stream) {
    await page.routeWebSocket("**/*", (client) => {
      const url = new URL(client.url());
      if (url.origin !== site.replace("http:", "ws:") || url.pathname !== "/socket.io/") {
        players[seat].errors.push("非预期连接");
        return client.close();
      }
      const server = client.connectToServer(),
        pending = new Map();
      client.onMessage(
        guard(seat, (data) => {
          const m = /^42(\d+)(\[.*\])$/s.exec(data);
          if (!m) return server.send(data);
          const [event, c] = JSON.parse(m[2]);
          assert.equal(event, roomEvents.command);
          assert.ok(!pending.has(m[1]));
          const entry = {
            seat,
            type: c.type,
            id: c.actionId,
            epoch: c.readyEpoch,
            game: c.gameId,
            version: c.expectedVersion,
          };
          sent.push(entry);
          pending.set(m[1], entry);
          if (plan?.seat === seat && plan.type === entry.type) {
            entry.mode = plan.mode;
            plan = undefined;
            if (entry.mode === "旧轮") {
              held = () => server.send(data);
              return;
            }
          }
          server.send(data);
        }),
      );
      server.onMessage(
        guard(seat, (data) => {
          const m = /^43(\d+)(\[.*\])$/s.exec(data);
          if (m) {
            const entry = pending.get(m[1]);
            assert.ok(entry);
            pending.delete(m[1]);
            const replies = JSON.parse(m[2]);
            assert.equal(replies.length, 1);
            const [reply] = replies;
            replyView(reply, seat);
            if (entry.mode === "旧轮") {
              assert.deepEqual(reply, { ok: false, code: "STALE" });
              stale = entry;
              return client.send(data);
            }
            assert.equal(reply.ok, true);
            if (entry.mode === "延迟") {
              const at = performance.now();
              held = () => {
                const ms = Math.floor(performance.now() - at);
                assert.ok(ms >= 350 && ms < 8000);
                clocks.push(ms);
                stream.receive(data);
                client.send(data);
              };
              return;
            }
            if (entry.mode === "丢失" || entry.mode === "断开") {
              dropped.push({ entry, room: reply.room });
              if (entry.mode === "断开") {
                void client.close({ code: 4001 });
                void server.close({ code: 4001 });
              }
              return;
            }
          }
          if (data.startsWith("44")) {
            assert.deepEqual(JSON.parse(data.slice(2)), { message: "原席已在其他端连接" });
            conflicts++;
          } else stream.receive(data);
          client.send(data);
        }),
      );
    });
  }
  await Promise.all(players.map((p, i) => attach(p.page, i, streams[i])));
  async function wait(f) {
    const end = Date.now() + 5000;
    while (!f()) {
      for (const p of players) assert.deepEqual(p.errors, []);
      if (Date.now() > end) throw Error("未命中预定网络事件");
      await delay(20);
    }
  }
  function release() {
    assert.ok(held);
    held();
    held = undefined;
  }
  async function recover(seat, type) {
    const p = players[seat];
    const sync = button(p, "重新同步");
    await sync.waitFor({ timeout: 12500 });
    const loss = dropped.at(-1);
    assert.ok(loss?.entry.seat === seat && loss.entry.type === type);
    const v = loss.room;
    const peer = streams[(seat + 1) % 4];
    await wait(() =>
      peer
        .get()
        .members.some(
          (m) => m.seat === seat && !m.online && m.reconnectUntil > peer.get().serverTime,
        ),
    );
    const ack = streams[seat].ack();
    const start = sent.length;
    if (type === "act") {
      // 断开后同身份新页先接席，旧页只能显式夺回，不能因重同步挤掉新页。
      const other = await p.ctx.newPage();
      other.on("pageerror", () => p.errors.push("换端异常"));
      const fresh = observe({ ...p, page: other }, seat);
      await attach(other, seat, fresh);
      await other.goto(site);
      await other.getByRole("button", { name: "进入大厅", exact: true }).click();
      await wait(() => fresh.ack() && fresh.get()?.gameId === v.gameId);
      await use(p, "重新同步");
      await button(p, "接管原席").waitFor();
      assert.equal(conflicts, 1);
      assert.equal(fresh.get().self, seat);
      assert.equal(fresh.get().deadline, v.deadline);
      assert.ok(await other.getByRole("button", { name: /^第1张/ }).isVisible());
      await use(p, "接管原席");
      await other.getByRole("button", { name: /^第1张/ }).waitFor({ state: "hidden" });
      await other.close();
    } else await use(p, "重新同步");
    const views = await until(
      (vs) => streams[seat].ack() > ack && vs.every((r) => r.members.every((m) => m.online)),
    );
    const r = views[seat];
    assert.ok(sent.length > start && sent.slice(start).every((c) => c.type === "sync"));
    for (const k of [
      "roomId",
      "gameId",
      "self",
      "readyEpoch",
      "stateVersion",
      "eventSeq",
      "deadline",
    ])
      assert.equal(r[k], v[k]);
    assert.ok(isDeepStrictEqual(r.game, v.game));
    if (type === "ready") {
      assert.equal(v.members.find((m) => m.seat === seat).ready, true);
      assert.equal(r.members.find((m) => m.seat === seat).ready, false);
      await button(p, "准备").waitFor();
      assert.equal(sent.filter((c) => c.type === "ready" && c.seat === seat).length, 1);
      // 掉线撤销准备。确认未自动重发后，本人再发一次新的准备意图。
      await use(p, "准备");
      await button(p, "取消准备").waitFor();
    } else {
      assert.ok(r.deadline > r.serverTime);
      await p.page.getByRole("button", { name: /^第1张/ }).waitFor();
    }
    console.log(
      "Y03",
      type === "ready" ? "准备丢确认超时" : type === "act" ? "出牌断线换端" : "再开断线",
      "同席同步通过",
    );
  }
  return {
    async hold() {
      await wait(() => streams[0].get()?.members.length === 3);
      aim(0, "ready", "旧轮");
      await use(players[0], "准备");
      await wait(() => held);
    },
    async ready() {
      const current = streams[0].get().readyEpoch;
      const start = sent.length;
      release();
      await wait(() => stale && sent.slice(start).some((c) => c.seat === 0 && c.type === "sync"));
      assert.ok(stale.epoch < current);
      assert.equal(sent.filter((c) => c.type === "ready").length, 1);
      assert.ok(streams[0].get().members.every((m) => !m.ready));
      await use(players[0], "准备");
      aim(1, "ready", "丢失");
      await use(players[1], "准备");
      await recover(1, "ready");
      aim(2, "ready", "延迟");
      await use(players[2], "准备");
      await wait(() => held);
      await delay(400);
    },
    async late() {
      const ack = streams[2].ack();
      release();
      await wait(() => streams[2].ack() > ack);
      console.log("Y03 过期准备不重投 跨开局延迟确认毫秒", clocks[0]);
    },
    arm: (seat, type) => aim(seat, type, "断开"),
    recover,
    async verify(room, gameId, count, finalEpoch) {
      const writes = sent.filter((c) => c.type !== "sync" && c.type !== "create");
      assert.equal(sent.filter((c) => c.type === "create").length, 1);
      assert.equal(writes.length, 10 + count);
      assert.equal(writes.filter((c) => c.type === "act").length, count);
      assert.equal(new Set(writes.map((c) => c.id)).size, writes.length);
      assert.deepEqual(
        dropped.map((d) => d.entry.type),
        ["ready", "act", "again"],
      );
      assert.equal(conflicts, 1);
      assert.equal(clocks.length, 1);
      const rows = (
        await db.query(
          `SELECT r.action_id, a.discord_id, e.event->>'kind' AS kind
      FROM private_receipt r JOIN private_event e USING(room_id,revision)
      JOIN account a ON a.id=r.account_id WHERE r.room_id=$1 AND e.event->>'kind' IN ('turn','ready','again')`,
          [room.roomId],
        )
      ).rows;
      assert.equal(rows.length, 9 + count);
      for (const c of writes) {
        const matches = rows.filter(
          (r) => r.action_id === c.id && r.discord_id === players[c.seat].uid,
        );
        if (c === stale) {
          assert.equal(matches.length, 0);
          continue;
        }
        assert.equal(matches.length, 1);
        assert.equal(matches[0].kind, c.type === "act" ? "turn" : c.type);
        assert.equal(c.game, c.type === "ready" ? null : gameId);
        if (c.type !== "act")
          assert.equal(c.epoch, c.type === "ready" ? room.readyEpoch : finalEpoch);
      }
      for (const type of ["ready", "again"])
        assert.deepEqual(
          writes
            .filter((c) => c.type === type && c !== stale)
            .map((c) => c.seat)
            .sort(),
          type === "ready" ? [0, 1, 1, 2, 3] : [0, 1, 2, 3],
        );
      console.log("Y03 网络专项逐席回执与事件通过", rows.length);
    },
  };
}

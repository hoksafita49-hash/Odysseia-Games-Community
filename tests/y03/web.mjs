import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { roomEvents } from "@odysseia/core/room";
import { site } from "../phase1/loopback.mjs";
import { compareTable, replyView, roomView } from "./projection.mjs";

// 仅观察客户端实际收到的 Socket.IO 状态与回执。不记录帧、邀请或身份信息。
function observe(player, seat) {
  const { page, errors } = player;
  let latest;
  const pushed = new Map();
  let replies = 0;
  const receive = (payload) => {
    try {
      assert.equal(typeof payload, "string");
      if (
        ["2", "3", "1", "6", "41"].includes(payload) ||
        payload.startsWith("0{") ||
        payload.startsWith("40{")
      )
        return;
      if (payload.startsWith("44") && process.argv[2] === "--review") {
        assert.deepEqual(JSON.parse(payload.slice(2)), { message: "原席已在其他端连接" });
        return;
      }
      const m = /^4(2|3)\d*(\[.*\])$/s.exec(payload);
      assert.ok(m);
      const packet = JSON.parse(m[2]);
      if (m[1] === "3") {
        assert.equal(packet.length, 1);
        replyView(packet[0], seat);
        assert.equal(packet[0].ok, true);
        replies++;
      } else {
        assert.equal(packet.length, 2);
        assert.equal(packet[0], roomEvents.state);
        const v = packet[1];
        roomView(v, seat);
        if (v?.gameId) {
          const key = `${v.gameId}/${v.stateVersion}`;
          if (pushed.has(key)) assert.ok(isDeepStrictEqual(pushed.get(key), v.game));
          pushed.set(key, v.game);
        }
        latest = v;
      }
    } catch {
      errors.push("网页接收的房间数据异常");
    }
  };
  if (process.argv[2] !== "--network")
    page.on("websocket", (socket) => {
      const url = new URL(socket.url());
      if (url.origin !== site.replace("http:", "ws:") || url.pathname !== "/socket.io/") {
        errors.push("非预期连接");
        return;
      }
      socket.on("framereceived", ({ payload }) => receive(payload));
    });
  return { receive, pushed, get: () => latest, ack: () => replies };
}
const button = (p, name) => p.page.getByRole("button", { name, exact: true });
async function use(p, name) {
  const item = button(p, name);
  if (p.touch) await item.tap();
  else await item.click();
}
export async function runWeb(players, db) {
  const streams = players.map(observe);
  const [host] = players;
  const clean = () => {
    for (const p of players) assert.deepEqual(p.errors, []);
  };
  async function until(predicate) {
    const deadline = Date.now() + 9500;
    do {
      clean();
      const views = streams.map((s) => s.get());
      if (views.every(Boolean) && predicate(views)) return views;
      await delay(50);
    } while (Date.now() < deadline);
    throw Error("四席同步超时");
  }
  async function table(check) {
    const views = await until((v) =>
      v.every((p) => p.gameId === v[0].gameId && p.stateVersion === v[0].stateVersion && check(p)),
    );
    compareTable(
      views.map((v) => v.game),
      views[0].phase === "finished",
    );
    return views;
  }
  const net =
    process.argv[2] === "--network"
      ? await (await import("./network.mjs")).network({
          players,
          streams,
          observe,
          db,
          until,
          use,
          button,
        })
      : null;
  await Promise.all(players.map((p) => p.login()));
  await use(host, "进入大厅");
  await use(host, "创建房间");
  if (net) await host.page.getByLabel("宽松 40 秒").check();
  await use(host, "创建免费房间");
  await use(host, "邀请好友");
  const invitation = await host.page.getByRole("textbox", { name: "邀请链接" }).inputValue();
  assert.ok(invitation.startsWith(`${site}/invite#locator=`));
  await host.page.keyboard.press("Escape");
  for (const p of players.slice(1)) {
    if (p === players[3]) await net?.hold();
    await p.page.goto(invitation);
    await button(p, "准备").waitFor();
    assert.ok(p.page.url() === `${site}/`);
    assert.equal(await button(p, "邀请好友").count(), 0);
  }
  await until((v) =>
    v.every(
      (p) => p.phase === "waiting" && p.members.length === 4 && p.members.every((m) => m.online),
    ),
  );
  const waiting = streams[0].get();
  if (net) await net.ready();
  else for (const p of players.slice(0, 3)) await use(p, "准备");
  await until((v) =>
    v.every((p) => p.phase === "waiting" && p.members.filter((m) => m.ready).length === 3),
  );
  await use(players[3], "准备");
  let views = await table((p) => p.phase === "playing");
  const gameId = views[0].gameId;
  await net?.late();
  await players[2].page.setViewportSize({ width: 844, height: 390 });
  for (const { page } of players) {
    await page.getByRole("button", { name: /^第5张/ }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  console.log("Y03 网页建房/邀请/准备/四席发牌通过");
  if (process.argv[2] === "--review") {
    const { review } = await import("./review.mjs");
    await review({ players, views, streams, observe, db });
    return clean();
  }
  if (!net) {
    const chosen = players[1],
      prior = views[1];
    const before = streams[1].ack();
    await chosen.page.reload();
    await use(chosen, "进入大厅");
    await chosen.page.getByRole("button", { name: /^第5张/ }).waitFor();
    views = await until(
      (v) => streams[1].ack() > before && v.every((p) => p.members.every((m) => m.online)),
    );
    assert.ok(isDeepStrictEqual(prior.game, views[1].game));
  }
  let count = 0;
  while (views[0].phase === "playing") {
    assert.ok(++count <= 48);
    const seat = views[0].game.actor,
      v = views[seat],
      p = players[seat];
    if (count === 1) net?.arm(seat, "act");
    if (v.game.legal.includes("challenge")) await use(p, "质疑");
    else {
      const first = p.page.getByRole("button", { name: /^第1张/ });
      if (p.touch) await first.tap();
      else await first.press("Space");
      await use(p, "出牌");
    }
    if (count === 1) await net?.recover(seat, "act");
    views = await table((r) => r.gameId === gameId && r.stateVersion === v.stateVersion + 1);
  }
  const outcome = views[0].result;
  assert.ok(outcome.winner !== null && views.every((v) => isDeepStrictEqual(v.result, outcome)));
  for (const [i, p] of players.entries()) {
    await p.page
      .getByRole("heading", { name: i === outcome.winner ? "你赢了" : "对局结束", exact: true })
      .waitFor();
    await p.page
      .getByText(/免费私房/)
      .first()
      .waitFor();
  }
  const result = await db.query(
    "SELECT count(*)::int AS n FROM private_event WHERE event->>'gameId'=$1 AND event->>'kind'='deadline'",
    [gameId],
  );
  assert.equal(result.rows[0].n, 0, "人工操作流程不应被超时代打");
  for (const p of players.slice(0, 3)) await use(p, "再来一局");
  if (net) await until((v) => v.every((p) => p.members.filter((m) => m.ready).length === 3));
  net?.arm(3, "again");
  await use(players[3], "再来一局");
  await net?.recover(3, "again");
  const next = await table((v) => v.phase === "playing" && v.gameId !== gameId);
  for (const [i, p] of players.entries()) {
    assert.equal(next[i].game.hand.length, 5);
    await p.page.getByRole("button", { name: /^第5张/ }).waitFor();
    assert.ok(streams[i].ack() > 0);
  }
  await net?.verify(waiting, gameId, count, views[0].readyEpoch);
  clean();
  console.log("Y03 正式网页全局/终局/再开通过 决策数", count);
}

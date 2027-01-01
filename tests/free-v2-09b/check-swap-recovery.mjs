// NODE_ENV=test，配合 checkHost 专项钩子。真实计时，确认换牌后仅让房主的独立上下文离线。
import { ok as need } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";

const view = (r) => r.frame.view;
const button = (root, name) => root.getByRole("button", { name, exact: true });
const visible = (node, timeout = 5000) => node.waitFor({ state: "visible", timeout });
const lockedText = "已锁定，等待统一揭晓";
const sync = { type: "sync" };

// 每次投影允许重新采样服务器时间。其余字段逐项比较，包括整个私有区及外层房间。
export function stable(r) {
  const { clock, view: v } = r.frame;
  need(Number.isSafeInteger(clock.now) && Number.isSafeInteger(clock.deadline));
  need(clock.now < clock.deadline && v.seconds === Math.ceil((clock.deadline - clock.now) / 1000));
  need(r.stateVersion === clock.version && v.version === clock.version);
  return { ...r, frame: { ...r.frame, clock: { ...clock, now: 0 }, view: { ...v, seconds: 0 } } };
}

function presence(before, revision, until = null) {
  const expected = stable(before);
  expected.version += revision;
  expected.members = before.members.map((m) =>
    m.seat === 0 ? { ...m, online: until === null, reconnectUntil: until } : m,
  );
  expected.frame.view.seats = view(before).seats.map((p, i) =>
    i ? p : { ...p, offline: until !== null },
  );
  return expected;
}

function privateLock(before, locked) {
  const expected = stable(before);
  expected.frame.view.mine = { ...view(before).mine, locked };
  return expected;
}

// 在宿主内核对本人回执和连续推送，不读取房间快照。任何一个旁席多收到一帧都失败。
export function checkTrace({ initial, pushes, acknowledgements, sent, missing, start, offlineAt }) {
  need([initial, pushes, acknowledgements, sent, missing].every((a) => a.length === 4));
  const first = initial[0],
    deadline = start + 20000;
  need(first.gameId && first.game === "m2" && first.self === 0 && first.stateVersion === 1);
  need(first.frame.clock.deadline === deadline && first.members.length === 4);
  const direction = view(pushes[0][3]).direction;
  need([1, 2, 3].includes(direction) && missing[0] === 0);
  for (const [i, base] of initial.entries()) {
    const v = view(base),
      mine = v.mine;
    need(
      v.stage === "exchange" &&
        v.direction === null &&
        v.missing === null &&
        v.viewerSeat === i &&
        base.self === i,
    );
    need(same(mine, { hand: { concealed: mine.hand.concealed }, passed: false, locked: null }));
    const expected = stable(first);
    expected.self = i;
    expected.frame.view.viewerSeat = i;
    expected.frame.view.mine = mine;
    need(same(stable(base), expected));
    const trace = pushes[i];
    need(trace.length === 6 && acknowledgements[i].length === 3);
    const [before, change, after, declare, locked, turn] = trace;
    const [swapAck, syncAck, declareAck] = acknowledgements[i];
    const original = mine.hand.concealed;
    const outgoing = original.filter((t) => sent[i].includes(t));
    need(outgoing.length === 3 && sent[i].length === 3);
    if (i === 0) {
      need(same(stable(before), stable(base)));
      need(same(stable(change), privateLock(base, outgoing)));
      const returned = presence(change, 2);
      need(same(stable(after), returned) && same(stable(syncAck), returned));
      need(after.frame.clock.now > change.frame.clock.now);
    } else {
      need(same(stable(before), presence(base, 1, offlineAt + 60000)));
      need(same(stable(change), presence(base, 2)) && same(stable(syncAck), presence(base, 2)));
      need(same(stable(after), privateLock(change, outgoing)));
    }
    need(same(stable(swapAck), stable(i === 0 ? change : after)));
    const incoming = sent[(i + 4 - direction) % 4];
    const kept = original.filter((t) => !outgoing.includes(t));
    const d = presence(base, 3);
    d.stateVersion = 2;
    d.frame.clock = { now: 0, version: 2, deadline: deadline + 10000 };
    const exchanged = {
      hand: { concealed: [...kept, ...incoming] },
      passed: false,
      sent: outgoing,
      received: incoming,
    };
    Object.assign(d.frame.view, {
      version: 2,
      stage: "declare",
      direction,
      mine: { ...exchanged, locked: null, suits: [0, 1, 2] },
    });
    need(declare.frame.clock.now >= deadline && same(stable(declare), d));
    need(
      same(stable(locked), privateLock(declare, missing[i])) &&
        same(stable(declareAck), stable(locked)),
    );
    const t = stable(turn);
    need(turn.frame.clock.now >= deadline + 10000 && t.frame.clock.deadline === deadline + 25000);
    const { actions, drawn, ...retained } = t.frame.view.mine;
    need(same(retained, exchanged) && Array.isArray(actions));
    need(
      i === v.dealer
        ? actions.length > 0 && retained.hand.concealed.includes(drawn)
        : !actions.length && drawn === null,
    );
    d.version++;
    d.stateVersion = 3;
    d.frame.clock = t.frame.clock;
    Object.assign(d.frame.view, {
      version: 3,
      stage: "turn",
      actor: v.dealer,
      missing,
      mine: t.frame.view.mine,
    });
    need(same(t, d));
  }
}

// 被动观察已登录页面的新连接。断开前等待房主操作成功回执，避免把待确认状态当成已锁定。
// 出站计数独立于持久回执，同号重复也不能通过。只在内存中取本人对局，不保存原帧。
export function monitor(site, events, { finish = false } = {}) {
  const inScope = (room) => room?.phase === "playing" || (finish && room?.phase === "finished");
  const pushes = [],
    acks = [],
    commands = [];
  let links = 0,
    failed = false;
  function observe(page) {
    page.on("websocket", (client) => {
      const url = new URL(client.url());
      if (
        url.origin !== site.replace("http:", "ws:") ||
        url.pathname !== "/socket.io/" ||
        ++links > 2
      ) {
        failed = true;
        return;
      }
      const link = links;
      const inspect =
        (read) =>
        ({ payload }) => {
          try {
            read(payload);
          } catch {
            failed = true;
          }
        };
      client.on(
        "framesent",
        inspect((data) => {
          if (!data.startsWith("42")) return;
          const [, body] = /^42\d+(\[.*\])$/s.exec(data);
          const [event, c] = JSON.parse(body);
          need(event === events.command);
          if (c.type === "act" || (finish && c.type === "again")) commands.push({ link, ...c });
          else if (link === 2) need(same(c, sync));
        }),
      );
      client.on(
        "framereceived",
        inspect((data) => {
          if (data.startsWith("42")) {
            const [event, r] = JSON.parse(data.slice(2));
            need(event === events.state);
            if (inScope(r)) pushes.push(r);
            else need(!pushes.length);
          } else if (data.startsWith("43")) {
            const [, body] = /^43\d+(\[.*\])$/s.exec(data);
            const [reply] = JSON.parse(body);
            need(reply.ok === true);
            if (inScope(reply.room)) acks.push(reply.room);
          }
        }),
      );
    });
  }
  return {
    observe,
    pushes,
    acks,
    commands,
    check: (n, count) => {
      if (links !== n) throw new RecoveryFailure("连接次数不符");
      if (failed) throw new RecoveryFailure("业务帧格式或顺序不符");
      if (commands.length !== count) throw new RecoveryFailure("房主动作笔数不符");
    },
  };
}

async function locked(page, root, size) {
  await visible(root.locator(".m-bar").getByText(lockedText, { exact: true }));
  await visible(
    button(page.locator(".club.playing .club-bar"), "离开").and(page.locator("button:enabled")),
  );
  await visible(root.locator('.mj-pos-0 .v-seat-button[aria-label^="查看座位资料，1 号位，"]'));
  need((await root.locator(".m-hand button:enabled,.m-bar .moves,[data-missing]").count()) === 0);
  need((await root.locator(".m-hand button:disabled").count()) === size);
  need((await root.locator('.m-hand button[aria-pressed="true"]').count()) === 0);
  const seconds = Number.parseInt(await root.locator(".mj-dial time").innerText(), 10);
  need(seconds > 0);
  return seconds;
}

async function exercise({ page, guests, views, table, clean }, wire, rules, events, step) {
  const base = wire.pushes[0],
    initial = [base, ...views];
  const { roomId, gameId } = base,
    rows = table.changes,
    n = rows.length,
    start = rows.at(-1).event.at;
  const starts = guests.map((g) => g.pushes.length);
  const root = (stage) => page.locator(`.club.playing .m-sichuan[data-stage="${stage}"]`);
  const readGuests = () => Promise.all(guests.map((g) => g.send(sync)));
  const commands = [wire.commands, [], [], []];
  const receipts = [wire.acks, [], [], []];
  const sent = [],
    missing = [0];
  async function act(i, r, action) {
    const cmd = {
      type: "act",
      roomId,
      gameId,
      expectedVersion: r.stateVersion,
      actionId: randomUUID(),
      action,
    };
    commands[i].push(cmd);
    receipts[i].push(await guests[i - 1].send(cmd));
  }
  // 每席只按本人投影选牌。按钮索引对应原手牌次序，重复牌面不靠文字区分。
  const selected = (r) => {
    const own = view(r).mine.hand.concealed;
    const tiles = rules.defaultSwap(own);
    // 房主刻意避开托管首选的第一张。若丢锁后按默认规则换牌，揭晓时也会失败。
    if (r.self === 0) {
      const group = rules.suits
        .map((s) => own.filter((t) => rules.suit(t) === s && t !== tiles[0]))
        .find((g) => g.length >= 3);
      need(group);
      return group.slice(0, 3);
    }
    return own.filter((t) => tiles.includes(t));
  };
  step("房主换牌并等待私锁回执");
  const swap = root("exchange"),
    hand = swap.locator(".m-hand button");
  const size = view(base).mine.hand.concealed.length;
  sent[0] = selected(base);
  for (const t of sent[0]) await hand.nth(view(base).mine.hand.concealed.indexOf(t)).click();
  need((await swap.locator('.m-hand button[aria-pressed="true"]').count()) === 3);
  await button(swap, "确认换牌").click();
  const seconds = await locked(page, swap, size);
  wire.check(1, 1);
  need(wire.acks.length === 1 && same(stable(wire.acks[0]), privateLock(base, sent[0])));
  need(same(wire.commands[0].action, { kind: "swap", tiles: sent[0] }));
  need((await swap.locator(".m-exchange,.sc-note,[data-route]").count()) === 0);
  const prior = await readGuests();
  need(
    prior.every(
      (r, j) => same(stable(r), stable(views[j])) && guests[j].pushes.length === starts[j],
    ),
  );
  step("传输短断、自动同步与原席原锁");
  const verify = table.checkpoint();
  try {
    await page.context().setOffline(true);
    await visible(page.locator(".recovery [role=alert]").filter({ hasText: "稍后将尝试同步原局" }));
    need((await page.locator(".m-hand,.m-exchange").count()) === 0);
  } finally {
    await page.context().setOffline(false);
  }
  const resumed = await locked(page, swap, size);
  need(
    resumed <= seconds && (await swap.locator(".m-exchange,.sc-note,[data-route]").count()) === 0,
  );
  wire.check(2, 1);
  verify();
  need(rows.length === n + 3 && wire.acks.length === 2 && wire.pushes.length === 3);
  need(same(stable(wire.acks[1]), presence(wire.acks[0], 2)));
  const offlineAt = rows[n + 1].event.at;
  const online = await readGuests();
  for (const [j, r] of online.entries()) {
    need(same(stable(r), presence(views[j], 2)) && guests[j].pushes.length === starts[j] + 2);
  }
  step("旁席同窗锁牌及原截止统一换牌");
  for (const [j, r] of online.entries()) {
    sent[j + 1] = selected(r);
    await act(j + 1, r, { kind: "swap", tiles: sent[j + 1] });
    receipts[j + 1].push(r);
  }
  const declare = root("declare");
  await visible(declare.locator(".m-exchange summary"), 23000);
  const declarations = await readGuests();
  const direction = view(declarations[0]).direction;
  await visible(
    declare
      .locator(".sc-note")
      .filter({ hasText: ["", "换给下家", "对家互换", "换给上家"][direction] }),
  );
  step("定缺万私锁与四席公开定缺");
  await button(declare, "缺万").click();
  await button(declare, "确认缺万").click();
  await locked(page, declare, size);
  wire.check(2, 2);
  need(same(wire.commands[1].action, { kind: "missing", suit: 0 }));
  for (const [j, r] of declarations.entries()) {
    const m = view(r).mine;
    missing[j + 1] = rules.defaultMissing(m.hand.concealed);
    need(m.suits.includes(missing[j + 1]) && m.locked === null && view(r).missing === null);
    await act(j + 1, r, { kind: "missing", suit: missing[j + 1] });
  }
  const turn = root("turn");
  await visible(turn.locator(".mj-profile > small[data-missing]").nth(3), 14000);
  for (const [i, suit] of missing.entries()) {
    await visible(
      turn
        .locator(`.side-${i} .mj-profile > small[data-missing="${suit}"]`)
        .filter({ hasText: `缺${"万筒条"[suit]}` }),
    );
  }
  step("逐席连续推送、命令与房间落盘对账");
  const final = await readGuests();
  const pushes = [
    wire.pushes,
    ...guests.map((g, j) =>
      g.pushes.slice(starts[j]).map(({ name, args }) => {
        need(name === events.state && args.length === 1);
        return args[0];
      }),
    ),
  ];
  need(
    final.every(
      (r, j) =>
        same(stable(r), stable(pushes[j + 1][5])) &&
        same(stable(declarations[j]), stable(pushes[j + 1][3])),
    ),
  );
  checkTrace({ initial, pushes, acknowledgements: receipts, sent, missing, start, offlineAt });
  const history = rows.slice(n);
  need(
    history.map((r) => r.event.kind).join(" ") ===
      "act presence presence act act act boundary act act act act boundary",
  );
  need(history[6].event.at === start + 20000 && history[11].event.at === start + 30000);
  need(history.every((r) => r.event.gameId === gameId && r.record.id === roomId));
  const writes = history.filter((r) => r.event.kind === "act");
  for (const [k, row] of writes.entries()) {
    const seat = k % 4,
      seq = Math.floor(k / 4);
    const cmd = commands[seat][seq];
    need(cmd.roomId === roomId && cmd.gameId === gameId && cmd.expectedVersion === seq + 1);
    need(seat !== 0 || cmd.link === seq + 1);
    need(
      row.receipts.length === 1 &&
        row.receipts[0].actionId === cmd.actionId &&
        row.receipts[0].owner === table.accounts.get(table.plan.identities[seat].id).accountId,
    );
  }
  wire.check(2, 2);
  need(
    clean() &&
      guests.every((g) => g.socket.connected) &&
      (await page.locator(".club [role=alert]").count()) === 0,
  );
}

export async function checkSwapRecovery(host) {
  need(process.env.NODE_ENV === "test");
  const { checkHost, hostStep } = await import("../free-v2-01/check-host.mjs");
  const { site } = await import("../phase1/loopback.mjs");
  const { roomEvents } = await import("@odysseia/core/room");
  const wire = monitor(site, roomEvents);
  let stage = "单页宿主及专项钩子",
    done = false;
  try {
    const count = await checkHost(host, "m2", {
      observe: wire.observe,
      async play(ctx) {
        try {
          stage = "确认房主首帧";
          wire.check(1, 0);
          need(wire.pushes.length === 1);
          await exercise(ctx, wire, host.installed.m2.sichuanRules, roomEvents, (s) => {
            stage = s;
          });
          done = true;
        } catch (error) {
          if (error instanceof RecoveryFailure) stage = error.message;
          throw error;
        }
      },
    });
    need(done && count === 4);
  } catch (error) {
    throw new RecoveryFailure(stage === "单页宿主及专项钩子" ? (hostStep(error) ?? stage) : stage);
  }
}

class RecoveryFailure extends Error {}
if (import.meta.main) {
  if (process.env.NODE_ENV !== "test" || process.argv.length !== 2) {
    console.error("仅限 NODE_ENV=test 的本机隔离子进程无参执行");
    process.exitCode = 2;
  } else {
    try {
      const { withFreeWeb } = await import("../free-v2-00/web.mjs");
      const { withFour } = await import("../free-v2-01/fixture-four.mjs");
      const { roomUpgrade } = await import("../y03/socket-proxy.mjs");
      await withFreeWeb("four", (loopback) =>
        withFour(checkSwapRecovery, { loopback, roomUpgrade }),
      );
      console.log(
        "四川麻将单页与三受邀席通过，换牌私锁后自动重入，原截止揭晓及定缺通过，房主两笔动作无重发",
      );
    } catch (error) {
      console.error(
        "四川麻将短断未通过",
        error instanceof RecoveryFailure ? error.message : "隔离装配",
      );
      process.exitCode = 1;
    }
  }
}

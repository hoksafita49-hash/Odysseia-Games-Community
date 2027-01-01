import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { webPaths as path } from "@odysseia/core";
import { purgeExpiredAuth } from "@odysseia/database";
import { authorize, fixture } from "./b-fixture.mjs";
import { site } from "./loopback.mjs";

const lab = await fixture({ offset: 10000 });
const { state, db, bridge, store, client, advance } = lab;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const cookie = async (user) =>
  (await user.ctx.cookies(site)).find((c) => c.name === "od_session")?.value;
const status = async (user) => (await user.session()).status();
const revoked = () => new Response(null, { status: 401 });
const checks = [];
const check = (name, run) => checks.push({ name, run });
async function snapshot(user) {
  const ids = await db.query("SELECT id FROM account WHERE discord_id=$1", [user.id]);
  assert.equal(ids.rowCount, 1);
  const id = ids.rows[0].id;
  const rows = await db.query("SELECT current_hash FROM web_session WHERE account_id=$1", [id]);
  let active = 0;
  for (const row of rows.rows)
    if (row.current_hash && (await store.read(row.current_hash))) active++;
  return { id, active };
}
async function login() {
  const user = await client();
  await user.login();
  const value = await cookie(user);
  assert.ok(value);
  const { id, active } = await snapshot(user);
  assert.equal(active, 1);
  return { user, value, id };
}
async function rejectOld(value) {
  const input = { cookie: value, requestId: "qa" };
  const before = state.calls.length;
  await oldHttp(value);
  assert.equal(await store.read(digest(value)), null);
  assert.equal((await bridge.inspect(input)).decision.ok, false);
  assert.equal((await bridge.rotate(input)).decision.ok, false);
  assert.equal((await bridge.originalSeat(input)).decision.ok, false);
  assert.equal(state.calls.length, before);
}
async function revoke({ user, value }) {
  const start = state.calls.length;
  state.respond = revoked;
  try {
    assert.equal(await status(user), 401);
  } finally {
    state.respond = null;
  }
  assert.deepEqual(
    state.calls.slice(start).map((c) => c.index),
    [0],
  );
  assert.ok((await cookie(user)) === value);
  assert.equal(await status(user), 401);
  assert.equal(state.calls.length, start + 1);
  await rejectOld(value);
  assert.equal((await snapshot(user)).active, 0);
  advance(1500);
}
async function valid({ user, value, id }) {
  const next = await cookie(user);
  assert.ok(next && next !== value);
  assert.equal(await status(user), 200);
  const record = await store.read(digest(next));
  assert.ok(record?.accountId === id);
  assert.deepEqual(await snapshot(user), { id, active: 1 });
  await rejectOld(value);
}
check("原上下文首次重登", async () => {
  const sample = await login(),
    { user, value } = sample;
  await revoke(sample);
  const page = await user.ctx.newPage();
  await page.goto(site);
  const heading = (name) => page.getByRole("heading", { name, exact: true }).waitFor();
  await heading("登录已过期");
  assert.ok((await cookie(user)) === value);
  let attemptCount = 0,
    accepted = 0;
  state.onIssue = (input, result) => {
    if (input.previousHash === digest(value)) attemptCount++;
    if (typeof result === "object") accepted++;
  };
  const before = state.calls.length,
    grants = state.exchanges;
  await page.getByRole("button", { name: "重新登录", exact: true }).tap();
  await page.waitForURL(`${authorize}**`);
  const read = page.waitForResponse((r) => r.url() === site + path.session);
  const response = await page.goto(user.callback(page.url()));
  const first = (await read).status();
  assert.equal((await response.request().redirectedFrom().response()).status(), 303);
  assert.equal(page.url(), `${site}/`);
  await heading(first === 200 ? "已登录" : "登录已过期");
  const { active } = await snapshot(user);
  console.log(
    "B4 原上下文 首次本人/换码/读取/有效会话/旧值保留",
    first,
    state.exchanges - grants,
    state.calls.length - before,
    active,
    Number((await cookie(user)) === value),
  );
  console.log("B4 原上下文 带原摘要尝试/签发", attemptCount, accepted);
  assert.equal(first, 200);
  assert.deepEqual([attemptCount, accepted], [1, 1]);
  assert.equal(state.exchanges - grants, 1);
  assert.equal(user.views(), 1);
  assert.deepEqual(
    state.calls.slice(before).map((c) => c.index),
    [0, 1, 2, 0, 1, 2],
  );
  await valid(sample);
});
check("新上下文同户对照", async () => {
  const sample = await login();
  await revoke(sample);
  const fresh = await client(sample.user.id);
  await fresh.login();
  await valid({ ...sample, user: fresh });
  assert.equal(await status(sample.user), 401);
});

// 隔离旧值的 HTTP 读取，绝不清除或覆盖原上下文的 Cookie。
async function oldHttp(value) {
  const response = await fetch(lab.target + path.session, {
    headers: { cookie: `od_session=${value}` },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, "SESSION_EXPIRED");
}
async function callback(finish) {
  const reply = await finish();
  assert.equal(reply.status(), 303);
  assert.equal(reply.headers().location, `${site}/`);
  return reply
    .headersArray()
    .some((h) => h.name.toLowerCase() === "set-cookie" && /^od_session=[\w-]{43};/.test(h.value));
}
async function denied(sample, finish) {
  const { user, value } = sample;
  assert.equal(await callback(finish), false);
  assert.ok((await cookie(user)) === value);
  assert.equal(await status(user), 401);
  assert.equal((await snapshot(user)).active, 0);
}
async function marker(sample) {
  const result = await db.query(
    `SELECT (to_jsonb(s)->>'upstream_revoked_order') AS sequence,
 COALESCE(length(payload_box),0)=0 AS empty FROM web_session s WHERE account_id=$1 AND current_hash=$2`,
    [sample.id, digest(sample.value)],
  );
  assert.equal(result.rowCount, 1);
  assert.match(result.rows[0].sequence, /^[1-9]\d*$/);
  assert.ok(result.rows[0].empty);
  return result.rows[0].sequence;
}
async function recovered(sample) {
  const { user } = sample;
  const finish = await user.prepare();
  assert.equal(await callback(finish), true);
  await valid(sample);
  return finish;
}
check("撤权记录到期清理", async () => {
  const s = await login();
  await revoke(s);
  await marker(s);
  // 仅让本次失效记录在数据库中提前到期，Cookie 仍在，正常样本保持有效。
  const other = await login();
  const changed = await db.query(
    "UPDATE web_session SET idle_until=clock_timestamp()-interval '1 second' WHERE account_id=$1 AND current_hash=$2",
    [s.id, digest(s.value)],
  );
  assert.equal(changed.rowCount, 1);
  await purgeExpiredAuth(db);
  assert.equal(
    (await db.query("SELECT id FROM web_session WHERE account_id=$1", [s.id])).rowCount,
    0,
  );
  assert.equal(
    (await db.query("SELECT digest FROM web_session_key WHERE digest=$1", [digest(s.value)]))
      .rowCount,
    0,
  );
  assert.equal(await status(other.user), 200);
  await oldHttp(s.value);
});
check("升级前已删链", async () => {
  const s = await login();
  await revoke(s);
  await db.query("DELETE FROM web_session WHERE account_id=$1 AND current_hash=$2", [
    s.id,
    digest(s.value),
  ]);
  assert.equal(
    (await db.query("SELECT id FROM web_session WHERE account_id=$1", [s.id])).rowCount,
    0,
  );
  await denied(s, await s.user.prepare());
  console.log("B4 无链旧值仍在 首次安全拒绝 401");
  // 签名时钟超过会话闲置期限后再发起新事务。浏览器仍实际携带原值。
  advance(31 * 60000);
  assert.ok((await cookie(s.user)) === s.value);
  await recovered(s);
  console.log("B4 无链签名到期后新事务 200");
});
check("重登一次性与旧摘要注销", async () => {
  const s = await login();
  await revoke(s);
  const finish = await recovered(s);
  const exchanges = state.exchanges;
  assert.equal(await callback(finish), false);
  assert.equal(state.exchanges, exchanges);
  await valid(s);
  await bridge.logout({ cookie: s.value, requestId: "qa" });
  assert.equal(await status(s.user), 401);
  assert.equal((await snapshot(s.user)).active, 0);
});
for (const mode of ["换户", "撤组", "封禁", "授权版本变化"]) {
  check(mode, async () => {
    const s = await login(),
      other = await login();
    await revoke(s);
    if (mode === "撤组") state.revoked = true;
    if (mode === "封禁" || mode === "授权版本变化") await s.user.ban();
    if (mode === "授权版本变化")
      await db.query("UPDATE account SET banned_until=NULL WHERE id=$1", [s.id]);
    const attempt = await s.user.prepare(mode === "换户" ? other.user.id : s.user.id);
    const n = state.calls.length;
    await denied(s, attempt);
    assert.deepEqual(
      state.calls.slice(n).map((c) => c.index),
      mode === "封禁" ? [0] : [0, 1, 2],
    );
    state.revoked = false;
    assert.equal(await status(other.user), 200);
    assert.deepEqual(await snapshot(other.user), { id: other.id, active: 1 });
    if (mode === "换户" || mode === "撤组") await recovered(s);
  });
}
// 先确定请求已经到达指定边界，再放行竞争动作。任一断言失败仍释放阻塞。
async function hold(register, start, work, size = 1) {
  const ready = Promise.withResolvers(),
    release = Promise.withResolvers();
  let arrived = 0;
  register(async () => {
    if (++arrived === size) ready.resolve();
    if (arrived <= size) await release.promise;
  });
  const pending = start();
  const timer = setTimeout(() => ready.reject(Error("等待并发请求超时")), 5000);
  try {
    await ready.promise;
    await work();
  } finally {
    clearTimeout(timer);
    release.resolve();
    await Promise.allSettled([pending]);
  }
  return pending;
}
check("两笔重登争用同一前序", async () => {
  const s = await login();
  await revoke(s);
  const finishes = await Promise.all([s.user.prepare(), s.user.prepare()]);
  const result = await hold(
    (wait) => {
      state.respond = (_id, index) => (index === 0 ? wait() : null);
    },
    () => Promise.all(finishes.map(callback)),
    async () => {},
    2,
  );
  console.log("B4 并发重登 新授权/签发", state.exchanges - 1, result.filter(Boolean).length);
  assert.equal(state.exchanges, 3);
  assert.equal(result.filter(Boolean).length, 1);
  await valid(s);
});
check("注销先于重登落库", async () => {
  const s = await login();
  await revoke(s);
  const finish = await s.user.prepare();
  const issued = await hold(
    (wait) => {
      state.respond = () => wait();
    },
    () => callback(finish),
    async () => {
      assert.equal((await s.user.logout()).status(), 200);
    },
  );
  assert.equal(issued, false);
  assert.equal(await status(s.user), 401);
  assert.equal((await snapshot(s.user)).active, 0);
});
check("迟到的旧401不清后继", async () => {
  const s = await login();
  state.respond = revoked;
  const late = await hold(
    (wait) => {
      state.onSession = (code) => (code === 401 ? wait() : null);
    },
    () => status(s.user),
    async () => {
      state.respond = null;
      advance(1500);
      await recovered(s);
    },
  );
  assert.equal(late, 401);
  await valid(s);
});
for (const mode of ["轮换", "重新授权", "注销"]) {
  check(`${mode}先于迟到撤权`, async () => {
    const s = await login();
    let first = true;
    const reply = await hold(
      (wait) => {
        state.respond = async () => {
          if (!first) return;
          first = false;
          await wait();
          return revoked();
        };
      },
      () => bridge.originalSeat({ cookie: s.value, requestId: "qa" }),
      async () => {
        if (mode === "轮换") {
          advance(16 * 60000);
          assert.equal(await status(s.user), 200);
          assert.ok((await cookie(s.user)) !== s.value);
        } else if (mode === "重新授权") {
          assert.equal(await callback(await s.user.prepare()), true);
        } else assert.equal((await s.user.logout()).status(), 200);
      },
    );
    assert.equal(reply.decision.ok, false);
    if (mode === "重新授权") await valid(s);
    else {
      if (mode === "轮换") await marker({ ...s, value: await cookie(s.user) });
      assert.equal(await status(s.user), 401);
      assert.equal((await snapshot(s.user)).active, 0);
    }
  });
}
check("存储顺序、同户重签和密文清除", async () => {
  const s = await login();
  const late = await s.user.prepare();
  await revoke(s);
  const order = await marker(s);
  const consumed = [],
    issued = [];
  state.onConsumed = (tx) => consumed.push(tx?.authorizationOrder);
  state.onIssue = (input, result) =>
    issued.push({
      order: input.authorizationOrder,
      previous: input.previousHash === digest(s.value),
      ok: typeof result === "object",
    });
  await denied(s, late);
  assert.equal(await marker(s), order);
  await recovered(s);
  assert.ok(consumed.length === 2 && consumed.every((n) => /^[1-9]\d*$/.test(n)));
  assert.ok(BigInt(consumed[0]) < BigInt(order) && BigInt(order) < BigInt(consumed[1]));
  assert.deepEqual(issued, [
    { order: consumed[0], previous: true, ok: false },
    { order: consumed[1], previous: true, ok: true },
  ]);
});
check("无效前序不创建新户", async () => {
  const s = await login(),
    other = await client();
  await revoke(s);
  const grants = state.exchanges;
  await denied(s, await s.user.prepare(other.id));
  assert.equal(state.exchanges, grants + 1);
  assert.equal(
    (await db.query("SELECT id FROM account WHERE discord_id=$1", [other.id])).rowCount,
    0,
  );
});
check("重登回调并发重放", async () => {
  const s = await login();
  await revoke(s);
  const finish = await s.user.prepare();
  const responses = await Promise.all([callback(finish), callback(finish)]);
  assert.equal(state.exchanges, 2);
  assert.equal(responses.filter(Boolean).length, 1);
  await valid(s);
});
let failed = 0;
try {
  for (const { name, run } of checks) {
    try {
      await run();
      console.log("B4", name, "通过");
    } catch (error) {
      failed++;
      console.log(
        "B4",
        name,
        "失败",
        error.stack?.match(/(?:b4|b-fixture)\.mjs:\d+:\d+/g)?.join(" ") ?? "无行号",
      );
    } finally {
      await lab.reset();
    }
  }
} finally {
  await lab.close();
}
console.log("B4 运行/失败", checks.length, failed);
if (failed) process.exitCode = 1;
else console.log("B4 专项通过");

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { d1, harness, slots } from "./check-support.mjs";

const setup = () => harness({ game: "d1", count: 3 }, d1);
const create = (api, p) =>
  api.command(
    p,
    { type: "create", game: "d1", mode: "free", preset: "standard", actionId: randomUUID() },
    () => true,
  );
function hold(h, kind) {
  const saved = h.db.save,
    entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  h.db.save = async (change) => {
    if (change.event.kind === kind) {
      entered.resolve();
      await release.promise;
    }
    await saved(change);
  };
  return { entered: entered.promise, release: release.resolve };
}
for (const kind of ["create", "join"])
  for (const online of [false, true]) {
    test(kind + " 保存途中掉线，最终在线=" + online, async () => {
      const h = setup(),
        api = await h.open(),
        [host, p] = slots(2);
      const origin = await create(api, host);
      const digest = createHash("sha256").update(origin.room.locator).digest("hex");
      const gate = hold(h, kind);
      const saving = kind === "create" ? create(api, p) : api.joinDigest(p, digest);
      await gate.entered;
      h.set(30);
      const lost = api.presence(p.id, false);
      h.set(60);
      const back = online ? api.presence(p.id, true) : null;
      gate.release();
      await Promise.all([saving, lost, back]);
      const me = api.view(p.id).members.find((m) => m.seat === api.view(p.id).self);
      assert.equal(me.online, online);
      assert.equal(me.reconnectUntil, online ? null : kind === "create" ? 120030 : 60000);
      await api.pause();
    });
  }
test("慢房写入未完成时下一次轮询能释放健康房", async () => {
  const h = setup(),
    api = await h.open(),
    [slow, fast] = slots(2);
  await create(api, slow);
  await create(api, fast);
  await api.presence(slow.id, false);
  h.set(10);
  await api.presence(fast.id, false);
  const saved = h.db.save,
    entered = Promise.withResolvers(),
    release = Promise.withResolvers(),
    finished = Promise.withResolvers();
  const slowId = api.view(slow.id).roomId;
  h.db.save = async (change) => {
    if (change.record.id === slowId) {
      entered.resolve();
      await release.promise;
    }
    await saved(change);
    if (change.record.id !== slowId) finished.resolve();
  };
  let running = false;
  const poll = () => {
    if (api.schedulePulse) return api.schedulePulse(assert.fail);
    if (!running) {
      running = true;
      void api.pulse().finally(() => {
        running = false;
      });
    }
  };
  h.set(120000);
  poll();
  await entered.promise;
  h.set(120010);
  const timer = setInterval(poll, 5);
  const limit = setTimeout(() => finished.reject(Error("健康房被慢房阻塞")), 250);
  try {
    await finished.promise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(api.view(fast.id), null);
  } finally {
    clearInterval(timer);
    clearTimeout(limit);
    release.resolve();
    await api.pause();
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { launchPort } from "./launch-port.mjs";
import { launchRooms } from "./launch-rooms.mjs";

registerHooks({
  resolve(s, ctx, next) {
    if (s.startsWith(".") && s.endsWith(".js") && ctx.parentURL.endsWith(".ts"))
      return { url: new URL(s.slice(0, -3) + ".ts", ctx.parentURL).href, shortCircuit: true };
    return next(s, ctx);
  },
  load(u, c, next) {
    if (u.endsWith(".ts"))
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(new URL(u), "utf8")),
      };
    return next(u, c);
  },
});
// Web 不作为测试工作区的运行时依赖。由 Web 包内测试入口提供同一份投影与动作校验。
const webTests = createRequire(new URL("../../apps/web/package.json", import.meta.url));
export const { web, frame } = webTests("./test/free-room-api.mjs");
export * as d1 from "@odysseia/doudizhu";
export * as mj from "@odysseia/mahjong";
export const slots = (n) =>
  Array.from({ length: n }, (_, seat) => ({
    seat,
    id: randomUUID(),
    ready: false,
    until: null,
    displayName: "合成席" + seat,
  }));
export function harness(plan, installed) {
  const { game, count } = plan;
  const port = launchPort(plan, installed);
  let at = 0;
  const rows = new Map(),
    receipts = new Map();
  const db = {
    load: async () => structuredClone([...rows.values()]),
    receipt: async (owner, id) => receipts.get(owner + id) ?? null,
    async save(change) {
      const { record, members } = change;
      assert.equal(record.revision, (rows.get(record.id)?.revision ?? 0) + 1);
      const saved = JSON.parse(JSON.stringify(record));
      if (members.length) rows.set(record.id, saved);
      else rows.delete(record.id);
      for (const item of change.receipts) receipts.set(item.owner + item.actionId, item.digest);
    },
  };
  const open = async () => {
    const instance = launchRooms(plan, port)(
      db,
      () => at,
      async () => true,
    );
    await instance.start();
    return instance;
  };
  const other = slots(1)[0];
  return {
    open,
    rows,
    other,
    db,
    set(t) {
      at = t;
    },
    async peer(service) {
      const c = { type: "create", game, mode: "free", preset: "standard", actionId: randomUUID() };
      const result = await service.command(other, c, () => true);
      assert(result.ok && result.room.phase === "waiting");
    },
    async sync(service) {
      const result = await service.command(other, { type: "sync" }, () => true);
      assert(result.ok && result.room.phase === "waiting");
    },
    seed(state, time) {
      const id = randomUUID(),
        members = slots(count);
      const snapshot = {
        format: "free-v2/" + game,
        id,
        gameId: port.id(state),
        pause: time,
        at: time,
        offset: 0,
        held: [],
        publicRevision: 1,
        revision: 1,
        readyEpoch: 1,
        epoch: 1,
        host: 0,
        locator: "unused",
        members,
        snapshot: port.snapshot(state),
      };
      rows.set(id, { id, revision: 1, snapshot });
      at = time;
      return snapshot;
    },
  };
}

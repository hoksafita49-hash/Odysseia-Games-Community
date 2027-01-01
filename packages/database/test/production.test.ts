import { randomBytes } from "node:crypto";
import type { Pool, PoolConfig } from "pg";
import { expect, it } from "vitest";
import {
  checkFixturePartySchema,
  checkPartySchema,
  fixturePartyDbConfig,
  migrateFixtureParty,
  migrateParty,
  partyDbConfig,
} from "../src/party.js";

const password = () => randomBytes(24).toString("hex");
const production = {
  database: "odysseia_production",
  username: "odysseia",
  login: "odysseia",
  schema: "public",
  version: 180000,
};
const temporary = { ...production, database: "odysseia_party_test" };

function fake(identity: unknown) {
  const calls: string[] = [];
  const client = {
    async query(sql: string) {
      calls.push(sql);
      if (sql.includes("current_database()")) return { rows: identity ? [identity] : [] };
      if (sql.includes("schema_migration")) throw Error("进入迁移历史检查");
      return { rows: [] };
    },
    release() {
      calls.push("release");
    },
  };
  return {
    calls,
    pool: { query: client.query, connect: async () => client } as unknown as Pool,
    client: client as unknown as Parameters<NonNullable<PoolConfig["onConnect"]>>[0],
  };
}

it("六款固定正式库和回环端口，所有新连接都核库名、账号、默认模式和 PG 主版本", async () => {
  const config = partyDbConfig(password());
  expect(config).toMatchObject({
    host: "127.0.0.1",
    port: 55581,
    database: production.database,
    user: "odysseia",
    options: "-c search_path=public",
  });
  expect(config.connectionString).toBeUndefined();
  const guard = config.onConnect;
  if (!guard) throw Error("缺少新连接检查");
  const ok = fake(production);
  await guard(ok.client);
  expect(ok.calls).toHaveLength(1);
  expect(ok.calls[0]).not.toContain("pg_catalog.pg_database");
  await expect(checkPartySchema(ok.pool)).rejects.toThrow("迁移历史检查");
  for (const bad of [
    temporary,
    { ...production, username: "other" },
    { ...production, login: "other" },
    { ...production, schema: "private" },
    { ...production, version: 179999 },
    { ...production, version: 190000 },
    { ...production, version: "180000" },
    null,
  ]) {
    const other = fake(bad);
    await expect(guard(other.client)).rejects.toThrow("数据库");
    await expect(checkPartySchema(other.pool)).rejects.toThrow("数据库");
    expect(other.calls.every((sql) => sql.includes("current_database()"))).toBe(true);
  }
});

it("正式函数只接单一输入，不能由调用方传入环境、连接串或额外选项", async () => {
  for (const value of ["", "a".repeat(47), "b".repeat(49), "postgres://localhost/other", null])
    expect(() => partyDbConfig(value as string)).toThrow();
  const { pool, calls } = fake(production);
  for (const extra of ["trial", "production", { port: 55561 }, undefined]) {
    expect(() => Reflect.apply(partyDbConfig, null, [password(), extra])).toThrow();
    await expect(Reflect.apply(checkPartySchema, null, [pool, extra])).rejects.toThrow();
    await expect(Reflect.apply(migrateParty, null, [pool, extra])).rejects.toThrow();
  }
  expect(calls).toEqual([]);
});

it("隔离合成入口只认临时库，两种误接均在迁移锁和读写前拒绝并释放", async () => {
  const config = fixturePartyDbConfig(password());
  expect(config).toMatchObject({ host: "127.0.0.1", port: 55561, database: temporary.database });
  const guard = config.onConnect;
  if (!guard) throw Error("缺少临时库新连接检查");
  const live = fake(production);
  const fixture = fake(temporary);
  await guard(fixture.client);
  await expect(guard(live.client)).rejects.toThrow("数据库");
  await expect(checkFixturePartySchema(live.pool)).rejects.toThrow("数据库");
  await expect(migrateFixtureParty(live.pool)).rejects.toThrow("数据库");
  await expect(migrateParty(fixture.pool)).rejects.toThrow("数据库");
  for (const { calls } of [fixture, live]) {
    expect(calls.slice(-2)).toEqual(["ROLLBACK", "release"]);
    expect(
      calls.some((q) => /advisory|schema_migration|INSERT|ALTER|UPDATE|CREATE|COMMIT/i.test(q)),
    ).toBe(false);
  }
});

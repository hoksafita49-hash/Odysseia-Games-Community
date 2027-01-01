import { expect, it } from "vitest";
import { dbConfig } from "../src/index.js";

it("本机测试隔离到固定库和端口，不能接受生产连接串", () => {
  const env = { NODE_ENV: "test", LOCAL_PG_PASSWORD: "a".repeat(48) };
  expect(dbConfig(env)).toMatchObject({
    host: "127.0.0.1",
    port: 55433,
    database: "odysseia_test",
  });
  const rejected = "postgres://outside.invalid/db";
  expect(() => dbConfig({ ...env, DATABASE_URL: rejected })).toThrow();
  expect(() => dbConfig({ ...env, NODE_ENV: "production" })).toThrow();
  expect(() => dbConfig({ ...env, LOCAL_PG_PASSWORD: "" })).toThrow();
});

import { randomBytes } from "node:crypto";
import { webPaths } from "@odysseia/core";
import type { WebAuthBridge } from "@odysseia/core/server";
import { checkSchema, migrate, openPool } from "@odysseia/database";
import { createClient } from "@redis/client";
import { expect, it } from "vitest";
import { buildServer, connectServices } from "../src/index.js";
import { isolatedConfig } from "./isolated-config.js";

it("真实 PostgreSQL 迁移后与 Redis 同时就绪，重复探测并关闭", async ({ onTestFinished }) => {
  const config = await isolatedConfig(onTestFinished);
  const db = openPool(config.database);
  try {
    await migrate(db);
    await checkSchema(db);
  } finally {
    await db.end();
  }
  const services = connectServices(config);
  const app = buildServer(config, services);
  try {
    expect(services.auth).toBeDefined();
    const url = await app.listen({ port: 0, host: "127.0.0.1" });
    for (const res of await Promise.all([fetch(`${url}/ready`), fetch(`${url}/ready`)])) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ready" });
    }
    const start = await fetch(new URL("/api/v1/auth/bootstrap", url), {
      method: "POST",
      headers: { origin: config.origin },
    });
    expect(start.status).toBe(200);
    const pre = start.headers.get("set-cookie")?.split(";")[0];
    const { csrfToken } = (await start.json()) as { csrfToken: string };
    if (!pre || !csrfToken) throw Error("未签发预会话");
    const headers = {
      origin: config.origin,
      "x-csrf-token": csrfToken,
      cookie: pre,
      "content-type": "application/json",
    };
    const located = await fetch(new URL("/api/v1/invitations/locate", url), {
      method: "POST",
      headers,
      body: JSON.stringify({ version: 1, locator: "x".repeat(43) }),
    });
    expect(located.status).toBe(200);
    const { invitationRef } = (await located.json()) as { invitationRef: string };
    expect(invitationRef).toMatch(/^[\w-]{43}$/);
    const begin = await fetch(new URL("/api/v1/auth/discord/begin", url), {
      method: "POST",
      headers: { ...headers, "x-invitation-ref": invitationRef },
      body: JSON.stringify({ version: 1, destination: "invite" }),
    });
    // 能取回真实 Redis 引用，但未接适配器仍不能登录。
    expect(begin.status).toBe(503);
    expect(await begin.json()).toMatchObject({ error: { code: "AUTH_UNAVAILABLE" } });
  } finally {
    await app.close();
  }
}, 20000);

it("真实 Redis 只允许同预会话原子命中一次，错绑、撤权、重放和受控过期不产生权限", async ({
  onTestFinished,
}) => {
  const config = await isolatedConfig(onTestFinished);
  const db = openPool(config.database);
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
  const services = connectServices(config);
  const store = services.invitations;
  if (!store) throw Error("缺少定位存储");
  const redis = createClient({
    socket: { host: config.redis.host, port: config.redis.port, reconnectStrategy: false },
    password: config.redis.password,
  });
  const random = () => randomBytes(32).toString("base64url");
  const session = random();
  const unused = async (): Promise<never> => {
    throw Error("不允许第二次核验");
  };
  let authorized = true,
    reads = 0,
    hits = 0,
    attempts = 0,
    key = "";
  const bridge: WebAuthBridge = {
    kind: "fixture",
    begin: unused,
    finish: unused,
    complete: unused,
    session: unused,
    logout: unused,
    async inspect(input) {
      reads++;
      if (!authorized || input.cookie !== session)
        return { decision: { ok: false, code: "ROLE_REQUIRED" } };
      return {
        decision: {
          ok: true,
          target: "home",
          identity: {
            displayName: "测试",
            avatarUrl: null,
            discordId: "111",
            guildId: "222",
            roleIds: ["333"],
            policyVersion: 1,
          },
        },
      };
    },
  };
  const app = buildServer(
    config,
    {
      ...services,
      invitations: {
        ...store,
        async save(k, v) {
          key = k;
          await store.save(k, v);
        },
        async lookup() {
          throw Error("恢复不允许先查再删");
        },
        async consume(k) {
          attempts++;
          const value = await store.consume(k);
          if (value !== null) hits++;
          return value;
        },
      },
    },
    bridge,
  );
  try {
    await services.check();
    await redis.connect();
    const bootstrap = async () => {
      const r = await app.inject({
        method: "POST",
        url: webPaths.bootstrap,
        headers: { origin: config.origin },
      });
      const pre = r.cookies.find((c) => c.name === "od_pre");
      if (!pre) throw Error("缺少预会话");
      return {
        origin: config.origin,
        cookie: `od_pre=${pre.value}; od_session=${session}`,
        "x-csrf-token": String(r.json().csrfToken),
      };
    };
    const h = await bootstrap(),
      other = await bootstrap();
    const locate = async () => {
      const r = await app.inject({
        method: "POST",
        url: webPaths.locate,
        headers: h,
        payload: { version: 1, locator: random() },
      });
      expect(r.statusCode).toBe(200);
      return String(r.json().invitationRef);
    };
    const restore = async (ref: string, headers = h) => {
      const r = await app.inject({
        method: "POST",
        url: webPaths.restore,
        headers: { ...headers, "x-invitation-ref": ref },
      });
      expect(r.statusCode).toBe(403);
      expect(r.headers["retry-after"]).toBeUndefined();
      return r.json().error;
    };
    const ref = await locate();
    const denial = await restore(ref, other);
    expect(denial.code).toBe("ROOM_UNAVAILABLE");
    expect(hits).toBe(0);
    authorized = false;
    expect(await restore(ref)).toEqual(denial);
    expect(attempts).toBe(1);
    authorized = true;
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => restore(ref)));
    expect(concurrent).toEqual(Array(6).fill(denial));
    expect(hits).toBe(1);
    expect(await restore(ref)).toEqual(denial);
    expect(await restore(random())).toEqual(denial);
    const expired = await locate();
    // 仅操作本用例刚创建的键。明确施加过期，不从 GETDEL 空值倒推原因。
    expect(await redis.pExpireAt(`invite:${key}`, Date.now() - 1000)).toBe(1);
    expect(await restore(expired)).toEqual(denial);
    expect(hits).toBe(1);
    expect(reads).toBe(11);
    expect(attempts).toBe(10);
  } finally {
    if (redis.isOpen) redis.destroy();
    await app.close();
  }
}, 20000);

import cookie from "@fastify/cookie";
import { webPaths as api, version } from "@odysseia/core";
import type { DiscordIdentity, WebAuthBridge } from "@odysseia/core/server";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { readConfig } from "../src/config.js";
import { registerWeb } from "../src/web.js";

const first = "a".repeat(43);
const next = "b".repeat(43);
const rotated = "c".repeat(43);
const subject = "123456789012345678";

// 两标签共享浏览器 Cookie。查座后替换会话，保留同一预会话和邀请。
it.each(["换号", "同户续签", "漏带", "篡改", "换预会话", "无初始预会话"] as const)(
  "查空席后%s，消费和入席前必须核对最初的本人",
  async (mode) => {
    const app = Fastify();
    app.register(cookie);
    const config = readConfig({
      NODE_ENV: "test",
      LOCAL_PG_PASSWORD: "a".repeat(48),
      LOCAL_REDIS_PASSWORD: "b".repeat(48),
    });
    const pending = new Map<string, string>();
    const consume = vi.fn(async (key: string) => {
      const value = pending.get(key);
      pending.delete(key);
      return value ?? null;
    });
    const join = vi.fn(
      async (_digest: string, _cookie: string, _identity: DiscordIdentity) => true,
    );
    const identity: DiscordIdentity = {
      discordId: subject,
      displayName: "同名玩家",
      avatarUrl: null,
      guildId: null,
      roleIds: [],
      policyVersion: 1,
    };
    const unused = async (): Promise<never> => {
      throw Error("不应重新授权");
    };
    const adapter: WebAuthBridge = {
      kind: "fixture",
      begin: unused,
      complete: unused,
      finish: unused,
      logout: unused,
      session: unused,
      async inspect({ cookie }) {
        if (cookie !== first && cookie !== next)
          return { decision: { ok: false, code: "UNAUTHORIZED" } };
        const discordId = cookie === next && mode === "换号" ? "234567890123456789" : subject;
        return {
          decision: { ok: true, target: "invite", identity: { ...identity, discordId } },
          ...(cookie === next
            ? { cookie: { kind: "set" as const, value: rotated, expiresAt: Date.now() + 60000 } }
            : {}),
        };
      },
    };
    registerWeb(
      app,
      config,
      {
        async check() {},
        async close() {},
        invitations: {
          async save(k, v) {
            pending.set(k, v);
          },
          async lookup(k) {
            return pending.get(k) ?? null;
          },
          consume,
        },
      },
      adapter,
      join,
    );
    try {
      const origin = config.origin;
      const bootstrap = (pre: string) =>
        app.inject({ method: "POST", url: api.bootstrap, headers: { origin, cookie: pre } });
      const pre = (response: Awaited<ReturnType<typeof bootstrap>>) =>
        response.cookies.find((c) => c.name === "od_pre")?.value;
      const initial = mode === "无初始预会话" ? undefined : pre(await bootstrap(""));
      const read = await app.inject({
        url: api.session,
        headers: {
          cookie: initial ? `od_pre=${initial}; od_session=${first}` : `od_session=${first}`,
          "x-invitation-ref": "seat",
        },
      });
      expect(read.statusCode).toBe(200);
      expect(read.body).not.toContain(subject);
      const intent = read.json().invitationIntent;
      const boot = await bootstrap(
        mode === "换预会话" ? "" : `od_pre=${pre(read) ?? initial}; od_session=${next}`,
      );
      const headers = {
        origin,
        cookie: `od_pre=${pre(boot)}; od_session=${next}`,
        "x-csrf-token": boot.json().csrfToken,
      };
      const located = await app.inject({
        method: "POST",
        url: api.locate,
        headers,
        payload: { version, locator: "L".repeat(43) },
      });
      const ref = located.json().invitationRef;
      const proof = mode === "篡改" ? "t".repeat(43) : mode === "漏带" ? undefined : intent;
      const result = await app.inject({
        method: "POST",
        url: api.restore,
        headers: { ...headers, "x-invitation-ref": proof ? `${ref}.${proof}` : ref },
      });
      if (mode === "同户续签" || mode === "无初始预会话") {
        expect(result.statusCode).toBe(200);
        expect(consume).toHaveBeenCalledOnce();
        expect(join).toHaveBeenCalledExactlyOnceWith(expect.any(String), rotated, identity);
      } else {
        expect([
          result.statusCode,
          consume.mock.calls.length,
          join.mock.calls.length,
          pending.size,
        ]).toEqual([403, 0, 0, 1]);
        expect(result.json().error.code).toBe("ROOM_UNAVAILABLE");
      }
      expect(intent).toMatch(/^[\w-]{43}$/);
    } finally {
      await app.close();
    }
  },
);

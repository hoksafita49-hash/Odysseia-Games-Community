// 仅供独占临时专库的进程内验证。没有启动脚本、HTTP 选人接口或对外认证请求。
import { randomBytes, randomInt } from "node:crypto";
import { createWebOAuth } from "@odysseia/auth";
import { version, webPaths } from "@odysseia/core";
import type { WebAuthBridge } from "@odysseia/core/server";
import type { FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import { buildSevenServer } from "./four.js";
import { type FriendEntry, friendEntry, type PrivateDirectory } from "./friend-entry.js";
import { assertTemporary, connectServices, localSevenConfig, type Services } from "./services.js";

const guildId = "100000000000007001";
const channelId = "100000000000007002";
const roleId = "100000000000007003";
const active = new WeakMap<Config, { services: Services; adapter: WebAuthBridge }>();
// 外层仍需持有跨进程独占权。同一控制器内必须先等旧房间停点、关库成功再恢复。
let inUse = false;
type Credentials = Parameters<typeof localSevenConfig>[0];
type Login = { cookies: Record<string, string>; csrfToken: string; invitationIntent: string };
type Command = Record<string, unknown> & { op: string; target?: number; targets?: number[] };
type Fixture = {
  actor(player: number): string;
  login(player: number): Promise<Login>;
  request(player: number, input: Command): ReturnType<FriendEntry["request"]>;
  restore(login: Login, link: string): Promise<boolean>;
  requests(): number;
};

export function verifyLocalSeven(config: Config, services: Services, adapter: WebAuthBridge) {
  assertTemporary();
  const binding = active.get(config);
  return (
    !!binding &&
    binding.services === services &&
    binding.adapter === adapter &&
    config.mode === "test" &&
    config.oauth.mode === "isolated" &&
    adapter.kind === "fixture" &&
    services.catalog === "seven" &&
    !!services.auth &&
    !!services.rooms &&
    !!services.sessionChecks &&
    !!services.invitations &&
    !!services.discord
  );
}

function actor(player: number) {
  if (!Number.isSafeInteger(player) || player < 0 || player >= 32) throw Error("合成玩家编号无效");
  return String(100000000000008000n + BigInt(player));
}

// 只处理当前宿主签发的一次性合成码。授权协议由原认证包执行，其他路径没有网络回退。
function identity(config: Config, store: NonNullable<Services["auth"]>) {
  const codes = new Map<string, number>();
  const grants = new Map<string, number>();
  let calls = 0;
  const adapter = createWebOAuth({
    kind: "fixture",
    key: randomBytes(32),
    store,
    config: {
      clientId: config.oauth.clientId,
      redirectUri: config.oauth.redirectUri,
      appOrigin: config.origin,
      loopback: true,
      rules: [{ guildId, roleIds: [roleId] }],
      policyVersion: 1,
    },
    async transport(url, options) {
      assertTemporary();
      calls++;
      const api = "https://discord.com/api";
      if (url === `${api}/oauth2/token` && options.body instanceof URLSearchParams) {
        const code = options.body.get("code") ?? "";
        const player = codes.get(code);
        if (player === undefined) return Response.json({ error: "invalid_grant" }, { status: 400 });
        codes.delete(code);
        const access = randomBytes(32).toString("base64url");
        grants.set(`Bearer ${access}`, player);
        return Response.json({
          access_token: access,
          token_type: "Bearer",
          expires_in: 7200,
          scope: "identify guilds.members.read",
        });
      }
      const player = grants.get(new Headers(options.headers).get("authorization") ?? "");
      if (player !== undefined) {
        const id = actor(player);
        if (url === `${api}/v10/users/@me`)
          return Response.json({ id, username: `合成玩家${player + 1}` });
        if (url === `${api}/v10/users/@me/guilds/${guildId}/member`)
          return Response.json({ user: { id }, roles: [roleId] });
      }
      throw Error("合成认证路径无效");
    },
  });
  return { adapter, codes, requests: () => calls };
}

function localUsers(app: FastifyInstance, config: Config, codes: Map<string, number>) {
  const origin = config.origin;
  async function login(player: number): Promise<Login> {
    assertTemporary();
    actor(player);
    const cookies: Record<string, string> = {};
    function collect(response: { cookies: { name: string; value: string }[] }) {
      for (const { name, value } of response.cookies)
        if (name === "od_pre" || name === "od_session") cookies[name] = value;
    }
    const init = await app.inject({ method: "POST", url: webPaths.bootstrap, headers: { origin } });
    collect(init);
    const { csrfToken } = init.json();
    const begin = await app.inject({
      method: "POST",
      url: webPaths.begin,
      cookies,
      headers: { origin, "x-csrf-token": csrfToken },
      payload: { version, destination: "home" },
    });
    if (begin.statusCode !== 200) throw Error("合成登录发起失败");
    const target = new URL(begin.json().authorizationUrl);
    if (
      target.origin + target.pathname !== config.oauth.redirectUri ||
      !target.searchParams.has("state")
    )
      throw Error("合成回调不在本机");
    const code = randomBytes(32).toString("base64url");
    codes.set(code, player);
    try {
      target.searchParams.set("code", code);
      target.searchParams.set("iss", "https://discord.com");
      const callback = await app.inject({
        method: "GET",
        url: target.pathname + target.search,
        cookies,
      });
      collect(callback);
      if (callback.statusCode !== 303 || !cookies.od_session) throw Error("合成回调失败");
    } finally {
      codes.delete(code);
    }
    const result = await app.inject({
      method: "GET",
      url: webPaths.session,
      cookies,
      headers: { "x-invitation-ref": "seat" },
    });
    collect(result);
    const { invitationIntent } = result.json();
    if (result.statusCode !== 200 || typeof invitationIntent !== "string")
      throw Error("合成会话核验失败");
    return { cookies, csrfToken, invitationIntent };
  }
  async function restore({ cookies, csrfToken, invitationIntent }: Login, link: string) {
    assertTemporary();
    const target = new URL(link);
    if (target.origin !== origin || target.pathname !== "/invite") return false;
    const locator = new URLSearchParams(target.hash.slice(1)).get("locator");
    const headers = { origin, "x-csrf-token": csrfToken };
    const locate = await app.inject({
      method: "POST",
      url: webPaths.locate,
      cookies,
      headers,
      payload: { version, locator },
    });
    if (locate.statusCode !== 200) return false;
    const proof = `${locate.json().invitationRef}.${invitationIntent}`;
    const result = await app.inject({
      method: "POST",
      url: webPaths.restore,
      cookies,
      headers: { ...headers, "x-invitation-ref": proof },
    });
    return result.statusCode === 200 && result.json().ok === true;
  }
  return { login, restore };
}

/** 外层持有独占权，完成 008 后调用。由调用方显式 ready、按需本机监听及关闭。 */
export async function prepareLocalSeven(...args: [Credentials]): Promise<{
  app: FastifyInstance;
  host: string;
  port: number;
  qa: Fixture;
}> {
  if (args.length !== 1) throw Error("七款不接受其他装配参数");
  const config = localSevenConfig(args[0]);
  if (inUse) throw Error("七款临时专库已有服务在使用");
  const services = connectServices(config, "seven");
  inUse = true;
  const close = services.close.bind(services);
  services.close = async () => {
    await close();
    inUse = false;
  };
  try {
    if (!services.auth || !services.entryStore || services.discord) throw Error("临时服务装配不符");
    const { adapter, codes, requests } = identity(config, services.auth);
    const entry = friendEntry({
      catalog: "seven",
      store: services.entryStore,
      origin: config.origin,
      guildId,
      allowed: (channel, parent) => channel === channelId && parent === undefined,
    });
    let directory: PrivateDirectory | undefined;
    services.discord = {
      entry,
      web: {
        async visible(actorId, signal) {
          assertTemporary();
          signal.throwIfAborted();
          if (!Array.from({ length: 32 }, (_, i) => actor(i)).includes(actorId)) return [];
          return [{ source: { guildId, channelId }, name: "隔离牌桌", guild: "本地测试" }];
        },
      },
      async listen(value) {
        directory = value;
        return async () => {
          directory = undefined;
        };
      },
    };
    Object.freeze(services.discord);
    Object.freeze(services);
    Object.freeze(adapter);
    active.set(config, { services, adapter });
    const { app } = await buildSevenServer(config, services, adapter);
    const qa: Fixture = {
      actor,
      requests,
      ...localUsers(app, config, codes),
      async request(player, input) {
        assertTemporary();
        if (!directory) throw Error("七款本机目录尚未就绪");
        const { target, targets, ...command } = structuredClone(input);
        if (
          [
            "guildId",
            "channelId",
            "parentId",
            "actorId",
            "interactionId",
            "targetId",
            "targetIds",
          ].some((key) => Object.hasOwn(command, key))
        )
          throw Error("合成指令不接受外部身份或区域");
        return entry.request(
          {
            ...command,
            actorId: actor(player),
            guildId,
            channelId,
            interactionId: String(randomInt(1, 1_000_000_000_000)),
            ...(target === undefined ? {} : { targetId: actor(target) }),
            ...(targets === undefined ? {} : { targetIds: targets.map(actor) }),
          },
          directory,
        );
      },
    };
    return { app, host: config.host, port: config.port, qa: Object.freeze(qa) };
  } catch (error) {
    await services.close();
    throw error;
  } finally {
    active.delete(config);
  }
}

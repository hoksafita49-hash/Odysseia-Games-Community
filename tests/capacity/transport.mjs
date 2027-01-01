// 仅无外网 Linux 实验容器。先检查环境，随后才允许读取输入和装配宿主。
import { request } from "node:http";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import { distribution } from "./mixed.mjs";

function need(condition) {
  if (!condition) throw Error("容量回环条件未满足");
}

export function isolation({ platform, env, devices, interfaces, pipe }) {
  need(platform === "linux" && pipe && env.ODYSSEIA_CAPACITY_QA === "isolated");
  need(
    devices.length === 1 &&
      devices[0] === "lo" &&
      Object.keys(interfaces).length === 1 &&
      interfaces.lo?.some((a) => a.address === "127.0.0.1") &&
      interfaces.lo.every((a) => a.internal && ["127.0.0.1", "::1"].includes(a.address)),
  );
  for (const key of Object.keys(env)) {
    if (["ODYSSEIA_PARTY_QA", "ODYSSEIA_CAPACITY_QA"].includes(key)) continue;
    need(
      !/^(?:ODYSSEIA_|PG|(?:LOCAL_|TEST_)?(?:REDIS|PG|DATABASE)_|DISCORD_|BOT_|AUTH_|SESSION_|NODE_OPTIONS|NODE_USE_ENV_PROXY|(?:HTTP|HTTPS|ALL)_PROXY|APP_ORIGIN|DEVELOPER_DISCORD_ID|PORT$|HOST$)/i.test(
        key,
      ),
    );
  }
}

export function localTarget(target) {
  need(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(target));
  const port = Number(new URL(target).port);
  need(port >= 1024 && port <= 65535 && ![55561, 56561].includes(port));
  return port;
}

// 兼容既有 peer 的最小响应形状。明示主机、端口和路径，绝不跟随 303 或授权 URL。
function exchange(port, { method, url, headers, payload }) {
  return new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    const req = request(
      {
        host: "127.0.0.1",
        port,
        agent: false,
        method,
        path: url,
        signal: AbortSignal.timeout(5000),
        headers: {
          ...headers,
          ...(body ? { "content-type": "application/json", "content-length": body.length } : {}),
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("error", reject);
        res.on("data", (chunk) => {
          text += chunk;
          if (text.length > 65536) res.destroy(Error("容量响应过大"));
        });
        res.on("end", () => {
          const cookies = (res.headers["set-cookie"] ?? []).map((entry) => {
            const pair = entry.split(";", 1)[0],
              at = pair.indexOf("=");
            return { name: pair.slice(0, at), value: pair.slice(at + 1) };
          });
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            cookies,
            json: () => JSON.parse(text),
          });
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function transport({ paths, peer, io, send = exchange }) {
  const routes = {
    ready: "/ready",
    bootstrap: paths.bootstrap,
    begin: paths.begin,
    callback: paths.callback,
    session: paths.session,
    locate: paths.locate,
    restore: paths.restore,
  };
  const stats = { requests: 0, responses: 0, errors: 0, status: {}, latencyMs: {} };
  const samples = new Map();
  async function perform(target, options) {
    const port = localTarget(target);
    const [name] =
      Object.entries(routes).find(([, path]) => path === options.url.split("?")[0]) ?? [];
    need(
      name &&
        (name === "callback" || !options.url.includes("?")) &&
        options.method === (["ready", "session", "callback"].includes(name) ? "GET" : "POST"),
    );
    const start = performance.now();
    stats.requests++;
    try {
      const res = await send(port, options);
      stats.responses++;
      const code = res.statusCode;
      stats.status[code] = (stats.status[code] ?? 0) + 1;
      need(code === (name === "callback" ? 303 : 200) || (name === "restore" && code === 403));
      if (!samples.has(name)) samples.set(name, []);
      samples.get(name).push(performance.now() - start);
      return res;
    } catch (error) {
      stats.errors++;
      throw error;
    }
  }

  async function login(lab, i, sink) {
    const jar = new Map();
    const { origin, front, plan } = lab;
    const cookie = () => Array.from(jar, ([k, v]) => `${k}=${v}`).join("; ");
    function client(target) {
      localTarget(target);
      return {
        async inject(options) {
          const res = await perform(target, options);
          for (const { name, value } of res.cookies) {
            if (value) jar.set(name, value);
            else jar.delete(name);
          }
          return res;
        },
      };
    }
    function connect(target, csrfToken, me) {
      need(
        csrfToken && jar.has("od_session") && me.user?.displayName === plan.identities[i].username,
      );
      const socket = io(target, {
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        transports: ["websocket"],
        timeout: 5000,
        auth: { csrfToken, catalog: "six" },
        extraHeaders: { Origin: origin, Cookie: cookie() },
      });
      return { socket, pushes: [], replies: [] };
    }
    // 大厅从首页进，无个人邀请引用。沿用相同回环路由、原会话和独立账号。
    async function lobbyLogin(app) {
      const request = (method, url, extra = {}) =>
        app.inject({
          method,
          url,
          ...extra,
          headers: { origin, cookie: cookie(), ...extra.headers },
        });
      const csrf = async () => (await request("POST", paths.bootstrap)).json().csrfToken;
      const begin = await request("POST", paths.begin, {
        payload: { version: 1, destination: "home" },
        headers: { "x-csrf-token": await csrf() },
      });
      const callback = new URL(lab.issue(plan.game, i, begin.json().authorizationUrl));
      need(callback.origin === "http://127.0.0.1:3000" && callback.pathname === paths.callback);
      const redirect = await request("GET", callback.pathname + callback.search);
      need(redirect.statusCode === 303 && redirect.headers.location === `${origin}/`);
      const me = (await request("GET", paths.session)).json();
      need(me.invitationIntent === undefined);
      const p = connect(front.target, await csrf(), me);
      sink.push(p.socket);
      p.socket.connect();
      const ack = await p.socket.timeout(5000).emitWithAck("room:command", { type: "sync" });
      need(
        isDeepStrictEqual(ack, {
          ok: true,
          room: null,
          scope: "full",
          offers: lab.offers,
          viaDiscord: true,
          roomSocial: true,
          webLobby: true,
        }),
      );
      return p;
    }
    const app = client(front.target);
    const p = lab.webLobby ? await lobbyLogin(app) : await peer({ ...lab, app }, i, sink);
    need(jar.has("od_session") && p.socket.io.engine.transport.name === "websocket");
    // 宿主重启会替换预会话签名。各自重新初始化，但不交换令牌、不发起新授权。
    p.resume = async (target) => {
      const next = client(target);
      const fresh = (method, url) =>
        next.inject({ method, url, headers: { origin, cookie: cookie() } });
      const csrfToken = (await fresh("POST", paths.bootstrap)).json().csrfToken;
      const me = (await fresh("GET", paths.session)).json();
      return connect(target, csrfToken, me);
    };
    return p;
  }
  return {
    peer: login,
    async ready(target) {
      const result = await perform(target, { method: "GET", url: routes.ready });
      need(result.json().status === "ready");
    },
    report() {
      for (const [key, values] of samples) stats.latencyMs[key] = distribution(values);
      return { ...stats, failureRate: stats.requests ? stats.errors / stats.requests : null };
    },
  };
}

// 默认六款。七款由独立入口固定选择。只接受当前发行目录、独立用户和服务运行器的受保护输入。
import { channel } from "node:diagnostics_channel";
import { realpathSync, writeFileSync, writeSync } from "node:fs";
import { get } from "node:http";
import { userInfo } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { run } from "@odysseia/bot/linux-runtime";

const host = "127.0.0.1";
function need(ok) {
  if (!ok) throw Error("游戏服务未就绪");
}

// 匿名探测仅使用固定 IP，无 Cookie、不跟随跳转、不复用连接。
async function probe(port, path, status, signal) {
  let request;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 4000);
  try {
    signal.throwIfAborted();
    const response = await new Promise((resolve, reject) => {
      request = get(
        {
          host,
          port,
          path,
          family: 4,
          agent: false,
          headers: { Connection: "close" },
          signal: AbortSignal.any([signal, timeout.signal]),
        },
        resolve,
      );
      request.once("error", reject);
    });
    need(
      response.statusCode === (status ? 200 : 401) &&
        response.headers["cache-control"] === "no-store",
    );
    need(!Object.hasOwn(response.headers, "set-cookie"));
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      need(size <= 4096);
      chunks.push(chunk);
    }
    need(response.complete);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (status) need(body.status === status && Object.keys(body).length === 1);
    else need(body.ok === false && body.error?.code === "UNAUTHORIZED");
  } finally {
    clearTimeout(timer);
    request?.destroy();
  }
}

async function linuxGame(read, signal, stopped, seven) {
  const port = 3061;
  signal.throwIfAborted();
  // 登录失败只记固定阶段，所有外部文本、用户标识和请求数据均拒绝写入。
  channel("odysseia.oauth.failure").subscribe((label) => {
    if (
      typeof label === "string" &&
      /^(TRANSACTION|TOKEN|PROFILE|ACCOUNT|MEMBER|ISSUE)_(CLIENT|REQUEST|FORBIDDEN|UNAVAILABLE|INTERNAL|UPSTREAM|TIMEOUT)$/.test(
        label,
      )
    ) {
      try {
        writeSync(1, `LOGIN_${label}\n`);
      } catch {
        /* 诊断不可用不改变原有拒绝结果。 */
      }
    }
  });
  const community = await import("./dist/community.js");
  const start = seven ? community.startSevenFriends : community.startSixFriends;
  const params = {
    clientSecret: read("clientSecret"),
    sessionSecret: read("sessionSecret"),
    postgresPassword: read("postgresPassword"),
    redisPassword: read("redisPassword"),
  };
  signal.throwIfAborted();
  let ready = false;
  const stopIngress = async () => {
    // 正常停机由维护层先停流，再通知应用排空房间并落停点。
    need(signal.aborted && ready);
  };
  const alarm = channel("odysseia.rooms.isolated");
  function isolated(count) {
    if (!Number.isSafeInteger(count) || count < 1) return;
    try {
      writeSync(1, `ROOMS_ISOLATED ${count}\n`);
    } catch {
      // 不阻断其他房间。
    }
    try {
      // 运行目录由 systemd 在每次启动时重建。仅首次记录，巡检看到标记即告警。
      writeFileSync(
        `/run/user/${process.getuid()}/odysseia-production/isolated-count`,
        `${count}\n`,
        {
          mode: 0o600,
          flag: "wx",
        },
      );
    } catch {
      // 保留首次标记，后续变化由固定日志反映。
    }
  }
  alarm.subscribe(isolated);
  let handle;
  try {
    handle = await start(params, stopIngress);
    need(handle.host === host && handle.port === port);
    await probe(port, "/health", "ok", signal);
    await probe(port, "/ready", "ready", signal);
    await probe(port, "/api/v1/session", null, signal);
    signal.throwIfAborted();
    writeSync(1, "READY\n");
    ready = true;
    await stopped;
  } finally {
    alarm.unsubscribe(isolated);
    await handle?.stop();
  }
}

async function launch(seven) {
  if (process.argv.length !== 2) throw Error("正式入口不接受参数");
  await run("odysseia-production", async (read, signal, stopped) => {
    let serviceUser = "game-runner";
    try {
      serviceUser = read("serviceUser");
    } catch (error) {
      // 仅未提供可选凭据时沿用默认账号。权限或内容异常必须拒绝启动。
      if (error?.code !== "ENOENT") throw error;
    }
    const { username, homedir } = userInfo();
    const root = `${homedir}/odysseia/production`;
    const entry = seven ? "production-seven-linux.mjs" : "production-linux.mjs";
    const script = fileURLToPath(new URL(entry, import.meta.url));
    if (
      !/^[a-z][a-z0-9_-]{0,31}$/.test(serviceUser) ||
      serviceUser === "root" ||
      username !== serviceUser ||
      homedir !== `/home/${serviceUser}` ||
      !script.startsWith(`${root}/releases/`) ||
      realpathSync(`${root}/current/apps/server/${entry}`) !== script ||
      (seven && realpathSync(process.argv[1]) !== script)
    )
      throw Error("正式服务账号或发行目录不符");
    // 服务端会再次校验同一核心策略、独立来源、专库和私有通道。
    await linuxGame(read, signal, stopped, seven);
  });
}

export function production() {
  return serve(false);
}

export function productionSeven() {
  return serve(true);
}

async function serve(seven) {
  process.exitCode = 1;
  // 在加载核心授权表前清空宿主输入，保留运行器要核对的 systemd 目录。
  const directory = process.env.CREDENTIALS_DIRECTORY;
  process.env = directory ? { CREDENTIALS_DIRECTORY: directory } : {};
  try {
    await launch(seven);
  } catch {
    process.exitCode = 1;
    writeSync(1, "FAILED\n");
  }
}

if (import.meta.main) await production();

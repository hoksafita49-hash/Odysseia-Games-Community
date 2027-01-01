// 只在本机容器启动时复制当前单元需要的文件，然后永久降权，复用原服务的凭据边界。
import {
  chmodSync,
  chownSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { execve } from "node:process";

const uid = 1000;
const base = "/home/game-runner/odysseia/production";
const runtime = "/run/user/1000";
const target = process.argv[2];
const units = {
  api: [
    "odysseia-production",
    "apps/server/production-linux.mjs",
    ["postgresPassword", "redisPassword", "sessionSecret", "clientSecret"],
  ],
  bot: ["odysseia-bot", "apps/bot/friend-linux.mjs", ["botToken"]],
  register: [
    "odysseia-bot-register-production",
    "apps/bot/friend-linux.mjs",
    ["botToken"],
    "--register",
  ],
  refresh: [
    "odysseia-bot-refresh-production",
    "apps/bot/friend-linux.mjs",
    ["botToken"],
    "--refresh-panels",
  ],
};
function own(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error();
  chownSync(dir, uid, uid);
  chmodSync(dir, 0o700);
}
try {
  if (!Object.hasOwn(units, target) || process.argv.length !== 3) throw Error();
  const [unit, entry, names, arg] = units[target];
  process.umask(0o077);
  const dir = runtime + "/credentials/" + unit + ".service";
  own(runtime + "/credentials");
  own(dir);
  own(base + "/state/discord");
  if (target === "api" || target === "bot") {
    const ipc = runtime + "/" + unit;
    own(ipc);
    const socket = ipc + (target === "api" ? "/discord.sock" : "/production.sock");
    // 仅在持有服务独占锁时清理上次异常退出留下的本机套接字。
    const old = lstatSync(socket, { throwIfNoEntry: false });
    if (old) {
      if (!old.isSocket() || old.uid !== uid) throw Error();
      unlinkSync(socket);
    }
  }
  for (const name of ["deployment", ...names]) {
    const file = "/run/secrets/" + name;
    const st = lstatSync(file);
    if (!st.isFile() || st.size < 1 || st.size > 16384) throw Error();
    const data = readFileSync(file);
    if (name === "deployment") {
      const cfg = JSON.parse(data);
      const build = JSON.parse(readFileSync("public-version.json", "utf8"));
      for (const key of ["revision", "sourceUrl", "origin"])
        if (cfg[key] !== build[key]) throw Error();
    }
    const dest = dir + "/" + name;
    writeFileSync(dest, data, { flag: "wx", mode: 0o400 });
    chownSync(dest, uid, uid);
    data.fill(0);
  }
  process.setgroups([]);
  process.setgid(uid);
  process.setuid(uid);
  if (target === "bot")
    writeFileSync(runtime + "/odysseia-bot/gateway-state", "connecting", { mode: 0o600 });
  delete process.env.HOME;
  if (process.getuid() !== uid || homedir() !== "/home/game-runner") throw Error();
  execve(
    process.execPath,
    [process.execPath, "--no-global-search-paths", entry, ...(arg ? [arg] : [])],
    { CREDENTIALS_DIRECTORY: dir },
  );
} catch {
  console.error("启动失败。请核对受保护的配置、镜像版本、运行用户及目录权限。");
  process.exitCode = 1;
}

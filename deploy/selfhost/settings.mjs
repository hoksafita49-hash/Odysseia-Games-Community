import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { parseDeployment } from "../../packages/core/src/deployment.ts";

process.umask(0o077);
export const base = import.meta.dirname;
export const root = realpathSync(resolve(base, "../.."));
export function need(ok, message = "配置或运行状态未确认") {
  if (!ok) throw new Problem(message);
}
export class Problem extends Error {}
const configured = process.env.OG_HOME || join(homedir(), ".config", "odysseia-games");
need(isAbsolute(configured) && !/[\r\n$]/.test(configured), "OG_HOME 须为仓库外的绝对路径");
export const home = resolve(configured);
export const file = (...names) => join(home, ...names);
export const hex = (n) => randomBytes(n).toString("hex");
export const validSha = (sha) =>
  typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha) && !/^0+$/.test(sha);

function external(path) {
  const rel = relative(root, path);
  need(isAbsolute(rel) || /^\.\.([/\\]|$)/.test(rel), "配置目录不能放在源码树内");
}
export function secure(path, dir = false) {
  const stat = lstatSync(path);
  need(dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && stat.size <= 16384);
  need(realpathSync(path) === path, "请使用真实路径，配置目录及文件不能使用链接");
  if (process.platform !== "win32")
    need(
      stat.uid === process.getuid() && !(stat.mode & 0o077),
      "配置目录仅所有者可访问，文件请设为 600",
    );
}
export function init() {
  external(home);
  need(!existsSync(home), "配置目录已存在。请编辑已有配置，初始化不会覆盖它");
  mkdirSync(dirname(home), { recursive: true, mode: 0o700 });
  external(join(realpathSync(dirname(home)), home.slice(dirname(home).length)));
  mkdirSync(home, { mode: 0o700 });
  for (const name of ["releases", "backups"]) mkdirSync(file(name), { mode: 0o700 });
  writeFileSync(file("settings.json"), readFileSync(join(base, "settings.example.json")), {
    flag: "wx",
    mode: 0o600,
  });
  for (const [name, n] of Object.entries({
    instance: 8,
    postgresAdmin: 24,
    postgresPassword: 24,
    redisPassword: 24,
    sessionSecret: 32,
    backupKey: 32,
    clientSecret: 0,
    botToken: 0,
    "compose.env": 0,
  })) {
    writeFileSync(file(name), n ? hex(n) + "\n" : "", { mode: 0o600, flag: "wx" });
  }
  console.log("已生成独立的私有目录。请填写 settings.json、botToken 和 clientSecret。");
}
export function checkHome() {
  external(home);
  for (const path of [home, file("releases"), file("backups")]) secure(path, true);
  secure(file("compose.env"));
  need(readFileSync(file("compose.env")).length === 0);
}
export function get(name) {
  const path = file(name);
  secure(path);
  return readFileSync(path, "utf8").replace(/\n$/, "");
}
export function save(name, data) {
  const path = file(name);
  const temp = path + "." + hex(8);
  writeFileSync(temp, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600, flush: true });
  renameSync(temp, path);
}
export function checkSecret(name, length = 0) {
  const data = get(name);
  need(
    length ? data.length === length && /^[a-f0-9]+$/.test(data) : /^[!-~]{12,512}$/.test(data),
    "请核对 " + name + " 的格式及私有文件权限",
  );
  return data;
}
export function checkSecrets(bot = true) {
  const secrets = [
    ...["postgresAdmin", "postgresPassword", "redisPassword"].map((k) => checkSecret(k, 48)),
    checkSecret("sessionSecret", 64),
    checkSecret("backupKey", 64),
    checkSecret("clientSecret"),
  ];
  if (bot) secrets.push(checkSecret("botToken"));
  need(new Set(secrets).size === secrets.length, "不同用途的凭据不得复用");
}
export function metadata(revision) {
  need(validSha(revision));
  const { port, ...settings } = JSON.parse(get("settings.json"));
  need(
    Number.isInteger(port) && port >= 1024 && port <= 65535,
    "请指定 1024 到 65535 的本机回环端口",
  );
  need(
    !("revision" in settings) &&
      typeof settings.sourceUrl === "string" &&
      settings.sourceUrl.split("{revision}").length === 2,
    "源码地址应包含一个 {revision} 占位符",
  );
  const sourceUrl = settings.sourceUrl.replace("{revision}", revision);
  const cfg = parseDeployment({ ...settings, revision, sourceUrl });
  for (const url of [cfg.origin, sourceUrl])
    need(!new URL(url).hostname.endsWith(".invalid"), "请替换示例站点和源码地址");
  return { cfg, port };
}
export function project() {
  return "og" + checkSecret("instance", 16);
}
export function git(...args) {
  return execFileSync("git", args, {
    cwd: root,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 256 * 1024 ** 2,
  });
}
export function head() {
  need(
    realpathSync(git("rev-parse", "--show-toplevel").toString().trim()) === root,
    "请在独立的 Git 克隆中运行",
  );
  need(
    !git("status", "--porcelain", "--untracked-files=normal").length,
    "发布前请提交或移开工作区改动，镜像只读取已提交文件",
  );
  const revision = git("rev-parse", "--verify", "HEAD^{commit}").toString().trim();
  need(validSha(revision));
  return revision;
}

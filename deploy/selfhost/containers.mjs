import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { parseDeployment } from "../../packages/core/src/deployment.ts";
import {
  file,
  get,
  git,
  head,
  home,
  metadata,
  need,
  project,
  root,
  save,
  secure,
  validSha,
} from "./settings.mjs";

function run(args, { input, show = false, env = {} } = {}) {
  const proc = spawnSync("docker", args, {
    cwd: root,
    windowsHide: true,
    input,
    timeout: 1800000,
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 ** 2,
    stdio: [input ? "pipe" : "ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
  });
  need(
    !proc.error && proc.status === 0,
    "容器命令未完成。检查 Docker、本机镜像、专库版本、服务健康及可用空间。不要删除卷。",
  );
  return proc.stdout;
}
const digest = (data) => createHash("sha256").update(data).digest("hex");
export function grants({ developerId, playerRoleIds, managerRoleIds }) {
  return { developerId, playerRoleIds, managerRoleIds };
}
export function context(revision, { installed = false } = {}) {
  need(validSha(revision));
  const tag = project();
  const prefix = "releases/" + revision;
  const manifest = prefix + ".json";
  const imageRecord = prefix + ".images";
  const specification = prefix + "/compose.yaml";
  const initScript = prefix + "/db.sql";
  const loaded = () => parseDeployment(JSON.parse(get(manifest)));
  const record = () => JSON.parse(get(imageRecord));
  // 旧版按自己的授权、镜像和 Compose 清单维护。尚未应用的设置不阻断备份与停机。
  const selected = installed ? { cfg: loaded(), port: record().port } : metadata(revision);
  const port = selected.port;
  let cfg = selected.cfg;
  need(cfg.revision === revision && Number.isInteger(port) && port >= 1024 && port <= 65535);
  // 绑定持久数据所依赖的随机密钥，禁止误覆盖后继续运行。凭据本身不写入清单。
  const storageKeys = () =>
    digest(
      JSON.stringify(
        ["postgresAdmin", "postgresPassword", "redisPassword", "sessionSecret", "backupKey"].map(
          get,
        ),
      ),
    );
  const identity = () => ({
    instance: tag,
    storageKeys: storageKeys(),
    applicationId: cfg.applicationId,
    guildId: cfg.guildId,
    origin: cfg.origin,
    port,
  });
  function verifyIdentity() {
    if (existsSync(file("binding.json")))
      need(
        JSON.stringify(JSON.parse(get("binding.json"))) === JSON.stringify(identity()),
        "存储及备份密钥、应用、服务器、站点、端口和实例须与当前专库一致。迁站须使用独立目录并先演练恢复。",
      );
  }
  function bound() {
    verifyIdentity();
    need(
      JSON.stringify(loaded()) === JSON.stringify(cfg),
      "当前配置与镜像记录不一致。仅变更开发者和角色请显式执行 configure。",
    );
  }
  function image(kind) {
    return tag + "-" + kind + ":" + revision;
  }
  function checkFiles() {
    const ids = record();
    need(
      ids.port === port &&
        ids.origin === cfg.origin &&
        ids.sourceUrl === cfg.sourceUrl &&
        ids.instance === tag,
    );
    secure(file(prefix), true);
    for (const path of [specification, initScript]) {
      secure(file(path));
      need(digest(readFileSync(file(path))) === ids[path], "部署文件与已保存的构建不符");
    }
    return ids;
  }
  function built() {
    bound();
    const ids = checkFiles();
    for (const kind of ["web", "runtime"]) {
      const live = run(["image", "inspect", "--format", "{{.Id}}", image(kind)])
        .toString()
        .trim();
      need(/^sha256:[0-9a-f]{64}$/.test(live) && ids[kind] === live, "本机镜像与已核实版本不一致");
    }
  }
  function setGrants(auth) {
    built();
    const next = parseDeployment({ ...cfg, ...grants(auth) });
    if (JSON.stringify(next) === JSON.stringify(cfg)) return;
    save(manifest, next);
    cfg = next;
  }
  function build() {
    need(head() === revision);
    verifyIdentity();
    if (existsSync(file(imageRecord))) {
      built();
      console.log("使用已核实的本机构建", revision);
      return;
    }
    if (existsSync(file(manifest))) bound();
    const src = git("archive", "--format=tar", revision);
    const ids = { port, instance: tag, origin: cfg.origin, sourceUrl: cfg.sourceUrl };
    for (const [kind, target] of [
      ["runtime", "runtime"],
      ["web", "edge"],
    ]) {
      run(
        [
          "build",
          "--target",
          target,
          "--tag",
          image(kind),
          "-f",
          "deploy/selfhost/Dockerfile",
          "--build-arg",
          "ODYSSEIA_ORIGIN=" + cfg.origin,
          "--build-arg",
          "ODYSSEIA_SOURCE_URL=" + cfg.sourceUrl,
          "--build-arg",
          "ODYSSEIA_REVISION=" + revision,
          "-",
        ],
        { input: src, show: true },
      );
      ids[kind] = run(["image", "inspect", "--format", "{{.Id}}", image(kind)])
        .toString()
        .trim();
    }
    if (!existsSync(file(prefix))) mkdirSync(file(prefix), { mode: 0o700 });
    secure(file(prefix), true);
    for (const path of [specification, initScript]) {
      const data = git("show", revision + ":deploy/selfhost/" + path.split("/").at(-1));
      if (!existsSync(file(path)))
        writeFileSync(file(path), data, { flag: "wx", mode: 0o600, flush: true });
      secure(file(path));
      need(digest(data) === digest(readFileSync(file(path))));
      ids[path] = digest(data);
    }
    save(manifest, cfg);
    save(imageRecord, ids);
    built();
  }
  function compose(args, opts = {}) {
    checkFiles();
    return run(
      ["compose", "--env-file", file("compose.env"), "-p", tag, "-f", file(specification), ...args],
      {
        ...opts,
        env: {
          OG_PROJECT: tag,
          OG_CONFIG: home.replaceAll("\\", "/"),
          OG_PORT: String(port),
          OG_HOST: new URL(cfg.origin).hostname,
          OG_REVISION: revision,
        },
      },
    );
  }
  const db = (args, input) => compose(["exec", "-T", "-u", "postgres", "db", ...args], { input });
  const sql = (stmt, database = "odysseia_production") =>
    db(["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-c", stmt])
      .toString()
      .trim();
  const areas = (command, input) =>
    compose(
      ["run", "--rm", "-T", "--no-deps", "archive", "node", "deploy/selfhost/areas.mjs", command],
      { input },
    );
  function up(names, keep = false) {
    compose(
      [
        "up",
        "-d",
        "--wait",
        "--wait-timeout",
        "120",
        ...(keep ? ["--no-recreate"] : ["--no-deps", "--force-recreate"]),
        ...names,
      ],
      { show: true },
    );
  }
  function storage() {
    built();
    if (!existsSync(file("binding.json"))) save("binding.json", identity());
    up(["db", "cache"], true);
    need(
      compose(["port", "db", "8080"]).toString().trim() === "127.0.0.1:" + port,
      "实际回环端口不符，请核对存储实例",
    );
  }
  function verifyServices(requireAll) {
    const images = checkFiles();
    for (const name of ["api", "bot", "web"]) {
      const id = compose(["ps", "-aq", name]).toString().trim();
      if (!id && !requireAll) continue;
      need(/^[0-9a-f]{12,64}$/.test(id), "未能确认唯一实例");
      const info = run([
        "inspect",
        "--format",
        "{{.Image}} {{.State.Status}} {{.State.Health.Status}}",
        id,
      ])
        .toString()
        .trim()
        .split(" ");
      need(
        info[0] === images[name === "web" ? "web" : "runtime"],
        "运行容器与版本记录不符，请核对切换过程",
      );
      if (requireAll) need(info[1] === "running" && info[2] === "healthy", "未通过服务健康检查");
    }
  }
  function stopped(requireCleanExit = false) {
    for (const name of ["web", "bot", "api"]) {
      const id = compose(["ps", "-aq", name]).toString().trim();
      if (!id) continue;
      need(/^[0-9a-f]{12,64}$/.test(id));
      const result = run(["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", id])
        .toString()
        .trim();
      if (
        !result.startsWith("exited ") ||
        (requireCleanExit && name !== "web" && result !== "exited 0")
      )
        return false;
    }
    return true;
  }
  function migrate() {
    compose(["run", "--rm", "-T", "--no-deps", "migrate"], { show: true });
  }
  return {
    get cfg() {
      return cfg;
    },
    port,
    revision,
    compose,
    sql,
    db,
    areas,
    built,
    build,
    storage,
    up,
    migrate,
    setGrants,
    verifyServices,
    stopped,
  };
}

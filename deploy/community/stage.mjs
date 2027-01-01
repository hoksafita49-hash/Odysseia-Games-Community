// 仅离线装配。受控环境自行准备独立 Worker 配置，公开仓库没有发布身份或路由。
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { publicSource } from "../../packages/core/src/deployment.ts";

const edge = fileURLToPath(new URL(".", import.meta.url));
const root = realpathSync(resolve(edge, "../.."));
const notice = "THIRD_PARTY_NOTICES.txt";
const placeholder = 'export const site = "https://games.example.invalid";';
const sha = (data) => createHash("sha256").update(data).digest("hex");
const json = (obj) => JSON.stringify(obj, null, 2) + "\n";

class StageError extends Error {}

function need(ok, reason) {
  if (!ok) throw new StageError(reason);
}

function outside(path) {
  const rel = relative(root, path);
  need(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel), "请使用仓库外的路径");
}

function file(path, limit = 16 * 1024 * 1024) {
  const stat = lstatSync(path);
  need(stat.isFile() && stat.size > 0 && stat.size <= limit, "文件类型或大小不符");
  return readFileSync(path);
}

// 只接受现有两个模板的公开配置形状。重新生成白名单字段，不透传账号、密钥或开放开关。
function config(path) {
  const name = resolve(path);
  outside(name);
  outside(realpathSync(name));
  need(name.endsWith(".json"), "请提供两个独立的 Worker JSON 配置");
  return JSON.parse(file(name, 16384).toString("utf8"));
}

function workers(siteFile, internalFile) {
  const candidate = config(siteFile);
  const upstream = config(internalFile);
  const site = JSON.parse(file(join(edge, "site.wrangler.example.json")));
  const internal = JSON.parse(file(join(edge, "origin.wrangler.example.json")));
  for (const template of [site, internal]) {
    need(
      template.workers_dev === false &&
        template.preview_urls === false &&
        template.upload_source_maps === false &&
        template.observability.enabled === false &&
        isDeepStrictEqual(template.routes, []) &&
        !Object.hasOwn(template, "vars"),
      "模板未处于关闭状态",
    );
  }
  for (const name of [candidate.name, upstream.name])
    need(typeof name === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(name), "Worker 名称不符");
  need(candidate.name !== upstream.name, "两个 Worker 必须独立");
  const service = upstream.vpc_services?.[0]?.service_id;
  need(typeof service === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(service), "GAME 绑定不符");
  site.name = candidate.name;
  internal.name = upstream.name;
  site.services[0].service = internal.name;
  internal.vpc_services[0].service_id = service;
  need(
    isDeepStrictEqual(site, candidate) && isDeepStrictEqual(internal, upstream),
    "Worker 配置与关闭状态的样例不符",
  );
  return { site, internal };
}

export function inputs(args, env) {
  need(args.length === 3 && env.NODE_ENV !== "test", "请给出两个独立配置文件和一个新目录");
  const [siteFile, internalFile, destination] = args;
  const source = publicSource(env.ODYSSEIA_ORIGIN, env.ODYSSEIA_SOURCE_URL, env.ODYSSEIA_REVISION);
  const sourceURL = new URL(source.sourceUrl);
  // 当前站点只提供游戏静态文件与接口，不能在同一来源提供按提交定位的源码。
  need(sourceURL.origin !== source.origin, "源码必须由独立来源提供");
  for (const url of [new URL(source.origin), sourceURL]) {
    need(
      !url.port && !isIP(url.hostname) && !/\.(?:invalid|local|localhost)$/.test(url.hostname),
      "请使用独立公开的 HTTPS 地址",
    );
  }
  const path = resolve(destination);
  outside(path);
  const out = join(realpathSync(dirname(path)), basename(path));
  outside(out);
  need(!existsSync(out), "输出目录必须尚不存在");
  return { out, source, ...workers(siteFile, internalFile) };
}

async function approvedClient() {
  // 沿用正式构建的配置加载方式，内存复建后比对已经生成的文件。
  const { build } = await import("vite");
  const result = await build({
    mode: "six",
    configFile: join(root, "vite.four.config.mjs"),
    envDir: false,
    logLevel: "silent",
    build: { write: false, emptyOutDir: false },
  });
  const files = new Map();
  const modules = new Set();
  for (const item of [result].flat().flatMap((bundle) => bundle.output)) {
    need(!files.has(item.fileName), "生成了重复资源");
    if (item.type === "chunk")
      for (const id of item.moduleIds) modules.add(id.replaceAll("\\", "/"));
    files.set(item.fileName, item.type === "chunk" ? item.code : item.source);
  }
  for (const name of [
    "six-main.ts",
    "SourceLink.vue",
    "GameTable.ts",
    "DoudizhuTable.vue",
    "MahjongTable.vue",
    "XiangqiTable.vue",
    "FuseWorkshop.vue",
    "fog-harbor/FogHarbor.vue",
    "party/PartyOutcome.vue",
  ]) {
    need(
      [...modules].some((id) => id.endsWith("/apps/web/src/" + name)),
      "缺少六款页面模块",
    );
  }
  return files;
}

function staticFiles(dist, expected, source) {
  const text = file(join(root, "docs/licenses/browser.txt"));
  need(text.includes("AGPL-3.0-only"), "网页第三方声明不完整");
  const files = new Map(expected).set(notice, text);
  const result = new Map();
  for (const subdir of ["", "assets"]) {
    const dir = join(dist, subdir);
    need(lstatSync(dir).isDirectory() && relative(realpathSync(dir), dir) === "", "网页目录异常");
    for (const name of readdirSync(dir)) {
      if (!subdir && name === "assets") continue;
      need(
        subdir
          ? /^[\w-]+\.(?:js|css|webp|svg)$/.test(name)
          : name === "index.html" || name === notice,
        "网页目录有多余内容",
      );
      const key = subdir ? subdir + "/" + name : name;
      const data = file(join(dir, name));
      need(files.has(key) && Buffer.from(files.get(key)).equals(data), "六款网页与同版构建不符");
      result.set("static/" + key, data);
    }
  }
  need(files.size === result.size, "六款网页缺少文件");
  const html = result.get("static/index.html").toString("utf8");
  const entry = /<script\b[^>]*\bsrc="\/(assets\/[\w-]+\.js)"/.exec(html)?.[1];
  const script = result.get("static/" + entry)?.toString("utf8") ?? "";
  const literal = (value) => ["'", '"', "`"].some((q) => script.includes(q + value + q));
  need(
    literal(source.origin) &&
      literal(source.sourceUrl) &&
      script.includes(source.revision) &&
      script.includes("本版本源码") &&
      script.includes("/" + notice) &&
      !script.includes("127.0.0.1"),
    "入口与公开站点、版本、源码或声明链接不符",
  );
  return result;
}

export function assemble(plan, dist, expected) {
  const { out, source, site, internal } = plan;
  const files = staticFiles(dist, expected, source);
  const template = file(join(edge, "pages/_worker.js")).toString("utf8");
  need(template.split(placeholder).length === 2, "站点模板需要复核");
  files.set(
    "pages/_worker.js",
    template.replace(placeholder, `export const site = ${JSON.stringify(source.origin)};`),
  );
  for (const name of ["site-worker.mjs", "origin.js"]) files.set(name, file(join(edge, name)));
  files.set("site.wrangler.json", json(site));
  files.set("origin.wrangler.json", json(internal));
  files.set("LICENSE", file(join(root, "LICENSE")));

  // 先完成全部核对，再独占创建新目录。最后写清单，失败时没有可交接的完整标记。
  outside(out);
  need(relative(realpathSync(dirname(out)), dirname(out)) === "", "输出位置已改变");
  mkdirSync(out, { mode: 0o700 });
  for (const name of ["pages", "static", "static/assets"])
    mkdirSync(join(out, name), { mode: 0o700 });
  const options = { mode: 0o600, flag: "wx" };
  const hashes = {};
  for (const [name, bytes] of files) {
    const destination = join(out, name);
    writeFileSync(destination, bytes, options);
    hashes[name] = sha(bytes);
    need(sha(file(destination)) === hashes[name], "落盘复核失败");
  }
  const manifest = json({ catalog: "six", ...source, deployed: false, files: hashes });
  writeFileSync(join(out, "stage.json"), manifest, options);
  return { status: "staged", deployed: false, files: files.size, manifest: sha(manifest) };
}

if (import.meta.main) {
  let phase = "检查公共参数、关闭状态的 Worker 配置和树外新目录";
  try {
    const plan = inputs(process.argv.slice(2), process.env);
    phase = "离线复建同版六款网页";
    const built = await approvedClient();
    phase = "核对已有网页、许可与源码入口并写入新目录";
    const summary = assemble(plan, join(root, "apps/web/.cache/six-client/dist"), built);
    console.log(JSON.stringify(summary));
  } catch (error) {
    const reason = error instanceof StageError ? error.message : phase;
    console.error(`装配失败，未部署。请复核「${reason}」。`);
    process.exitCode = 1;
  }
}

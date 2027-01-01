import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const json = (path) => JSON.parse(read(path));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const flags = new Set(process.argv.slice(2));
for (const arg of flags) {
  assert(["--installed", "--browser", "--print"].includes(arg), "未知许可核验选项");
}

const inventory = read("docs/licenses/README.md");
const reviewed = new Map();
for (const [, key, url, role, license, files] of inventory.matchAll(
  /^\| \[([^\]]+)\]\(([^)]+)\) \| ([^|]+) \| ([^|]+) \| ([^|]+) \| [^|]+ \|$/gm,
)) {
  const split = key.lastIndexOf("@");
  const name = key.slice(0, split);
  const version = key.slice(split + 1);
  assert.equal(url, `https://registry.npmjs.org/${name}/${version}`, `核对包来源 ${key}`);
  assert(!reviewed.has(key), `索引重复 ${key}`);
  reviewed.set(key, { name, version, role, license, files });
}

// 同时处理 pnpm 自身和项目依赖的两个锁文件文档。格式变化时必须重新审阅。
const lock = read("pnpm-lock.yaml");
const keys = [
  ...lock.matchAll(
    /^ {2}'?([^'\s]+@[\w.+-]+)'?:\n {4}resolution: \{integrity: sha512-[A-Za-z0-9+/]{86}==\}$/gm,
  ),
].map((match) => match[1]);
assert.equal(keys.length, lock.match(/^ {4}resolution:/gm)?.length, "锁文件解析不完整");
assert.equal(keys.length, reviewed.size, "锁定包数与声明不符");
assert.deepEqual(new Set(keys), new Set(reviewed.keys()), "包名或版本已变化");

const external = new Set();
const declarations = [];
const manifests = [".", "scripts", "tests"];
for (const group of ["apps", "games", "packages"]) {
  for (const child of readdirSync(join(root, group))) {
    const folder = `${group}/${child}`;
    if (existsSync(join(root, folder, "package.json"))) manifests.push(folder);
  }
}
for (const folder of manifests.sort()) {
  const manifest = json(`${folder}/package.json`);
  assert.equal(manifest.license, "AGPL-3.0-only", `核对工作区许可 ${folder}`);
  if (folder === ".") {
    assert.equal(reviewed.get(manifest.packageManager)?.role, "管理器", "核对包管理器");
  }
  for (const kind of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    for (const [name, spec] of Object.entries(manifest[kind] ?? {})) {
      declarations.push([folder, kind, name, spec]);
      if (!spec.startsWith("workspace:")) external.add(`${name}@${spec}`);
    }
  }
}
const direct = new Set([...reviewed].filter(([, row]) => row.role === "直接").map(([key]) => key));
assert.deepEqual(external, direct, "工作区直接依赖与许可索引不符");

const notices = new Map();
for (const target of ["browser", "server", "tools"]) {
  notices.set(target, read(`docs/licenses/${target}.txt`));
}
for (const [key, row] of reviewed) {
  const targets = [...row.files.matchAll(/\((browser|server|tools)\.txt\)/g)];
  assert(targets.length, `未指定声明位置 ${key}`);
  for (const [, target] of targets) {
    assert(notices.get(target).includes(`${key} · `), `声明未覆盖 ${key} ${target}`);
  }
}

const iconFiles = [];
for (const folder of ["packages/ui/src/icons", "docs/design/d/icons"]) {
  for (const file of readdirSync(join(root, folder)).sort()) {
    const path = `${folder}/${file}`;
    const content = read(path);
    if (file.endsWith(".svg")) {
      assert(
        content.startsWith("<!-- @license lucide-static v0.468.0 - ISC -->"),
        `图标来源 ${file}`,
      );
    } else {
      assert(["LICENSE", "LICENSE-Feather"].includes(file), `核对新增图标文件 ${path}`);
      assert(notices.get("browser").includes(content.trim()), `网页缺少图标许可 ${path}`);
    }
    iconFiles.push([path, hash(content)]);
  }
}
const actual = {
  lock: hash(lock),
  declarations: hash(JSON.stringify(declarations.sort())),
  icons: hash(JSON.stringify(iconFiles)),
  index: hash(inventory),
  ...Object.fromEntries([...notices].map(([key, value]) => [key, hash(value)])),
};
if (flags.has("--print")) {
  console.log(JSON.stringify(actual, null, 2));
} else {
  const expected = json("scripts/licenses/review.json");
  for (const [key, value] of Object.entries(actual)) {
    assert.equal(value, expected[key], `变更需重新审阅 ${key}`);
  }
  console.log(
    "许可索引通过，锁定 " +
      reviewed.size +
      " 项，工作区直接依赖 " +
      direct.size +
      " 项，图标 " +
      iconFiles.filter(([key]) => key.endsWith(".svg")).length +
      " 个。",
  );
}

if (flags.has("--installed")) {
  const store = "node_modules/.pnpm";
  const dirs = readdirSync(join(root, store));
  let count = 0;
  for (const [key, row] of reviewed) {
    if (row.role.startsWith("管理器")) continue;
    const leaf = key.replace("/", "+");
    const dirsForKey = dirs.filter((dir) => dir === leaf || dir.startsWith(`${leaf}_`));
    for (const dir of dirsForKey) {
      const pkg = json(`${store}/${dir}/node_modules/${row.name}/package.json`);
      assert.equal(`${pkg.name}@${pkg.version}`, key, `安装版本不符 ${key}`);
      assert.equal(pkg.license, row.license, `安装包许可不符 ${key}`);
    }
    if (dirsForKey.length) count++;
    else assert(!direct.has(key) && !row.files.includes("server.txt"), `缺少必查安装包 ${key}`);
  }
  console.log(`已核对本机 ${count} 个锁定包的名称、版本及许可。`);
}

if (flags.has("--browser")) {
  const { build } = await import("vite");
  const output = new Set();
  const virtual = new Set();
  const paths = new Set();
  const expected = new Set(
    [...reviewed].filter(([, row]) => row.files.includes("网页脚本")).map(([key]) => key),
  );
  await build({
    configFile: join(root, "vite.four.config.mjs"),
    mode: "six",
    logLevel: "warn",
    build: { write: false },
    plugins: [
      {
        name: "check-browser-licenses",
        generateBundle(_, bundle) {
          for (const item of Object.values(bundle)) {
            if (item.type !== "chunk") continue;
            for (const [id, meta] of Object.entries(item.modules)) {
              if (meta.renderedLength === 0) continue;
              if (id.startsWith("\0")) {
                virtual.add(id.slice(1));
                continue;
              }
              if (!id.includes("node_modules")) continue;
              let dir = dirname(id.split("?")[0]);
              let key;
              while (dir.includes("node_modules")) {
                const path = join(dir, "package.json");
                if (existsSync(path)) {
                  const pkg = JSON.parse(readFileSync(path, "utf8"));
                  if (pkg.name && pkg.version) {
                    key = `${pkg.name}@${pkg.version}`;
                    break;
                  }
                }
                dir = dirname(dir);
              }
              assert(key && expected.has(key), `网页出现未审阅的模块 ${key ?? "无法定位包"}`);
              output.add(key);
              paths.add(`${key}/${id.slice(dir.length + 1).replaceAll("\\", "/")}`);
            }
          }
        },
      },
    ],
  });
  assert.deepEqual(output, expected, "实际输出的第三方包已变化");
  assert.deepEqual(
    virtual,
    new Set([
      "plugin-vue:export-helper",
      "rolldown/runtime.js",
      "vite/modulepreload-polyfill.js",
      "vite/preload-helper.js",
    ]),
    "构建辅助代码已变化",
  );
  const fingerprint = hash([...paths].sort().join("\n"));
  if (flags.has("--print")) console.log("modules", fingerprint);
  else assert.equal(fingerprint, json("scripts/licenses/review.json").modules, "需复核网页模块");
  console.log(`六款网页包含 ${output.size} 个 npm 包的 ${paths.size} 个输出模块。`);
}

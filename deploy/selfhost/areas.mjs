// 只处理由本应用创建的区域与常驻面板绑定。邀请、临时开关及写锁不恢复。
import { chmodSync, chownSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { parseDeployment } from "../../packages/core/dist/deployment.js";

function need(ok) {
  if (!ok) throw Error();
}
function run() {
  const { applicationId, guildId } = parseDeployment(
    JSON.parse(readFileSync("/run/secrets/deployment", "utf8")),
  );
  const prefix = applicationId + "-" + guildId;
  const areas = prefix + ".areas.json";
  const panel = new RegExp("^" + prefix + "-([1-9][0-9]{0,19})\\.panel(\\.replacing)?$");
  const id = (x) =>
    typeof x === "string" && /^[1-9]\d{0,19}$/.test(x) && BigInt(x) <= 18446744073709551615n;
  const folder = "/data/";
  const limit = 4 * 1024 ** 2;
  const check = (files) => {
    need(
      files &&
        typeof files === "object" &&
        !Array.isArray(files) &&
        Object.keys(files).length <= 4096,
    );
    let size = 0;
    for (const [name, value] of Object.entries(files)) {
      need(typeof value === "string");
      size += Buffer.byteLength(value);
      need(size <= limit);
      if (name === areas) {
        const data = JSON.parse(value);
        const keys = Object.keys(data);
        const lists = ["allowedIds", "excludedIds", "ownerIds", "forumIds", "textIds"];
        const fields = new Set(["applicationId", "guildId", ...lists]);
        // 合法键名及纯数字 ID 不含冒号。每个键仅有一个分隔符，拒绝 JSON.parse 覆盖的重名键。
        need(
          keys.every((key) => fields.has(key)) &&
            value.split(":", keys.length + 2).length === keys.length + 1 &&
            data.guildId === guildId &&
            data.applicationId === applicationId &&
            Array.isArray(data.allowedIds) &&
            Array.isArray(data.excludedIds),
        );
        const seen = new Set();
        for (const key of lists) {
          if (!Object.hasOwn(data, key)) continue;
          const ids = data[key];
          need(Array.isArray(ids));
          for (const item of ids) {
            need(id(item) && !seen.has(item));
            seen.add(item);
          }
        }
      } else {
        const m = panel.exec(name);
        need(m && id(m[1]) && (!value || (value.endsWith("\n") && id(value.slice(0, -1)))));
        if (m[2]) need(files[name.slice(0, -10)]);
      }
    }
    return files;
  };
  const list = () => {
    let total = 0;
    return readdirSync(folder)
      .filter((n) => n === areas || panel.test(n))
      .sort()
      .map((name) => {
        const st = lstatSync(folder + name, { bigint: true });
        total += Number(st.size);
        need(
          st.uid === 1000n &&
            st.isFile() &&
            st.nlink === 1n &&
            (st.mode & 63n) === 0n &&
            total <= limit,
        );
        return [name, String(st.ino), String(st.mtimeNs), String(st.ctimeNs)];
      });
  };
  const read = () => {
    const before = list();
    const files = check(
      Object.fromEntries(before.map(([n]) => [n, readFileSync(folder + n, "utf8")])),
    );
    need(JSON.stringify(list()) === JSON.stringify(before));
    return files;
  };
  const action = process.argv[2];
  if (action === "empty") return need(readdirSync(folder).length === 0);
  if (action === "read") return process.stdout.write(JSON.stringify(read()));
  const files = check(JSON.parse(readFileSync(0, "utf8")));
  if (action === "check") return;
  need(action === "restore" && readdirSync(folder).length === 0);
  chownSync(folder, 1000, 1000);
  chmodSync(folder, 0o700);
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
  for (const [name, text] of Object.entries(files))
    writeFileSync(folder + name, text, { mode: 0o600, flag: "wx" });
  const restored = read();
  need(
    Object.keys(files).length === Object.keys(restored).length &&
      Object.keys(files).every((n) => restored[n] === files[n]),
  );
}
try {
  run();
} catch {
  console.error("区域或面板数据未通过完整性检查");
  process.exitCode = 1;
}

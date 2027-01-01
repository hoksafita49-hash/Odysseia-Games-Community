// 只处理本应用的区域、常驻面板和小游戏存档。邀请、临时开关及写锁不恢复。
import { chmodSync, chownSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// biome-ignore lint/style/noRestrictedImports: 使用同一运行镜像内的 Bot 校验规则。
import { isId } from "../../apps/bot/dist/config.js";
// biome-ignore lint/style/noRestrictedImports: 使用同一运行镜像内的 Bot 校验规则。
import { isGameAccess } from "../../apps/bot/dist/mystery/access.js";
// biome-ignore lint/style/noRestrictedImports: 参数校验与同版 Bot 打开存档时保持一致。
import { isParameters } from "../../apps/bot/dist/mystery/parameters.js";
// biome-ignore lint/style/noRestrictedImports: 自托管启动器在未安装工作区依赖的宿主或独立镜像中直接加载对应版本。
import { parseDeployment } from "../../packages/core/dist/deployment.js";

function need(ok) {
  if (!ok) throw Error();
}
const gameFiles = new Set(["game-access.json", "mystery.json"]);
const limit = 16 * 1024 ** 2;
function dictionary(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function checkGame(name, text, applicationId, guildId) {
  const state = JSON.parse(text);
  // 两份文件均由 Bot 使用 JSON.stringify 原子写入。拒绝重名键被解析器吞掉的存档。
  need(dictionary(state) && JSON.stringify(state) === text.trim());
  if (name === "game-access.json") return need(isGameAccess(state));
  const maps = ["rooms", "locks", "garbage", "book"];
  const lists = ["names", "recent", "audit"];
  const keys = new Set([
    ...maps,
    ...lists,
    "app",
    "guild",
    "version",
    "nextCheck",
    "mutes",
    "parameters",
  ]);
  need(
    Object.keys(state).every((key) => keys.has(key)) &&
      state.version === 1 &&
      state.app === applicationId &&
      state.guild === guildId &&
      Number.isSafeInteger(state.nextCheck) &&
      state.nextCheck >= 0 &&
      maps.every((key) => dictionary(state[key])) &&
      lists.every((key) => Array.isArray(state[key])) &&
      state.names.every((value) => typeof value === "string"),
  );
  const { book, parameters, mutes = {} } = state;
  need(
    Object.keys(book).length === 2 &&
      dictionary(book.players) &&
      dictionary(book.receipts) &&
      Object.entries(book.players).every(([user, row]) => isId(user) && dictionary(row)) &&
      Object.values(book.receipts).every((v) => v === true),
  );
  need(parameters === undefined || isParameters(parameters));
  need(
    dictionary(mutes) &&
      Object.entries(mutes).every(
        ([user, item]) =>
          isId(user) &&
          dictionary(item) &&
          ["duel", "devil", "pressure"].includes(item.game) &&
          Number.isSafeInteger(item.segment) &&
          item.segment >= 0,
      ),
  );
}
function run() {
  const { applicationId, guildId } = parseDeployment(
    JSON.parse(readFileSync("/run/secrets/deployment", "utf8")),
  );
  const prefix = applicationId + "-" + guildId;
  const areas = prefix + ".areas.json";
  const panel = new RegExp("^" + prefix + "-([1-9][0-9]{0,19})\\.panel(\\.replacing)?$");
  const folder = "/data/";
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
      if (gameFiles.has(name)) {
        checkGame(name, value, applicationId, guildId);
      } else if (name === areas) {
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
            need(isId(item) && !seen.has(item));
            seen.add(item);
          }
        }
      } else {
        const m = panel.exec(name);
        need(m && isId(m[1]) && (!value || (value.endsWith("\n") && isId(value.slice(0, -1)))));
        if (m[2]) need(files[name.slice(0, -10)]);
      }
    }
    need(Buffer.byteLength(JSON.stringify(files)) <= limit);
    return files;
  };
  const list = () => {
    let total = 0;
    return readdirSync(folder)
      .filter((n) => n === areas || panel.test(n) || gameFiles.has(n))
      .sort()
      .map((name) => {
        const st = lstatSync(folder + name, { bigint: true });
        total += Number(st.size);
        need(
          st.uid === 1000n &&
            st.isFile() &&
            st.nlink === 1n &&
            (st.mode & 63n) === 0n &&
            (!gameFiles.has(name) || (st.mode & 0o777n) === 0o600n) &&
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
  console.error("区域、面板或小游戏数据未通过完整性检查");
  process.exitCode = 1;
}

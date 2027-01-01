import assert from "node:assert/strict";
import { fill } from "./players.mjs";
import { localTable, origin } from "./site.mjs";

const sizes = process.argv.slice(2);
assert.ok(sizes.length <= 1 && (!sizes.length || ["5", "8"].includes(sizes[0])));
const { qa, close } = await localTable({ solo: true });
const groups = [];
async function stop() {
  for (const g of groups) g.close();
  await close();
}
try {
  let next = 1;
  for (const n of sizes.length ? sizes : ["5", "8"]) {
    const users = [];
    for (let i = 1; i < Number(n); i++) users.push(await qa.login(next++));
    groups.push(await fill({ url: origin, origin, game: "fh" + n, users }));
  }
  console.log(
    "本机临时试玩",
    origin,
    "选择烽火三国",
    sizes[0] ?? "5 或 8",
    "人，点创建房间 → 创建免费房间，等合成玩家入座后点准备。关闭时按 Ctrl+C。",
  );
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (e) {
  await stop();
  throw e;
}

// 只解析各包拥有的测试入口。先注册脚本各自的传输和身份替身，再按需加载。
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const d1 = createRequire(new URL("../../games/doudizhu/package.json", import.meta.url));
const m1 = createRequire(new URL("../../games/mahjong/package.json", import.meta.url));
const web = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const server = createRequire(new URL("../../apps/server/package.json", import.meta.url));

export const d1Fixture = () => d1("./test/fixtures.ts");
export const m1Fixture = () => m1("./test/standard/fixture.ts");
export const vueUrl = () => pathToFileURL(web.resolve("vue")).href;
export const loadClub = () => web("./test/free-client-api.mjs").loadClub();
export const loadLive = () => web("./test/free-client-api.mjs").loadLive();
export const loadRooms = () => server("./test/free-realtime-api.mjs").loadRooms();

// 与六款互斥，由同一 Gateway 和维护单元启动。
import { sevenBot } from "./friend-linux.mjs";

export { botTask } from "./friend-linux.mjs";

if (import.meta.main) await sevenBot();

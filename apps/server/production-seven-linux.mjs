// 仅由七款 008 发行包携带，沿用同一受保护的服务单元。
import { productionSeven as production } from "./production-linux.mjs";

export { production };

if (import.meta.main) await production();

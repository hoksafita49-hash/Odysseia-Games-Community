import type { inspectUnplayed } from "./doudizhu-v2-count.js";
import type { MAction, MahjongView, ResponseOption, Suit } from "./table-views.js";

// Vue 严格模板核对牌桌属性。只接收对应投影值和当前显示状态。
declare module "vue" {
  interface HTMLAttributes {
    "data-watch-table"?: true;
    "data-watch-epoch"?: number;
    "data-watch-version"?: number;
    "data-game"?: import("./watch-table.js").WatchPacket["game"];
    "data-stage"?: MahjongView["stage"];
    "data-reason"?: Extract<ReturnType<typeof inspectUnplayed>, string>;
    "data-route"?: MahjongView["direction"];
    "data-reduced"?: boolean;
    "data-missing"?: Suit | undefined;
    "data-win"?: string | undefined;
    "data-title"?: string;
  }
  interface ButtonHTMLAttributes {
    "data-suit"?: Suit | undefined;
    "data-move"?: MAction["kind"] | ResponseOption["kind"];
  }
  interface ImgHTMLAttributes {
    "data-temporary"?: "true" | undefined;
  }
}

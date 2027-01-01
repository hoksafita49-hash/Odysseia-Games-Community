// 仅供隔离浏览器验收。此入口不导入引擎、轨迹、网络客户端或生产应用。
import { createApp, h, nextTick, shallowRef } from "vue";
import DoudizhuTable from "../src/DoudizhuTable.vue";
import MahjongTable from "../src/MahjongTable.vue";
import type {
  ChessAction,
  ChessView,
  DAction,
  DView,
  MAction,
  MahjongView,
} from "../src/table-views.js";
import XiangqiTable from "../src/XiangqiTable.vue";
import "@odysseia/ui";
import "../src/entry.css";

type Frame =
  | { game: "d1"; view: DView }
  | { game: "x1"; view: ChessView }
  | { game: "m1"; view: MahjongView }
  | { game: "m2"; view: MahjongView };

type Intent =
  | ChessAction
  | { gameId: string; expectedVersion: number; action: DAction }
  | { gameId: string; expectedVersion: number; action: MAction };

interface StateBrowser {
  show(frame: Frame): Promise<void>;
  drain(): Intent[];
}

declare global {
  interface Window {
    __odState: StateBrowser;
  }
}

const current = shallowRef<Frame>();
const pending: Intent[] = [];
const allowed: readonly ("resign" | "offerDraw" | "requestUndo")[] = [];

let rendering = false;

// 组件提交的首参可能引用 Vue 响应式对象。
// 合成命令为 JSON 数据，立即复制，不保留组件引用或拒绝回调。
function submit(intent: Intent) {
  const copy: Intent = JSON.parse(JSON.stringify(intent));
  pending.push(copy);
}

function renderTable(frame: Frame) {
  switch (frame.game) {
    case "d1":
      return h(DoudizhuTable, {
        view: frame.view,
        onSubmit: submit,
      });

    case "x1":
      return h(XiangqiTable, {
        view: frame.view,
        allowed,
        onSubmit: submit,
      });

    case "m1":
    case "m2":
      return h(MahjongTable, {
        view: frame.view,
        onSubmit: submit,
      });
  }
}

const app = createApp({
  setup() {
    return () =>
      h(
        "main",
        {
          class: "state-browser",
          style: {
            position: "relative",
            display: "flex",
            flexDirection: "column",
            height: "100dvh",
            minWidth: "0",
            minHeight: "0",
            color: "#fff8dd",
            background: "#123e33",
            padding:
              "env(safe-area-inset-top) env(safe-area-inset-right) " +
              "env(safe-area-inset-bottom) env(safe-area-inset-left)",
          },
        },
        current.value ? [renderTable(current.value)] : [],
      );
  },
});

app.mount("#app");

function paint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

const bridge: StateBrowser = {
  async show(frame) {
    if (rendering) throw Error("上一帧尚未完成更新");
    if (typeof frame?.view?.gameId !== "string") {
      throw Error("缺少有效展示投影");
    }

    if (current.value && current.value.game !== frame.game) {
      throw Error("同一隔离页面不可切换玩法");
    }

    if (frame.game === "m1" && frame.view.variant !== "大众麻将") {
      throw Error("大众麻将投影类型不符");
    }
    if (frame.game === "m2" && frame.view.variant !== "四川麻将") {
      throw Error("四川麻将投影类型不符");
    }

    rendering = true;
    try {
      // 整帧替换，不能合并旧字段。尤其不能把本人字段留给下一帧观战。
      // 同一玩法始终使用原 Vue 子组件，不以版本、席位或局号作为 key。
      current.value = frame;

      await nextTick();
      await document.fonts.ready;
      await paint();
      await paint();

      const table = document.querySelector("#app .surface");
      if (!(table instanceof HTMLElement)) throw Error("牌桌未挂载");
      if (!table.getClientRects().length) throw Error("牌桌未完成布局");
    } finally {
      rendering = false;
    }
  },

  drain() {
    return pending.splice(0);
  },
};

Object.defineProperty(window, "__odState", {
  value: Object.freeze(bridge),
  configurable: false,
  enumerable: false,
  writable: false,
});

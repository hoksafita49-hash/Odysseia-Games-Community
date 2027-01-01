import type { InjectionKey } from "vue";

// 只描述大厅可选的免费私房。时限、房间号、局号和准入均由房间层决定。
export const freeGames = [
  { id: "D1", name: "斗地主", seats: 3, col: 0, row: 1 },
  { id: "X1", name: "中国象棋", seats: 2, col: 1, row: 1 },
  { id: "M1", name: "大众麻将", seats: 4, col: 0, row: 2 },
  { id: "M2", name: "四川麻将", seats: 4, col: 1, row: 2 },
  { id: "FUSE", name: "炸弹猫", seats: "2–5", col: 1, row: 0 },
  { id: "FOG", name: "骗子酒馆", seats: 4, col: 0, row: 0 },
] as const;

export type FreeGame = (typeof freeGames)[number];
export type FreeGameId = FreeGame["id"];

// 组件宿主的本地接口，不直接生成 Socket 命令。opened 后宿主负责切换页面。
// 仅确定未创建才返回 declined。结果未知时由宿主同步，不允许本组件重投。
export interface FreeRoomHost {
  readonly available: readonly FreeGameId[];
  readonly preview?: boolean;
  readonly createWait?: number;
  readonly createError?: string;
  open(game: FreeGameId): Promise<"opened" | "declined" | "unknown">;
}
export const freeRoomKey: InjectionKey<FreeRoomHost> = Symbol("免费私人房间");

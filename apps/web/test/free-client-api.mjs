// 重连脚本只使用会话，不能提前装载大厅、样式和组件。
export const loadLive = () => import("../src/live.ts");
export const loadClub = () => import("../src/launch-main.ts");

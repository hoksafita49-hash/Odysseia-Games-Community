import type { Seat } from "@odysseia/game-sdk";

// 仅用于上手离席等异常重发。两案待确认，不能由房主或客户端指定。
export function redealFirst(first: Seat, alive: Seat[], option: "retain" | "rotate"): Seat {
  if (option === "retain" && alive.includes(first)) return first;
  const next = alive.find((seat) => seat > first) ?? alive[0];
  if (next === undefined) throw new Error("重发缺少存活席");
  return next;
}

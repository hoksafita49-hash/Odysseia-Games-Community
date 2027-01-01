// R0.3 内测权重。整局只在这里换算一次金额，不接触账户。
export type Weight = 1 | 2 | 4 | 8;
export type Dry = "pig" | "cold" | Weight;
export type Fact<S extends number> =
  | { kind: "open" | "added" | "concealed"; seat: S; payer?: S }
  | { kind: "discard" | "rob" | "self"; seat: S; wins: { seat: S; weight: Weight }[] };
type Reason = Fact<number>["kind"] | "refund" | "pig" | "ready";
type Edge<S> = { event: number; from: S; to: S; weight: Weight; reason: Reason; original?: number };

export function settle<S extends number>(
  seats: readonly S[],
  history: readonly Fact<S>[],
  dry?: ReadonlyMap<S, Dry>,
) {
  const active = new Set(seats);
  if (active.size !== 4 || seats.length !== 4) throw Error("必须有四个不同座位");
  const edges: Edge<S>[] = [];
  let event = 0;
  function pay(from: S, to: S, weight: Weight, reason: Reason, original?: number) {
    if (
      from === to ||
      !seats.includes(from) ||
      !seats.includes(to) ||
      ![1, 2, 4, 8].includes(weight)
    )
      throw Error("无效付款");
    edges.push({
      event,
      from,
      to,
      weight,
      reason,
      ...(original === undefined ? {} : { original }),
    });
  }
  for (const fact of history) {
    event++;
    const { seat, kind } = fact;
    if (active.size <= 1 || !active.has(seat)) throw Error("非活跃席事件");
    if ("wins" in fact) {
      if (!fact.wins.length || (kind === "self" && fact.wins.length !== 1))
        throw Error("胡牌批次无效");
      for (const win of fact.wins) {
        if (!active.has(win.seat)) throw Error("重复胡牌");
        if (kind === "self") {
          if (seat !== win.seat) throw Error("自摸席不符");
          for (const other of active) if (other !== seat) pay(other, seat, win.weight, kind);
        } else pay(seat, win.seat, win.weight, kind);
        active.delete(win.seat);
      }
    } else if (kind === "open") {
      if (fact.payer === undefined || !active.has(fact.payer)) throw Error("放杠席无效");
      pay(fact.payer, seat, 2, kind);
    } else
      for (const other of active)
        if (other !== seat) pay(other, seat, kind === "added" ? 1 : 2, kind);
  }
  if (dry) {
    if (active.size <= 1 || active.size !== dry.size || [...active].some((s) => !dry.has(s)))
      throw Error("荒牌分类不完整");
    event++;
    // 只反向登记未听者与花猪收过的杠，原付款人可能已经胡牌。
    edges.forEach(({ event: original, from, to, reason, weight }) => {
      if (
        (reason === "open" || reason === "added" || reason === "concealed") &&
        (dry.get(to) === "pig" || dry.get(to) === "cold")
      )
        pay(to, from, weight, "refund", original);
    });
    event++;
    for (const s of active)
      if (dry.get(s) === "pig")
        for (const t of seats) if (dry.get(t) !== "pig") pay(s, t, 8, "pig");
    event++;
    for (const s of active)
      if (dry.get(s) === "cold")
        for (const [t, w] of dry) if (typeof w === "number") pay(s, t, w, "ready");
  } else if (active.size > 1 && history.length) throw Error("未结清的血战");
  const transfers = edges.map((edge) => ({ ...edge, amount: 50 * edge.weight }));
  const N = seats.map((s) =>
    transfers.reduce((net, e) => net + (e.to === s ? e.amount : e.from === s ? -e.amount : 0), 0),
  );
  if (N.reduce((a, b) => a + b, 0) !== 0) throw Error("净额不守恒");
  return { N, d: 1, transfers };
}

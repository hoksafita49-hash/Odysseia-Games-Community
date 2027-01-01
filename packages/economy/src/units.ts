import { check, type Game, policy, type Theory } from "./settlement.js";

type Pair = { from: number; to: number };
type WeightEdge = Pair & { numerator: string; capped: number };
type AmountEdge = Pair & { amount: number; weight: number };
type Origin = { gameId: string; ruleVersion: string; mode: string };
type D1 = Origin & {
  amountKind: "weight";
  denominator: string;
  seatOrder: readonly number[];
  netNumerators: readonly string[];
  edges: readonly WeightEdge[];
  landlord: number | null;
  basis: string;
};
type M2 = Origin & {
  game: string;
  d: number;
  seats: readonly number[];
  N: readonly number[];
  transfers: readonly AmountEdge[];
};
export type EngineAmounts = D1 | (M2 & { amountKind: "coins" });

// 仅保留计价所需字段。原始事件和终局版本由服务端证据引用，不能将手牌等整份结果写入账本。
export function projectResult(result: D1 | M2): EngineAmounts {
  const { gameId, ruleVersion, mode } = result;
  if ("netNumerators" in result) {
    check(
      ruleVersion === "D1-R0.3" &&
        mode === "coin" &&
        result.amountKind === "weight" &&
        !("N" in result),
      "不支持的权重来源",
    );
    const { seatOrder, netNumerators, denominator, landlord, basis } = result;
    check(
      Array.isArray(seatOrder) && Array.isArray(netNumerators) && Array.isArray(result.edges),
      "斗地主结果格式无效",
    );
    return {
      gameId,
      ruleVersion,
      mode,
      amountKind: "weight",
      seatOrder: [...seatOrder],
      netNumerators: [...netNumerators],
      denominator,
      landlord,
      basis,
      edges: result.edges.map(({ from, to, numerator, capped }) => ({
        from,
        to,
        numerator,
        capped,
      })),
    };
  }
  // M2 的 N 和每条付款金额已包含基础单位。旧版可缺少 unit，新版只接受 amount。
  check(
    ruleVersion === "M2-R0.3" &&
      mode === "coins" &&
      result.game === "sichuan" &&
      (!("unit" in result) || result.unit === "amount") &&
      (!("amountKind" in result) || result.amountKind === "coins"),
    "不支持的金额来源",
  );
  check(
    Array.isArray(result.seats) && Array.isArray(result.N) && Array.isArray(result.transfers),
    "四川麻将结果格式无效",
  );
  return {
    gameId,
    ruleVersion,
    mode,
    game: result.game,
    amountKind: "coins",
    seats: [...result.seats],
    N: [...result.N],
    d: result.d,
    transfers: result.transfers.map(({ from, to, amount, weight }) => ({
      from,
      to,
      amount,
      weight,
    })),
  };
}

export function checkVersion(game: Game, rules: string, simulation: boolean) {
  check(
    simulation
      ? rules === "v1"
      : (game === "D1" && rules === "D1-R0.3") || (game === "M2" && rules === "M2-R0.3"),
    "玩法与计价版本不匹配",
  );
}

function seatOrder(seats: readonly number[], n: number) {
  check(
    Array.isArray(seats) && seats.length === n && Array.from(seats).every((s, i) => i === s),
    "引擎席序不匹配",
  );
}
function transfer(net: bigint[], { from, to }: Pair, amount: bigint) {
  const a = net[from],
    b = net[to];
  check(
    Number.isInteger(from) &&
      Number.isInteger(to) &&
      from !== to &&
      a !== undefined &&
      b !== undefined,
    "付款席位无效",
  );
  net[from] = a - amount;
  net[to] = b + amount;
}

// 只在此处从权重折算金币。下游整数缩放只接受已计价的精确净额。
export function coinTheory(match: string, rules: string, input: Theory | EngineAmounts): Theory {
  if (rules === "v1") {
    check(
      "numerators" in input && !("amountKind" in input) && !("ruleVersion" in input),
      "仅限隔离金额样本",
    );
    return input;
  }
  check(
    "amountKind" in input && input.gameId === match && input.ruleVersion === rules,
    "缺少原局计价依据",
  );
  if (rules === "D1-R0.3") {
    check(
      input.amountKind === "weight" && input.mode === "coin" && input.denominator === "1",
      "斗地主权重或单位错误",
    );
    seatOrder(input.seatOrder, 3);
    const net = [0n, 0n, 0n];
    const farmers = new Set<number>();
    check(input.basis === (input.edges.length ? "transfers" : "noPayment"), "付款依据不符");
    for (const edge of input.edges) {
      const { from, to, capped, numerator } = edge;
      check([1, 2, 4, 8, 16].includes(capped) && numerator === String(capped), "农民边倍率不合法");
      check(from === input.landlord || to === input.landlord, "缺少地主边");
      check(
        (from === input.landlord) === (input.edges[0]?.from === input.landlord),
        "地主付款方向不一致",
      );
      const farmer = from === input.landlord ? to : from;
      check(!farmers.has(farmer), "重复农民边");
      farmers.add(farmer);
      transfer(net, edge, BigInt(capped));
    }
    check(
      input.netNumerators.length === 3 && net.every((v, i) => input.netNumerators[i] === String(v)),
      "权重与付款边不符",
    );
    return { numerators: net.map((v) => v * policy.unit), denominator: 1n };
  }
  check(
    rules === "M2-R0.3" &&
      input.amountKind === "coins" &&
      input.mode === "coins" &&
      input.game === "sichuan" &&
      input.d === 1,
    "四川麻将单位或版本错误",
  );
  seatOrder(input.seats, 4);
  const net = [0n, 0n, 0n, 0n];
  for (const edge of input.transfers) {
    check(
      [1, 2, 4, 8].includes(edge.weight) &&
        Number.isSafeInteger(edge.amount) &&
        BigInt(edge.amount) === policy.unit * BigInt(edge.weight),
      "金额与权重不符",
    );
    transfer(net, edge, BigInt(edge.amount));
  }
  check(
    input.N.length === 4 &&
      net.every((v, i) => Number.isSafeInteger(input.N[i]) && Number(v) === input.N[i]),
    "金额与付款边不符",
  );
  return { numerators: net, denominator: 1n };
}

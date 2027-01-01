import {
  type Board,
  bySeat,
  type Input,
  type RecordItem,
  type Seat,
  seats,
  type Three,
} from "./model.js";

const edgeLimit = 16;
type Spring = "spring" | "reverseSpring" | null;
export function springFor(landlord: Seat, winner: Seat, plays: Three<number>): Spring {
  if (winner === landlord)
    return seats.every((s) => s === landlord || plays[s] === 0) ? "spring" : null;
  return plays[landlord] === 1 ? "reverseSpring" : null;
}

function sources(history: RecordItem[], landlord: Seat, farmer: Seat) {
  const ids: string[] = [];
  for (const fact of history) {
    if (fact.type === "reveal") {
      for (const seat of [landlord, farmer]) if (fact.choices[seat]) ids.push(`${fact.id}/${seat}`);
    } else if (
      (fact.type === "rob" && fact.yes) ||
      (fact.type === "play" && (fact.pattern.kind === "bomb" || fact.pattern.kind === "rocket")) ||
      fact.type === "spring" ||
      fact.type === "reverseSpring"
    )
      ids.push(fact.id);
  }
  return ids;
}

export function factors({ landlord, history }: Board) {
  if (landlord === null) return [];
  return seats
    .filter((s) => s !== landlord)
    .map((farmer) => {
      const factorSources = sources(history, landlord, farmer);
      const raw = 2 ** factorSources.length;
      return { farmer, raw, capped: Math.min(edgeLimit, raw), factorSources };
    });
}

export function settle(
  input: Input,
  board: Board,
  finisher: Seat | null,
  leaving: Seat[],
  spring: Spring,
) {
  const { landlord, plays, history, version } = board;
  const landlordLeft = landlord !== null && leaving.includes(landlord);
  const bothLeft = landlordLeft && leaving.length > 1;
  const landlordWon = finisher === null ? !landlordLeft : finisher === landlord;
  const side = landlord === null || bothLeft ? null : landlordWon ? "landlord" : "farmers";
  const protectedSeat =
    side === "landlord" && leaving.length === 1
      ? (seats.find((s) => s !== landlord && !leaving.includes(s)) ?? null)
      : null;
  const outcomes = bySeat((seat) => {
    const excluded = seat === protectedSeat || (side === null && !leaving.includes(seat));
    const won = side !== null && !excluded && (seat === landlord) === (side === "landlord");
    return {
      seat,
      role: landlord === null ? "unknown" : seat === landlord ? "landlord" : "farmer",
      protected: seat === protectedSeat,
      left: leaving.includes(seat),
      winsDelta: won ? 1 : 0,
      gamesDelta: excluded ? 0 : 1,
    };
  });
  const net = bySeat(() => 0);
  const multipliers = factors(board);
  const endId = `${input.gameId}/终局`;
  const edges = multipliers.flatMap((factor) => {
    const { farmer, capped } = factor;
    if (side === null || landlord === null || farmer === protectedSeat) return [];
    const [from, to] =
      side === "landlord" ? ([farmer, landlord] as const) : ([landlord, farmer] as const);
    net[from] -= capped;
    net[to] += capped;
    return [{ ...factor, edgeId: `${endId}/${farmer}`, from, to, numerator: String(capped) }];
  });
  return {
    ...input,
    endId,
    version,
    seatOrder: [...seats],
    landlord,
    finisher,
    side,
    spring,
    plays,
    leaving,
    reason: finisher === null ? "leave" : "empty",
    outcomes,
    history,
    multipliers,
    basis: edges.length ? "transfers" : "noPayment",
    edges,
    amountKind: "weight" as const,
    denominator: "1" as const,
    netNumerators: net.map(String),
  };
}
export type Result = ReturnType<typeof settle>;

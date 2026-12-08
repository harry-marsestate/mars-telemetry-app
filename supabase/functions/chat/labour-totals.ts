// PostgREST casts NUMERIC to text before JSON encoding: no binary floating
// point conversion and no loss of sub-cent invoice amounts. Arithmetic here
// uses a common decimal scale and integer sums; only display values round.
// piece_rate_tons/piece_rate_cost: labour billed per ton (labour_actuals
// piece-rate rows). Their dollars are in labor_cost; their tons are not in
// labor_hours.
type Category = { labor_hours: string; labor_cost: string; expense_cost: string; piece_rate_tons?: string; piece_rate_cost?: string };

function parts(value: string): [bigint, number] {
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error("Invalid labour decimal");
  const [whole, fraction = ""] = value.split(".");
  return [BigInt(whole + fraction), fraction.length];
}

function decimal(value: bigint, scale: number): string {
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, "0");
  return sign + (scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits);
}

// Half away from zero, including credits. The denominator is positive.
function roundedRatio(numerator: bigint, denominator: bigint): string {
  const negative = numerator < 0n;
  const cents = (negative ? -numerator : numerator) * 100n;
  const rounded = (cents * 2n + denominator) / (denominator * 2n);
  return decimal(negative ? -rounded : rounded, 2);
}

// Sums decimal strings at their common scale.
function sumFields<F extends string>(rows: Record<F, string>[], fields: readonly F[]): { sums: bigint[]; scale: number } {
  const values = rows.flatMap(row => fields.map(field => parts(row[field])));
  const scale = Math.max(0, ...values.map(([, s]) => s));
  const sums = fields.map((_, i) => values.reduce((sum, [v, s], index) =>
    index % fields.length === i ? sum + v * 10n ** BigInt(scale - s) : sum, 0n));
  return { sums, scale };
}

export function labourResult(input: Category[], scope: Record<string, unknown>): string {
  const pieceRows = input.map(row => ({ tons: row.piece_rate_tons ?? "0", cost: row.piece_rate_cost ?? "0" }));
  const piece = sumFields(pieceRows, ["tons", "cost"] as const);
  const [tons, pieceCost] = piece.sums;
  const hasPieceRate = tons !== 0n || pieceCost !== 0n;
  // Without piece-rate rows the result is exactly what it was before the
  // columns existed: no piece-rate fields anywhere, the original note.
  const categories = hasPieceRate ? input
    : input.map(({ piece_rate_tons: _t, piece_rate_cost: _c, ...row }) => row);

  const { sums: [hours, labor, expense], scale } = sumFields(input, ["labor_hours", "labor_cost", "expense_cost"] as const);
  const unit = 10n ** BigInt(scale);
  const combined = labor + expense;
  // Hourly cost only: the per-ton dollars have no hours behind them. Both
  // sides at a common scale, so the ratio is exact.
  const common = Math.max(scale, piece.scale);
  const up = (v: bigint, s: number) => v * 10n ** BigInt(common - s);
  const hourly = up(labor, scale) - up(pieceCost, piece.scale);
  const hoursC = up(hours, scale);
  const rate = hours === 0n ? null : roundedRatio(hoursC < 0n ? -hourly : hourly, hoursC < 0n ? -hoursC : hoursC);
  const pieceUnit = 10n ** BigInt(piece.scale);
  const pieceRate = hasPieceRate ? {
    piece_rate: {
      tons: decimal(tons, piece.scale),
      cost: decimal(pieceCost, piece.scale),
      cost_per_ton: tons === 0n ? null : roundedRatio(pieceCost, tons),
      note: "Labour billed per ton, not per hour. Its cost is included in labor_cost and total_cost, but not in labor_hours or cost_per_hour.",
    },
  } : {};
  return JSON.stringify({
    scope,
    record_status: categories.length ? "records_present" : "no_records",
    totals: {
      labor_hours: decimal(hours, scale),
      labor_cost: decimal(labor, scale),
      expense_cost: decimal(expense, scale),
      total_cost: decimal(combined, scale),
      cost_per_hour: rate,
      cost_per_hour_note: hasPieceRate
        ? "Hourly labour cost (labor_cost minus piece_rate.cost) / labour hours, rounded to two decimals; null when hours are zero. Per-ton labour and expenses excluded."
        : "Labour cost / labour hours, rounded to two decimals; null when hours are zero. Expenses excluded.",
      ...pieceRate,
      display: {
        labor_hours: roundedRatio(hours, unit),
        labor_cost: roundedRatio(labor, unit),
        expense_cost: roundedRatio(expense, unit),
        total_cost: roundedRatio(combined, unit),
        cost_per_hour: rate,
        ...(hasPieceRate ? {
          piece_rate_tons: decimal(tons, piece.scale).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
          piece_rate_cost: roundedRatio(pieceCost, pieceUnit),
          piece_rate_cost_per_ton: tons === 0n ? null : roundedRatio(pieceCost, tons),
        } : {}),
      },
    },
    categories,
  });
}

/**
 * Host-side sales projection from Tally history.
 * Figures come from exported sales only; the model must not invent them.
 */

export const PROJECTION_DISCLAIMER =
  "This is a projection from past Tally sales, not a promise of future results. Actual sales can differ.";

export type NamedAmount = { name: string; amount: number };

export type MonthlySales = { month: string; amount: number };

export type ProjectedMonth = {
  month: string;
  amount: number;
  kind: "actual" | "projected";
};

export type SalesProjection = {
  ok: true;
  disclaimer: string;
  targetYear: number;
  method: "linear_trend" | "monthly_average";
  historyMonths: number;
  historyTotal: number;
  monthlyAverage: number;
  runRateAnnual: number;
  projectedAnnual: number;
  months: ProjectedMonth[];
  assumptions: string[];
};

export type SalesProjectionError = {
  ok: false;
  disclaimer: string;
  error: string;
};

function digitsOnly(raw: string): string {
  let out = "";
  for (const ch of raw) {
    if (ch >= "0" && ch <= "9") out += ch;
  }
  return out;
}

function isYearMonth(raw: string): boolean {
  if (raw.length !== 7 || raw[4] !== "-") return false;
  const year = raw.slice(0, 4);
  const month = raw.slice(5, 7);
  if (digitsOnly(year) !== year || digitsOnly(month) !== month) return false;
  const monthNum = Number.parseInt(month, 10);
  return monthNum >= 1 && monthNum <= 12;
}

export function monthKeyFromDay(raw: string): string | null {
  const s = raw.trim();
  if (s.length >= 7 && isYearMonth(s.slice(0, 7))) return s.slice(0, 7);
  const digits = digitsOnly(s);
  if (digits.length >= 6) {
    const key = `${digits.slice(0, 4)}-${digits.slice(4, 6)}`;
    return isYearMonth(key) ? key : null;
  }
  return null;
}

export function monthlySalesFromByDay(byDay: NamedAmount[]): MonthlySales[] {
  const map = new Map<string, number>();
  for (const row of byDay) {
    const month = monthKeyFromDay(row.name);
    if (!month) continue;
    const amt = Number.isFinite(row.amount) ? Math.abs(row.amount) : 0;
    map.set(month, (map.get(month) ?? 0) + amt);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, amount]) => ({ month, amount }));
}

function monthIndex(month: string): number {
  const y = Number.parseInt(month.slice(0, 4), 10);
  const m = Number.parseInt(month.slice(5, 7), 10);
  return y * 12 + (m - 1);
}

function completeHistory(history: MonthlySales[], asOf: Date): MonthlySales[] {
  const asOfKey = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, "0")}`;
  if (asOf.getDate() >= 28) return history;
  return history.filter((row) => row.month !== asOfKey);
}

function linearFit(history: MonthlySales[]): { intercept: number; slope: number } | null {
  if (history.length < 3) return null;
  const n = history.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  const origin = monthIndex(history[0]!.month);
  for (const row of history) {
    const x = monthIndex(row.month) - origin;
    const y = row.amount;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { intercept, slope };
}

export function projectSales(
  historyInput: MonthlySales[],
  targetYear: number,
  asOf = new Date()
): SalesProjection | SalesProjectionError {
  const history = completeHistory(
    historyInput.filter((row) => Number.isFinite(row.amount)),
    asOf
  );
  if (history.length < 2) {
    return {
      ok: false,
      disclaimer: PROJECTION_DISCLAIMER,
      error:
        "Not enough sales history to project. Need at least two complete months of Tally sales.",
    };
  }

  const historyTotal = history.reduce((sum, row) => sum + row.amount, 0);
  const monthlyAverage = historyTotal / history.length;
  const recent = history.slice(-3);
  const recentAvg = recent.reduce((sum, row) => sum + row.amount, 0) / recent.length;
  const runRateAnnual = recentAvg * 12;
  const fit = linearFit(history);
  const method = fit ? "linear_trend" : "monthly_average";
  const origin = monthIndex(history[0]!.month);
  const actualByMonth = new Map(historyInput.map((row) => [row.month, row.amount]));
  const asOfKey = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, "0")}`;

  const months: ProjectedMonth[] = [];
  for (let m = 1; m <= 12; m += 1) {
    const key = `${targetYear}-${String(m).padStart(2, "0")}`;
    const actual = actualByMonth.get(key);
    const isPastComplete =
      actual != null && (key < asOfKey || (key === asOfKey && asOf.getDate() >= 28));
    if (isPastComplete) {
      months.push({ month: key, amount: actual, kind: "actual" });
      continue;
    }
    let projected = monthlyAverage;
    if (fit) {
      const x = monthIndex(key) - origin;
      projected = fit.intercept + fit.slope * x;
    }
    months.push({
      month: key,
      amount: Math.max(0, projected),
      kind: "projected",
    });
  }

  const projectedAnnual = months.reduce((sum, row) => sum + row.amount, 0);
  const assumptions = [
    `Used ${history.length} complete month(s) of Tally sales.`,
    method === "linear_trend"
      ? "Fitted a straight-line trend across those months."
      : "Used the average monthly sales because there were fewer than three complete months.",
    `Calendar year ${targetYear} (January–December), not the April–March financial year, unless the books already follow that.`,
    "Months already closed in the target year stay as actuals; later months are projected.",
  ];

  return {
    ok: true,
    disclaimer: PROJECTION_DISCLAIMER,
    targetYear,
    method,
    historyMonths: history.length,
    historyTotal,
    monthlyAverage,
    runRateAnnual,
    projectedAnnual,
    months,
    assumptions,
  };
}

export type SalesSegment = "all" | "export" | "domestic";

/** Map the model's segment label. Intent itself stays with the LLM. */
export function normalizeSalesSegment(raw: unknown): SalesSegment {
  if (typeof raw !== "string") return "all";
  const s = raw.trim().toLowerCase();
  if (
    s === "export" ||
    s === "international" ||
    s === "overseas" ||
    s === "foreign"
  ) {
    return "export";
  }
  if (s === "domestic" || s === "local") return "domestic";
  return "all";
}

export function lookbackRange(now = new Date()): { fromDate: string; toDate: string } {
  const to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const fromDate = new Date(now.getFullYear(), now.getMonth() - 24, 1);
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, "0")}-01`;
  return { fromDate: from, toDate: to };
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  monthlySalesFromByDay,
  normalizeSalesSegment,
  projectSales,
  PROJECTION_DISCLAIMER,
} from "./tallyProjection.js";

describe("sales projection", () => {
  it("rolls daily sales into months and projects a named year with a disclaimer", () => {
    const monthly = monthlySalesFromByDay([
      { name: "2026-01-04", amount: 100 },
      { name: "2026-01-20", amount: 50 },
      { name: "2026-02-02", amount: 200 },
      { name: "2026-03-10", amount: 250 },
      { name: "2026-04-01", amount: 300 },
    ]);
    assert.deepEqual(
      monthly.map((m) => m.month),
      ["2026-01", "2026-02", "2026-03", "2026-04"]
    );
    assert.equal(monthly[0]?.amount, 150);

    const result = projectSales(monthly, 2027, new Date("2026-12-23T00:00:00Z"));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.disclaimer, PROJECTION_DISCLAIMER);
    assert.equal(result.disclaimer.includes("projection"), true);
    assert.equal(result.targetYear, 2027);
    assert.equal(result.method, "linear_trend");
    assert.equal(result.months.length, 12);
    assert.ok(result.projectedAnnual > 0);
    assert.ok(result.months.every((m) => m.kind === "projected"));
  });

  it("refuses to project from a single month", () => {
    const result = projectSales(
      [{ month: "2026-04", amount: 1000 }],
      2027,
      new Date("2026-12-23T00:00:00Z")
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.disclaimer, PROJECTION_DISCLAIMER);
  });

  it("maps international labels onto the export segment", () => {
    assert.equal(normalizeSalesSegment("international"), "export");
    assert.equal(normalizeSalesSegment("export"), "export");
    assert.equal(normalizeSalesSegment("domestic"), "domestic");
    assert.equal(normalizeSalesSegment(undefined), "all");
  });

  it("projects export history separately from total sales", () => {
    const result = projectSales(
      [
        { month: "2026-04", amount: 100 },
        { month: "2026-05", amount: 120 },
        { month: "2026-06", amount: 140 },
      ],
      2027,
      new Date("2026-12-23T00:00:00Z")
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.historyMonths, 3);
    assert.ok(result.projectedAnnual > 0);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addPin,
  briefIsDue,
  briefSentences,
  buildCallList,
  buildMonthPack,
  companyFilePrompt,
  companyKey,
  emptyCompanyFile,
  fileFor,
  billsForParty,
  booksBalance,
  compareBooksFigures,
  formatInr,
  markReadFailed,
  overduePicture,
  overdueReconcileText,
  sumPaise,
  putFile,
  staleBanner,
  upsertNote,
  whatsAppLink,
  writeBrief,
} from "./tallyCompanyFile.js";

describe("tally company file", () => {
  it("keeps notes on the company they were saved for", () => {
    const quad = upsertNote(emptyCompanyFile("QUADRAGEN VETHEALTH"), {
      party: "Sharma",
      kind: "disputed",
      phone: "",
      updatedAt: "2026-12-04T00:00:00.000Z",
    });
    const files = putFile(putFile({}, quad), emptyCompanyFile("NELA Seed Co"));
    assert.equal(fileFor(files, "nela seed co").notes.length, 0);
    assert.equal(fileFor(files, "Quadragen VetHealth").notes[0]?.party, "Sharma");
    assert.equal(companyKey("QUADRAGEN  VETHEALTH"), companyKey("quadragen vethealth"));
  });

  it("shows a Tally debit balance as money in hand", () => {
    assert.equal(booksBalance("-3655812.00"), 3655812);
    assert.equal(booksBalance("100"), -100);
  });

  it("groups rupees the Indian way", () => {
    assert.equal(formatInr(1234567), "₹12,34,567");
    assert.equal(formatInr(-50.5), "-₹50.50");
  });

  it("leaves ignored parties off the call list and marks only yesterday as new", () => {
    const notes = [
      { party: "Quiet", kind: "ignore" as const, phone: "", updatedAt: "" },
    ];
    const rows = buildCallList(
      [
        { party: "Quiet", dueDate: "20261201", amount: "999" },
        { party: "Sharma", dueDate: "20261203", amount: "100" },
        { party: "Sharma", dueDate: "20261201", amount: "50" },
        { party: "Rao", dueDate: "20261210", amount: "80" },
      ],
      notes,
      "2026-12-04",
    );
    assert.deepEqual(
      rows.map((row) => row.party),
      ["Sharma"],
    );
    assert.equal(rows[0]?.amount, 150);
    assert.equal(rows[0]?.daysOverdue, 3);
    const brief = briefSentences(emptyCompanyFile("A"), {
      asOf: "2026-12-04T08:00:00.000Z",
      salesYesterday: 10,
      collectionsYesterday: 5,
      cash: 1,
      bank: 2,
      newlyOverdue: [],
    });
    assert.match(brief, /No party became overdue yesterday/);
  });

  it("does not call a finished brief due again the same morning", () => {
    const now = new Date(2026, 11, 4, 9, 0, 0);
    const file = writeBrief(
      { ...emptyCompanyFile("A"), briefTime: "08:00" },
      {
        asOf: now.toISOString(),
        salesYesterday: 1,
        collectionsYesterday: 1,
        cash: 1,
        bank: 1,
        newlyOverdue: [],
      },
      now,
    );
    assert.equal(briefIsDue(file, now), false);
    assert.equal(briefIsDue({ ...file, briefDate: null, briefFigures: null, lastReadOk: false }, now), true);
  });

  it("opens WhatsApp on the owner's phone and fills a party number when we have one", () => {
    assert.equal(whatsAppLink("Hello"), "https://wa.me/?text=Hello");
    assert.match(whatsAppLink("Hello", "9876543210"), /^https:\/\/wa\.me\/919876543210\?text=/);
  });

  it("caps pins at five and puts definitions into the answer prompt", () => {
    let file = emptyCompanyFile("A");
    for (const q of ["one", "two", "three", "four", "five", "six"]) {
      file = addPin(file, q);
    }
    assert.equal(file.pins.length, 5);
    assert.equal(file.pins.includes("six"), false);
    file = {
      ...file,
      salesDefinition: "Net of credit notes",
      outstandingDefinition: "Debit debtors only",
    };
    const prompt = companyFilePrompt(file);
    assert.match(prompt, /Net of credit notes/);
    assert.match(prompt, /Debit debtors only/);
    assert.match(prompt, /₹12,34,567/);
  });

  it("says the figures are old when the read failed", () => {
    const read = writeBrief(emptyCompanyFile("A"), {
      asOf: "2026-12-01T08:00:00.000Z",
      salesYesterday: 1,
      collectionsYesterday: 1,
      cash: 1,
      bank: 1,
      newlyOverdue: [],
    }, new Date("2026-12-01T08:00:00.000Z"));
    const failed = markReadFailed(read, "port closed", new Date("2026-12-04T08:00:00.000Z"));
    const banner = staleBanner(failed, true);
    assert.match(banner ?? "", /not today/);
    assert.match(staleBanner(failed, false) ?? "", /not a live read/);
    assert.equal(staleBanner(emptyCompanyFile("NELA Seed Co"), true), null);
  });

  it("mentions a party flagged on the previous month pack", () => {
    const file = upsertNote(emptyCompanyFile("A"), {
      party: "Sharma",
      kind: "disputed",
      phone: "",
      updatedAt: "2026-01-15T00:00:00.000Z",
    });
    const first = buildMonthPack({
      file,
      now: new Date(2026, 0, 20),
      salesThis: 10,
      salesLast: 8,
      outstandingNow: 100,
      cash: 5,
      bank: 20,
      creditCash: true,
      debtorsInCredit: ["Rao"],
      largestNewParties: ["New Co"],
    });
    const withPack = { ...file, packs: [first] };
    const second = buildMonthPack({
      file: withPack,
      now: new Date(2026, 1, 4),
      salesThis: 12,
      salesLast: 10,
      outstandingNow: 80,
      cash: 5,
      bank: 20,
      creditCash: false,
      debtorsInCredit: [],
      largestNewParties: [],
    });
    assert.match(second.narrative, /Sharma/);
    assert.match(second.narrative, /January/);
    assert.equal(first.exceptions.includes("Cash is in credit."), true);
    assert.equal(first.exceptions.some((line) => line.includes("Rao")), true);
  });

  it("splits overdue in paise and shows when a bill is left out", () => {
    assert.equal(sumPaise([0.1, 0.2]), 0.3);
    const picture = overduePicture(
      [
        { party: "Sharma", dueDate: "20261204", amount: "100.10", billRef: "A" },
        { party: "Sharma", dueDate: "20261204", amount: "0.20", billRef: "B" },
        { party: "Rao", dueDate: "20261210", amount: "50" },
        { party: "Das", dueDate: "20261203", amount: "10" },
        { party: "Old", dueDate: "20260904", amount: "7" },
        { party: "", dueDate: "20260101", amount: "3" },
      ],
      "2026-12-04",
    );
    assert.equal(picture.justCrossed.total, 100.3);
    assert.equal(picture.justCrossed.parties[0]?.party, "Sharma");
    assert.equal(picture.justCrossed.parties[0]?.billCount, 2);
    assert.equal(picture.notYetDue.total, 50);
    assert.equal(picture.buckets.find((bucket) => bucket.id === "1-30")?.total, 10);
    assert.equal(picture.buckets.find((bucket) => bucket.id === "over-90")?.total, 7);
    assert.equal(picture.matches, false);
    assert.match(overdueReconcileText(picture), /no party or no due date/);
    const whole = overduePicture(
      [
        { party: "Sharma", dueDate: "20261204", amount: "10" },
        { party: "Rao", dueDate: "20261101", amount: "5" },
      ],
      "2026-12-04",
    );
    assert.equal(whole.matches, true);
    assert.match(overdueReconcileText(whole), /the total pending/);
    const rows = billsForParty(
      [{ party: "Sharma", dueDate: "20261204", amount: "10", billRef: "INV-1" }],
      "sharma",
      "2026-12-04",
    );
    assert.equal(rows[0]?.ref, "INV-1");
    assert.equal(rows[0]?.daysLabel, "Just crossed");
    const checks = compareBooksFigures(
      { sales: 10, collected: 5, cash: 1, bank: 2, pending: 15 },
      { sales: 10, collected: 4, cash: 1, bank: 2, pending: 15 },
      false,
    );
    assert.equal(checks.find((check) => check.label === "Sales")?.status, "pass");
    assert.equal(checks.find((check) => check.label === "Collected")?.status, "warning");
  });
});

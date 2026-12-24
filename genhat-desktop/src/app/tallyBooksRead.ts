import { Api } from "../api";
import {
  briefIsDue,
  buildCallList,
  buildMonthPack,
  companyFilePrompt,
  compareBooksFigures,
  creditDebtors,
  fileFor,
  localIsoDate,
  markReadFailed,
  monthBounds,
  newlyOverdue,
  overduePicture,
  receiptTotal,
  savePack,
  signedLedgerTotal,
  writeBrief,
  yesterdayOf,
  yyyymmdd,
  type FigureCheck,
} from "./tallyCompanyFile";
import { activeCompanyFile, useTallyCompanyFileStore } from "../stores/tallyCompanyFileStore";
import { useTallyStore } from "../stores/tallyStore";

let reading = false;
const readingListeners = new Set<() => void>();

export function booksReading(): boolean {
  return reading;
}

export function subscribeBooksReading(listener: () => void): () => void {
  readingListeners.add(listener);
  return () => {
    readingListeners.delete(listener);
  };
}

function setReading(next: boolean): void {
  if (reading === next) return;
  reading = next;
  readingListeners.forEach((listener) => listener());
}

export type BooksRefresh = "brief" | "pack" | "now";

export async function refreshTallyBooks(kind: BooksRefresh, now = new Date()): Promise<void> {
  const company = useTallyStore.getState().company.trim();
  const connected = useTallyStore.getState().connected;
  if (!company) return;
  const current = activeCompanyFile(company);
  if (kind === "brief" && !briefIsDue(current, now)) return;
  if (!connected) {
    useTallyCompanyFileStore.getState().replace(
      company,
      markReadFailed(current, "Tally is not connected.", now),
    );
    return;
  }
  if (reading) return;
  setReading(true);
  try {
    const snapshot = await readSnapshot(now);
    if (!snapshot.ok) {
      useTallyCompanyFileStore.getState().replace(
        company,
        markReadFailed(activeCompanyFile(company), snapshot.reason, now),
      );
      return;
    }
    const latest = {
      ...activeCompanyFile(company),
      openBills: snapshot.bills,
      billsTruncated: snapshot.billsTruncated,
    };
    if (kind === "pack") {
      const pack = buildMonthPack({
        file: latest,
        now,
        salesThis: snapshot.salesThis,
        salesLast: snapshot.salesLast,
        outstandingNow: snapshot.outstanding,
        cash: snapshot.cash,
        bank: snapshot.bank,
        creditCash: snapshot.cash < 0,
        debtorsInCredit: snapshot.debtorsInCredit,
        largestNewParties: snapshot.newParties,
      });
      useTallyCompanyFileStore.getState().replace(company, savePack(latest, pack));
      return;
    }
    const rows = buildCallList(snapshot.bills, latest.notes, localIsoDate(now));
    const figures = {
      asOf: now.toISOString(),
      salesYesterday: snapshot.salesYesterday,
      collectionsYesterday: snapshot.collectionsYesterday,
      cash: snapshot.cash,
      bank: snapshot.bank,
      newlyOverdue: newlyOverdue(rows),
    };
    useTallyCompanyFileStore.getState().replace(company, writeBrief(latest, figures, now));
  } finally {
    setReading(false);
  }
}

type Snapshot =
  | { ok: false; reason: string }
  | {
      ok: true;
      salesYesterday: number;
      collectionsYesterday: number;
      salesThis: number;
      salesLast: number;
      outstanding: number;
      cash: number;
      bank: number;
      debtorsInCredit: string[];
      newParties: string[];
      bills: Array<{
        party?: string | null;
        billRef?: string | null;
        billDate?: string | null;
        dueDate?: string | null;
        amount?: string | null;
      }>;
      billsTruncated: boolean;
    };

/** Morning reads ask for up to this many rows. The connector caps at 5000. */
const TALLY_READ_CAP = 5000;

export async function checkTallyBooks(now = new Date()): Promise<FigureCheck[]> {
  const company = useTallyStore.getState().company.trim();
  const connected = useTallyStore.getState().connected;
  if (!company || !connected) {
    return [{
      label: "Tally",
      status: "warning",
      detail: "Tally is not connected, so the figures cannot be checked.",
    }];
  }
  const file = activeCompanyFile(company);
  if (!file.briefFigures) {
    return [{
      label: "Tally",
      status: "warning",
      detail: "There is no morning read yet to check.",
    }];
  }
  const snapshot = await readSnapshot(now);
  if (!snapshot.ok) {
    return [{ label: "Tally", status: "warning", detail: snapshot.reason }];
  }
  const asOf = localIsoDate(now);
  return compareBooksFigures(
    {
      sales: file.briefFigures.salesYesterday,
      collected: file.briefFigures.collectionsYesterday,
      cash: file.briefFigures.cash,
      bank: file.briefFigures.bank,
      pending: overduePicture(file.openBills, asOf).totalPending,
    },
    {
      sales: snapshot.salesYesterday,
      collected: snapshot.collectionsYesterday,
      cash: snapshot.cash,
      bank: snapshot.bank,
      pending: overduePicture(snapshot.bills, asOf).totalPending,
    },
    snapshot.billsTruncated || file.billsTruncated === true,
  );
}

async function readSnapshot(now: Date): Promise<Snapshot> {
  const yday = yesterdayOf(now);
  const ymd = yyyymmdd(yday);
  const thisMonth = monthBounds(now, "this");
  const lastMonth = monthBounds(now, "last");
  try {
    const [salesDay, cashDay, salesThis, salesLast, outstanding, bills] = await Promise.all([
      Api.tallySales({ fromDate: ymd, toDate: ymd, maxRows: TALLY_READ_CAP }),
      Api.tallyCashBank({ fromDate: ymd, toDate: ymd, maxRows: TALLY_READ_CAP }),
      Api.tallySales({ fromDate: thisMonth.from, toDate: thisMonth.to, maxRows: TALLY_READ_CAP }),
      Api.tallySales({ fromDate: lastMonth.from, toDate: lastMonth.to, maxRows: TALLY_READ_CAP }),
      Api.tallyOutstanding({ maxRows: TALLY_READ_CAP }),
      Api.tallyBills({ report: "receivable", maxRows: TALLY_READ_CAP }),
    ]);
    const failed = [salesDay, cashDay, outstanding, bills].find((result) => result.ok === false);
    if (failed && "error" in failed && failed.error) {
      return { ok: false, reason: String(failed.error) };
    }
    if (salesDay.ok === false || cashDay.ok === false || outstanding.ok === false) {
      return { ok: false, reason: "Tally did not return the morning figures." };
    }
    const debtors = outstanding.receivables?.ledgers ?? [];
    return {
      ok: true,
      salesYesterday: salesDay.summary?.total ?? 0,
      collectionsYesterday: receiptTotal(cashDay.movement ?? []),
      salesThis: salesThis.ok ? salesThis.summary?.total ?? 0 : 0,
      salesLast: salesLast.ok ? salesLast.summary?.total ?? 0 : 0,
      outstanding: signedLedgerTotal(debtors),
      cash: signedLedgerTotal(cashDay.cash?.ledgers ?? []),
      bank: signedLedgerTotal(cashDay.bank?.ledgers ?? []),
      debtorsInCredit: creditDebtors(debtors),
      newParties: newPartyNames(salesThis, salesLast),
      bills: bills.ok ? bills.bills : [],
      billsTruncated: bills.ok ? bills.truncated : false,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Tally could not be read.",
    };
  }
}

function newPartyNames(
  salesThis: { ok: boolean; summary?: { byParty: Array<{ name: string; amount: number }> } },
  salesLast: { ok: boolean; summary?: { byParty: Array<{ name: string; amount: number }> } },
): string[] {
  const current = salesThis.ok ? salesThis.summary?.byParty ?? [] : [];
  const previous = salesLast.ok ? salesLast.summary?.byParty ?? [] : [];
  const seen = new Set(previous.map((row) => row.name.trim().toLowerCase()));
  return [...current]
    .filter((row) => row.name && !seen.has(row.name.trim().toLowerCase()))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map((row) => row.name);
}

export function companyFileForPrompt(): string {
  const company = useTallyStore.getState().company.trim();
  if (!company) return "";
  return companyFilePrompt(fileFor(useTallyCompanyFileStore.getState().files, company));
}

/**
 * Per-Tally-company working file. Notes, pins, and definitions for one
 * company never appear in another. Figures are computed by the caller;
 * this module only stores them and writes the sentences.
 */

export type CompanyLanguage = "en" | "hi" | "hinglish";
export type NoteKind = "disputed" | "call_later" | "ignore";

export type PartyNote = {
  party: string;
  kind: NoteKind;
  phone: string;
  updatedAt: string;
};

export type BriefParty = {
  party: string;
  amount: number;
  days: number;
};

export type BriefFigures = {
  asOf: string;
  salesYesterday: number;
  collectionsYesterday: number;
  cash: number;
  bank: number;
  newlyOverdue: BriefParty[];
};

export type MonthPack = {
  month: string;
  createdAt: string;
  salesThis: number;
  salesLast: number;
  outstandingNow: number;
  outstandingThen: number | null;
  cash: number;
  bank: number;
  exceptions: string[];
  flagged: string[];
  narrative: string;
};

export type CompanyFile = {
  company: string;
  language: CompanyLanguage;
  briefTime: string;
  salesDefinition: string;
  outstandingDefinition: string;
  notes: PartyNote[];
  pins: string[];
  lastReadAt: string | null;
  lastReadOk: boolean;
  staleReason: string | null;
  briefDate: string | null;
  briefText: string | null;
  briefFigures: BriefFigures | null;
  openBills: BillInput[];
  /** True when Tally had more receivable bills than this list holds. */
  billsTruncated?: boolean;
  packs: MonthPack[];
};

export type BillInput = {
  party?: string | null;
  billRef?: string | null;
  billDate?: string | null;
  dueDate?: string | null;
  amount?: string | null;
};

export type CallRow = {
  party: string;
  amount: number;
  oldestDue: string;
  daysOverdue: number;
  note?: PartyNote;
};

const STORAGE_KEY = "nela:tally:company-file:v1";
const MAX_PINS = 5;
const MAX_PACKS = 14;
const MAX_NOTES = 80;

const DEFAULT_SALES =
  "Sales vouchers in the dates asked, as Tally reports them.";
const DEFAULT_OUTSTANDING =
  "Sundry debtors. Parties marked ignore are left off the call list.";

export function companyKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function emptyCompanyFile(company: string): CompanyFile {
  return {
    company: company.trim(),
    language: "en",
    briefTime: "08:00",
    salesDefinition: DEFAULT_SALES,
    outstandingDefinition: DEFAULT_OUTSTANDING,
    notes: [],
    pins: [],
    lastReadAt: null,
    lastReadOk: false,
    staleReason: null,
    briefDate: null,
    briefText: null,
    briefFigures: null,
    openBills: [],
    packs: [],
  };
}

export function localIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function yyyymmdd(d: Date): string {
  return localIsoDate(d).replace(/-/g, "");
}

export function yesterdayOf(d: Date): Date {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() - 1);
  return next;
}

export function monthBounds(
  today: Date,
  which: "this" | "last",
): { from: string; to: string; label: string } {
  const y = today.getFullYear();
  const m = today.getMonth();
  if (which === "this") {
    const start = new Date(y, m, 1);
    return {
      from: yyyymmdd(start),
      to: yyyymmdd(today),
      label: localIsoDate(start).slice(0, 7),
    };
  }
  const start = new Date(y, m - 1, 1);
  const end = new Date(y, m, 0);
  return {
    from: yyyymmdd(start),
    to: yyyymmdd(end),
    label: localIsoDate(start).slice(0, 7),
  };
}

/** Tally dates arrive as YYYYMMDD or with separators. Returns YYYY-MM-DD. */
export function parseTallyDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 8) return null;
  const y = digits.slice(0, 4);
  const m = digits.slice(4, 6);
  const d = digits.slice(6, 8);
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}-${m}-${d}`;
}

export function parseTallyAmount(raw: string | null | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, "").trim();
  const direct = Number(cleaned);
  if (Number.isFinite(direct) && cleaned !== "") return direct;
  const focus = cleaned.includes("=")
    ? cleaned.slice(cleaned.lastIndexOf("=") + 1)
    : cleaned;
  const match = focus.match(/-?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : 0;
}

export function formatInr(amount: number): string {
  if (!Number.isFinite(amount)) return "₹0";
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const [whole, frac] = abs.toFixed(2).split(".");
  const grouped = groupIndian(whole);
  const tail = frac === "00" ? "" : `.${frac}`;
  return `${sign}₹${grouped}${tail}`;
}

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const head = digits.slice(0, -3);
  const tail = digits.slice(-3);
  const groupedHead = head.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${groupedHead},${tail}`;
}

export function daysBetween(olderIso: string, newerIso: string): number {
  const a = Date.parse(`${olderIso}T00:00:00`);
  const b = Date.parse(`${newerIso}T00:00:00`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

export function upsertNote(file: CompanyFile, note: PartyNote): CompanyFile {
  const party = note.party.trim();
  if (!party) return file;
  const next = file.notes.filter(
    (item) => item.party.toLowerCase() !== party.toLowerCase(),
  );
  next.unshift({ ...note, party });
  return { ...file, notes: next.slice(0, MAX_NOTES) };
}

export function removeNote(file: CompanyFile, party: string): CompanyFile {
  return {
    ...file,
    notes: file.notes.filter(
      (item) => item.party.toLowerCase() !== party.trim().toLowerCase(),
    ),
  };
}

export function addPin(file: CompanyFile, question: string): CompanyFile {
  const q = question.trim();
  if (!q) return file;
  if (file.pins.some((pin) => pin.toLowerCase() === q.toLowerCase())) return file;
  if (file.pins.length >= MAX_PINS) return file;
  return { ...file, pins: [...file.pins, q] };
}

export function removePin(file: CompanyFile, question: string): CompanyFile {
  return {
    ...file,
    pins: file.pins.filter((pin) => pin !== question),
  };
}

export function buildCallList(
  bills: BillInput[],
  notes: PartyNote[],
  todayIso: string,
): CallRow[] {
  const noteByParty = new Map(
    notes.map((note) => [note.party.toLowerCase(), note]),
  );
  const grouped = new Map<
    string,
    { party: string; amount: number; oldestDue: string }
  >();
  for (const bill of bills) {
    const party = (bill.party ?? "").trim();
    const due = parseTallyDate(bill.dueDate);
    if (!party || !due) continue;
    if (due >= todayIso) continue;
    const note = noteByParty.get(party.toLowerCase());
    if (note?.kind === "ignore") continue;
    const amount = Math.abs(parseTallyAmount(bill.amount));
    const prev = grouped.get(party.toLowerCase());
    if (!prev) {
      grouped.set(party.toLowerCase(), { party, amount, oldestDue: due });
      continue;
    }
    prev.amount += amount;
    if (due < prev.oldestDue) prev.oldestDue = due;
  }
  return [...grouped.values()]
    .map((row) => ({
      party: row.party,
      amount: row.amount,
      oldestDue: row.oldestDue,
      daysOverdue: daysBetween(row.oldestDue, todayIso),
      note: noteByParty.get(row.party.toLowerCase()),
    }))
    .sort((a, b) => b.amount - a.amount || b.daysOverdue - a.daysOverdue);
}

export function newlyOverdue(rows: CallRow[]): BriefParty[] {
  return rows
    .filter((row) => row.daysOverdue === 1)
    .map((row) => ({
      party: row.party,
      amount: row.amount,
      days: row.daysOverdue,
    }));
}

/** Add money in whole paise so 0.1 + 0.2 stays 0.3. */
export function sumPaise(amounts: number[]): number {
  const paise = amounts.reduce((acc, amount) => {
    const n = Number.isFinite(amount) ? amount : 0;
    return acc + Math.round(n * 100);
  }, 0);
  return paise / 100;
}

export function billPending(bill: BillInput): number {
  return Math.abs(parseTallyAmount(bill.amount));
}

export type AgedParty = {
  party: string;
  total: number;
  billCount: number;
  oldestDays: number;
};

export type AgeBucket = {
  id: "1-30" | "31-90" | "over-90";
  label: string;
  total: number;
  billCount: number;
  partyCount: number;
};

export type OverduePicture = {
  asOf: string;
  justCrossed: { total: number; billCount: number; parties: AgedParty[] };
  notYetDue: { total: number; billCount: number; partyCount: number };
  buckets: AgeBucket[];
  bucketsTotal: number;
  allTotal: number;
  totalPending: number;
  billCount: number;
  unplacedCount: number;
  matches: boolean;
};

const AGE_BUCKETS: Array<{ id: AgeBucket["id"]; label: string; min: number; max: number }> = [
  { id: "1-30", label: "1–30 days late", min: 1, max: 30 },
  { id: "31-90", label: "31–90 days late", min: 31, max: 90 },
  { id: "over-90", label: "Over 90 days late", min: 91, max: Number.POSITIVE_INFINITY },
];

function rankAged(
  rows: Array<{ party: string; amount: number; days: number }>,
): AgedParty[] {
  const map = new Map<string, { party: string; amounts: number[]; bills: number; oldest: number }>();
  for (const row of rows) {
    const key = row.party.toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { party: row.party, amounts: [row.amount], bills: 1, oldest: row.days });
      continue;
    }
    prev.amounts.push(row.amount);
    prev.bills += 1;
    if (row.days > prev.oldest) prev.oldest = row.days;
  }
  return [...map.values()]
    .map((row) => ({
      party: row.party,
      total: sumPaise(row.amounts),
      billCount: row.bills,
      oldestDays: row.oldest,
    }))
    .sort(
      (a, b) =>
        Math.round(b.total * 100) - Math.round(a.total * 100) ||
        a.party.localeCompare(b.party),
    );
}

/**
 * Split receivable bills the way a morning reader needs them.
 * Just crossed = due on the as-of date. Not yet due = due later.
 * The three late groups use whole days from the due date to as-of.
 * A bill with no party or no due date stays out of every group, and
 * `matches` is false so the screen can say the total does not add up.
 */
export function overduePicture(bills: BillInput[], asOfIso: string): OverduePicture {
  const crossed: Array<{ party: string; amount: number; days: number }> = [];
  const notDue: Array<{ party: string; amount: number; days: number }> = [];
  const late: Array<{ party: string; amount: number; days: number }> = [];
  const unplaced: number[] = [];
  const pending: number[] = [];

  for (const bill of bills) {
    const amount = billPending(bill);
    pending.push(amount);
    const party = (bill.party ?? "").trim();
    const due = parseTallyDate(bill.dueDate);
    if (!party || !due) {
      unplaced.push(amount);
      continue;
    }
    if (due === asOfIso) {
      crossed.push({ party, amount, days: 0 });
      continue;
    }
    if (due > asOfIso) {
      notDue.push({ party, amount, days: daysBetween(asOfIso, due) });
      continue;
    }
    late.push({ party, amount, days: daysBetween(due, asOfIso) });
  }

  const buckets = AGE_BUCKETS.map((bucket) => {
    const rows = late.filter((row) => row.days >= bucket.min && row.days <= bucket.max);
    const parties = rankAged(rows);
    return {
      id: bucket.id,
      label: bucket.label,
      total: sumPaise(rows.map((row) => row.amount)),
      billCount: rows.length,
      partyCount: parties.length,
    };
  });
  const crossedParties = rankAged(crossed);
  const notDueParties = rankAged(notDue);
  const bucketsTotal = sumPaise(buckets.map((bucket) => bucket.total));
  const notYetTotal = sumPaise(notDue.map((row) => row.amount));
  const crossedTotal = sumPaise(crossed.map((row) => row.amount));
  const allTotal = sumPaise([bucketsTotal, notYetTotal, crossedTotal]);
  const totalPending = sumPaise(pending);
  const same = Math.round(allTotal * 100) === Math.round(totalPending * 100);
  return {
    asOf: asOfIso,
    justCrossed: {
      total: crossedTotal,
      billCount: crossed.length,
      parties: crossedParties,
    },
    notYetDue: {
      total: notYetTotal,
      billCount: notDue.length,
      partyCount: notDueParties.length,
    },
    buckets,
    bucketsTotal,
    allTotal,
    totalPending,
    billCount: bills.length,
    unplacedCount: unplaced.length,
    matches: unplaced.length === 0 && same,
  };
}

export function overdueReconcileText(picture: OverduePicture): string {
  const parts = `Overdue groups ${formatInr(picture.bucketsTotal)} + not yet due ${formatInr(picture.notYetDue.total)} + just crossed ${formatInr(picture.justCrossed.total)}`;
  if (picture.matches) {
    return `${parts} = ${formatInr(picture.totalPending)} (${picture.billCount} bills), the total pending.`;
  }
  const gap =
    picture.unplacedCount === 0
      ? "The groups do not add up to the bills."
      : `${picture.unplacedCount} ${picture.unplacedCount === 1 ? "bill has" : "bills have"} no party or no due date, so ${picture.unplacedCount === 1 ? "it is" : "they are"} not in a group.`;
  return `${parts} = ${formatInr(picture.allTotal)}, but total pending is ${formatInr(picture.totalPending)}. ${gap}`;
}

export type FigureCheck = {
  label: string;
  status: "pass" | "warning";
  detail: string;
};

/** Compare the figures on screen with a second read, in paise. */
export function compareBooksFigures(
  shown: { sales: number; collected: number; cash: number; bank: number; pending: number },
  again: { sales: number; collected: number; cash: number; bank: number; pending: number },
  billsTruncated: boolean,
): FigureCheck[] {
  const line = (label: string, left: number, right: number): FigureCheck => {
    const same = Math.round(left * 100) === Math.round(right * 100);
    return {
      label,
      status: same ? "pass" : "warning",
      detail: same ? formatInr(left) : `${formatInr(left)} on screen, ${formatInr(right)} from Tally now`,
    };
  };
  const checks = [
    line("Sales", shown.sales, again.sales),
    line("Collected", shown.collected, again.collected),
    line("Cash", shown.cash, again.cash),
    line("Bank", shown.bank, again.bank),
    line("Pending bills", shown.pending, again.pending),
  ];
  if (billsTruncated) {
    checks.push({
      label: "Bill list",
      status: "warning",
      detail: "Tally returned more bills than this list holds, so the pending total can be short.",
    });
  }
  return checks;
}

export type OpenBillRow = {
  ref: string;
  due: string;
  amount: string;
  daysLabel: string;
};

export function billsForParty(bills: BillInput[], party: string, asOfIso: string): OpenBillRow[] {
  const want = party.trim().toLowerCase();
  return bills
    .filter((bill) => (bill.party ?? "").trim().toLowerCase() === want)
    .map((bill) => {
      const due = parseTallyDate(bill.dueDate) ?? "";
      const days = due ? daysBetween(due, asOfIso) : null;
      const daysLabel =
        days === null ? "No due date" : days < 0 ? "Not yet due" : days === 0 ? "Just crossed" : `${days} days`;
      return {
        ref: bill.billRef?.trim() || "Bill",
        due,
        amount: formatInr(billPending(bill)),
        daysLabel,
      };
    });
}

/**
 * Tally's XML stores a debit balance as a negative number and a credit
 * balance as a positive number. A debit is money in hand or money owed
 * to the company, so Books shows that as a positive amount.
 */
export function booksBalance(raw: string | null | undefined): number {
  return -parseTallyAmount(raw);
}

export function signedLedgerTotal(
  ledgers: Array<{ closingBalance?: string | null }>,
): number {
  return ledgers.reduce(
    (sum, ledger) => sum + booksBalance(ledger.closingBalance),
    0,
  );
}

export function creditDebtors(
  ledgers: Array<{ name: string; closingBalance?: string | null }>,
): string[] {
  return ledgers
    .filter((ledger) => booksBalance(ledger.closingBalance) < 0)
    .map((ledger) => ledger.name);
}

export function receiptTotal(
  movement: Array<{ voucherType?: string | null; amount?: string | null }>,
): number {
  return movement.reduce((sum, line) => {
    const kind = (line.voucherType ?? "").trim().toLowerCase();
    if (kind !== "receipt") return sum;
    return sum + Math.abs(parseTallyAmount(line.amount));
  }, 0);
}

export function newParties(
  thisMonth: Array<{ name: string; amount: number }>,
  lastMonth: Array<{ name: string }>,
): string[] {
  const seen = new Set(lastMonth.map((row) => row.name.trim().toLowerCase()));
  return [...thisMonth]
    .filter((row) => row.name && !seen.has(row.name.trim().toLowerCase()))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map((row) => row.name);
}

export function whatsAppLink(text: string, phone?: string): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  const body = encodeURIComponent(text);
  if (digits.length >= 10) {
    const withCountry = digits.length === 10 ? `91${digits}` : digits;
    return `https://wa.me/${withCountry}?text=${body}`;
  }
  return `https://wa.me/?text=${body}`;
}

export function partyReminderText(
  file: CompanyFile,
  row: CallRow,
): string {
  const amount = formatInr(row.amount);
  const days = row.daysOverdue;
  if (file.language === "hi") {
    return `${row.party}, आपके ₹ बकाया ${amount} हैं। सबसे पुराना बिल ${days} दिन से बाकी है। कृपया भुगतान की पुष्टि करें।`;
  }
  if (file.language === "hinglish") {
    return `${row.party}, aapka outstanding ${amount} hai. Sabse purana bill ${days} din overdue hai. Payment confirm kar dijiye.`;
  }
  return `${row.party}, your outstanding is ${amount}. The oldest bill is ${days} days overdue. Please confirm the payment.`;
}

export function briefIsDue(file: CompanyFile, now: Date): boolean {
  const today = localIsoDate(now);
  if (file.briefDate === today && file.briefFigures && file.lastReadOk) return false;
  const [hh, mm] = file.briefTime.split(":").map((part) => Number(part));
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return false;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return nowMin >= hh * 60 + mm;
}

export function writeBrief(
  file: CompanyFile,
  figures: BriefFigures,
  now: Date,
): CompanyFile {
  return {
    ...file,
    lastReadAt: figures.asOf,
    lastReadOk: true,
    staleReason: null,
    briefDate: localIsoDate(now),
    briefFigures: figures,
    briefText: briefSentences(file, figures),
  };
}

export function markReadFailed(file: CompanyFile, reason: string, now: Date): CompanyFile {
  return {
    ...file,
    lastReadAt: file.lastReadAt,
    lastReadOk: false,
    staleReason: reason,
    briefDate: localIsoDate(now),
  };
}

export function briefSentences(file: CompanyFile, figures: BriefFigures): string {
  const sales = formatInr(figures.salesYesterday);
  const collections = formatInr(figures.collectionsYesterday);
  const cash = formatInr(figures.cash);
  const bank = formatInr(figures.bank);
  const names = figures.newlyOverdue.map((row) => row.party);
  const who =
    names.length === 0
      ? null
      : names.slice(0, 3).join(", ");
  if (file.language === "hi") {
    const overdue =
      who === null
        ? "कल कोई नई पार्टी बकाया नहीं हुई।"
        : `कल ये बकाया हुईं: ${who}.`;
    return `कल की बिक्री ${sales} रही और वसूली ${collections} रही। नकद ${cash} और बैंक ${bank} है। ${overdue}`;
  }
  if (file.language === "hinglish") {
    const overdue =
      who === null
        ? "Kal koi naya party overdue nahi hua."
        : `Kal overdue hue: ${who}.`;
    return `Kal ki sales ${sales} rahi aur collection ${collections} rahi. Cash ${cash} hai aur bank ${bank} hai. ${overdue}`;
  }
  const overdue =
    who === null
      ? "No party became overdue yesterday."
      : `Newly overdue: ${who}.`;
  return `Yesterday's sales were ${sales} and collections were ${collections}. Cash is ${cash} and the bank is ${bank}. ${overdue}`;
}

export function buildMonthPack(input: {
  file: CompanyFile;
  now: Date;
  salesThis: number;
  salesLast: number;
  outstandingNow: number;
  cash: number;
  bank: number;
  creditCash: boolean;
  debtorsInCredit: string[];
  largestNewParties: string[];
}): MonthPack {
  const month = localIsoDate(input.now).slice(0, 7);
  const previous = input.file.packs.find((pack) => pack.month < month);
  const exceptions: string[] = [];
  if (input.creditCash) exceptions.push("Cash is in credit.");
  for (const name of input.debtorsInCredit) {
    exceptions.push(`${name} has a credit balance.`);
  }
  for (const name of input.largestNewParties) {
    exceptions.push(`${name} is a new party this month.`);
  }
  const flagged = input.file.notes
    .filter((note) => note.kind !== "ignore")
    .map((note) => note.party);
  const carried = previous
    ? flagged.filter((party) =>
        previous.flagged.some(
          (old) => old.toLowerCase() === party.toLowerCase(),
        ),
      )
    : [];
  return {
    month,
    createdAt: input.now.toISOString(),
    salesThis: input.salesThis,
    salesLast: input.salesLast,
    outstandingNow: input.outstandingNow,
    outstandingThen: previous ? previous.outstandingNow : null,
    cash: input.cash,
    bank: input.bank,
    exceptions,
    flagged,
    narrative: packNarrative(input.file, {
      salesThis: input.salesThis,
      salesLast: input.salesLast,
      outstandingNow: input.outstandingNow,
      outstandingThen: previous ? previous.outstandingNow : null,
      carried,
      previousMonth: previous?.month ?? null,
    }),
  };
}

function packNarrative(
  file: CompanyFile,
  input: {
    salesThis: number;
    salesLast: number;
    outstandingNow: number;
    outstandingThen: number | null;
    carried: string[];
    previousMonth: string | null;
  },
): string {
  const sales = `${formatInr(input.salesThis)} against ${formatInr(input.salesLast)} last month`;
  const outstanding =
    input.outstandingThen === null
      ? `Outstanding is ${formatInr(input.outstandingNow)}.`
      : `Outstanding moved from ${formatInr(input.outstandingThen)} to ${formatInr(input.outstandingNow)}.`;
  const remembered =
    input.carried.length === 0 || !input.previousMonth
      ? ""
      : ` You flagged ${input.carried.slice(0, 3).join(", ")} in ${monthLabel(input.previousMonth)}.`;
  if (file.language === "hi") {
    const hiOutstanding =
      input.outstandingThen === null
        ? `बकाया ${formatInr(input.outstandingNow)} है।`
        : `बकाया ${formatInr(input.outstandingThen)} से ${formatInr(input.outstandingNow)} हुआ।`;
    const hiRemembered =
      input.carried.length === 0 || !input.previousMonth
        ? ""
        : ` ${monthLabel(input.previousMonth)} में आपने ${input.carried.slice(0, 3).join(", ")} चिह्नित किया था।`;
    return `इस महीने की बिक्री ${formatInr(input.salesThis)} है, पिछले महीने ${formatInr(input.salesLast)} थी। ${hiOutstanding}${hiRemembered}`;
  }
  if (file.language === "hinglish") {
    return `Is mahine ki sales ${formatInr(input.salesThis)} hai, pichhle mahine ${formatInr(input.salesLast)} thi. ${outstanding}${remembered}`;
  }
  return `Sales this month are ${sales}. ${outstanding}${remembered}`;
}

function monthLabel(yyyyMm: string): string {
  const [y, m] = yyyyMm.split("-").map(Number);
  if (!y || !m) return yyyyMm;
  return new Date(y, m - 1, 1).toLocaleString("en-IN", { month: "long" });
}

export function savePack(file: CompanyFile, pack: MonthPack): CompanyFile {
  const packs = [pack, ...file.packs.filter((item) => item.month !== pack.month)];
  return { ...file, packs: packs.slice(0, MAX_PACKS), lastReadOk: true, staleReason: null, lastReadAt: pack.createdAt };
}

export function companyFilePrompt(file: CompanyFile | null): string {
  if (!file || !file.company) return "";
  const language =
    file.language === "hi"
      ? "Reply in Hindi. "
      : file.language === "hinglish"
        ? "Reply in Hinglish. "
        : "Reply in English. ";
  const notes = file.notes
    .slice(0, 30)
    .map((note) => `${note.party}: ${note.kind}`)
    .join("; ");
  const pins = file.pins.join(" | ");
  return (
    "COMPANY FILE for " +
    file.company +
    ". Use only this company's notes. " +
    language +
    "Write amounts with the rupee sign and Indian grouping, for example ₹12,34,567. " +
    "Sales means: " +
    (file.salesDefinition || DEFAULT_SALES) +
    " Outstanding means: " +
    (file.outstandingDefinition || DEFAULT_OUTSTANDING) +
    (notes ? ` Remembered notes: ${notes}.` : "") +
    " Leave parties marked ignore off chase lists. " +
    (pins ? `Pinned questions the user reruns: ${pins}. ` : "") +
    "Do not invent a balance. If a figure is not in the Tally tool result, say so."
  );
}

export function staleBanner(file: CompanyFile, connected: boolean): string | null {
  if (!connected) {
    return file.lastReadAt
      ? `Tally is closed or not connected. These figures are from ${formatWhen(file.lastReadAt)}, not a live read.`
      : "Tally is closed or not connected. There is no live read yet.";
  }
  if (!file.lastReadOk && (file.lastReadAt || file.staleReason)) {
    return file.lastReadAt
      ? `The last Tally read failed. Figures are from ${formatWhen(file.lastReadAt)}, not today.`
      : `Tally could not be read. ${file.staleReason}`;
  }
  return null;
}

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type Persisted = Record<string, CompanyFile>;

function canUseStorage(): boolean {
  return typeof localStorage !== "undefined";
}

export function loadCompanyFiles(): Persisted {
  if (!canUseStorage()) return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Persisted;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    return {};
  }
}

export function saveCompanyFiles(files: Persisted): void {
  if (!canUseStorage()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(files));
  } catch {
    /* quota */
  }
}

export function fileFor(files: Persisted, company: string): CompanyFile {
  const key = companyKey(company);
  if (!key) return emptyCompanyFile("");
  const found = files[key];
  if (!found) return emptyCompanyFile(company);
  return {
    ...emptyCompanyFile(found.company || company),
    ...found,
    notes: found.notes ?? [],
    pins: found.pins ?? [],
    packs: found.packs ?? [],
    openBills: found.openBills ?? [],
  };
}

export function putFile(files: Persisted, file: CompanyFile): Persisted {
  const key = companyKey(file.company);
  if (!key) return files;
  return { ...files, [key]: { ...file, company: file.company.trim() } };
}

import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { BookOpen, MessageCircle, RefreshCw, X } from "lucide-react";
import {
  billsForParty,
  briefSentences,
  buildCallList,
  formatInr,
  formatWhen,
  localIsoDate,
  overduePicture,
  overdueReconcileText,
  partyReminderText,
  staleBanner,
  whatsAppLink,
  type CompanyLanguage,
  type FigureCheck,
  type NoteKind,
  fileFor,
} from "../app/tallyCompanyFile";
import { booksReading, checkTallyBooks, refreshTallyBooks, subscribeBooksReading } from "../app/tallyBooksRead";
import { useTallyCompanyFileStore } from "../stores/tallyCompanyFileStore";
import { useTallyStore } from "../stores/tallyStore";
import "./TallyBooksPanel.css";

const KINDS: { id: NoteKind; label: string }[] = [
  { id: "disputed", label: "Disputed" },
  { id: "call_later", label: "Call later" },
  { id: "ignore", label: "Ignore" },
];

export default function TallyBooksPanel({ onClose }: { onClose: () => void }) {
  const company = useTallyStore((s) => s.company);
  const connected = useTallyStore((s) => s.connected);
  const files = useTallyCompanyFileStore((s) => s.files);
  const patch = useTallyCompanyFileStore((s) => s.patch);
  const remember = useTallyCompanyFileStore((s) => s.remember);
  const forget = useTallyCompanyFileStore((s) => s.forget);
  const pin = useTallyCompanyFileStore((s) => s.pin);
  const unpin = useTallyCompanyFileStore((s) => s.unpin);
  const askPin = useTallyCompanyFileStore((s) => s.askPin);
  const replace = useTallyCompanyFileStore((s) => s.replace);
  const file = fileFor(files, company);
  const [party, setParty] = useState("");
  const [kind, setKind] = useState<NoteKind>("disputed");
  const [phone, setPhone] = useState("");
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState<"brief" | "pack" | null>(null);
  const [billsFor, setBillsFor] = useState<string | null>(null);
  const [bills, setBills] = useState<Array<{ ref: string; due: string; amount: string; daysLabel: string }>>([]);
  const [billError, setBillError] = useState<string | null>(null);
  const [readingNow, setReadingNow] = useState(booksReading);
  const [checks, setChecks] = useState<FigureCheck[] | null>(null);
  const [checking, setChecking] = useState(false);

  const today = localIsoDate(new Date());
  const callList = useMemo(
    () => buildCallList(file.openBills, file.notes, today),
    [file.openBills, file.notes, today],
  );
  const picture = useMemo(
    () => overduePicture(file.openBills, today),
    [file.openBills, today],
  );

  useEffect(() => {
    setBillsFor(null);
    setBills([]);
  }, [company]);

  useEffect(() => subscribeBooksReading(() => setReadingNow(booksReading())), []);

  const banner = company.trim() ? staleBanner(file, connected) : "Connect Tally to keep a company file.";
  const asOf = file.briefFigures?.asOf ?? file.lastReadAt;

  const run = async (which: "brief" | "pack" | "now") => {
    setBusy(which === "pack" ? "pack" : "brief");
    try {
      await refreshTallyBooks(which);
    } finally {
      setBusy(null);
    }
  };

  const openParty = (partyName: string) => {
    setBillsFor(partyName);
    setBillError(null);
    const rows = billsForParty(file.openBills, partyName, today);
    setBills(rows);
    if (rows.length === 0) {
      setBillError(
        file.billsTruncated
          ? "This party is not in the bills held here. The list stopped before Tally finished."
          : "No open bills for this party.",
      );
    }
  };

  const runCheck = async () => {
    setChecking(true);
    try {
      setChecks(await checkTallyBooks());
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="tally-books-overlay" onClick={onClose}>
      <section
        className="tally-books"
        role="dialog"
        aria-labelledby="tally-books-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="tally-books-head">
          <div className="tally-books-mark" aria-hidden>
            <BookOpen size={18} />
          </div>
          <div className="tally-books-titleblock">
            <h2 id="tally-books-title">Books</h2>
            <p>{company.trim() || "No company open in Tally"}</p>
          </div>
          <button type="button" className="tally-books-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </header>

        <div className="tally-books-status">
          {asOf && file.lastReadOk && connected ? (
            <p className="tally-books-asof">As of {formatWhen(asOf)}</p>
          ) : null}
          {readingNow ? <p className="tally-books-reading">Reading Tally…</p> : null}
          {banner ? <p className="tally-books-stale">{banner}</p> : null}
        </div>

        <section className="tally-books-card">
          <div className="tally-books-row">
            <label>
              Language
              <select
                value={file.language}
                onChange={(event) => {
                  const language = event.target.value as CompanyLanguage;
                  const next = { ...file, company: company.trim() || file.company, language };
                  replace(next.company, {
                    ...next,
                    briefText: next.briefFigures ? briefSentences(next, next.briefFigures) : next.briefText,
                  });
                }}
              >
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="hinglish">Hinglish</option>
              </select>
            </label>
            <label>
              Morning brief
              <input
                type="time"
                value={file.briefTime}
                onChange={(event) =>
                  patch(company, { briefTime: event.target.value || "08:00" })
                }
              />
            </label>
          </div>
          <p className="tally-books-hint">
            The brief runs on this computer while NELA and Tally are open. Nothing is sent until you press WhatsApp.
          </p>
        </section>

        <section className="tally-books-card">
          <div className="tally-books-section-head">
            <h3>This morning</h3>
            <button type="button" className="tally-books-btn" disabled={busy !== null || !connected} onClick={() => void run("now")}>
              <RefreshCw size={13} />
              {busy === "brief" ? "Reading…" : "Read now"}
            </button>
          </div>
          {file.briefFigures ? (
            <div className="tally-books-stats">
              <div>
                <span>Sales</span>
                <strong>{formatInr(file.briefFigures.salesYesterday)}</strong>
              </div>
              <div>
                <span>Collected</span>
                <strong>{formatInr(file.briefFigures.collectionsYesterday)}</strong>
              </div>
              <div>
                <span>Cash</span>
                <strong>{formatInr(file.briefFigures.cash)}</strong>
              </div>
              <div>
                <span>Bank</span>
                <strong>{formatInr(file.briefFigures.bank)}</strong>
              </div>
            </div>
          ) : null}
          {file.briefText ? <p className="tally-books-brief">{file.briefText}</p> : (
            <p className="tally-books-hint">No brief yet. It appears after the time above, once Tally answers.</p>
          )}
          {file.briefText ? (
            <button
              type="button"
              className="tally-books-btn tally-books-btn-primary"
              onClick={() => void openUrl(whatsAppLink(file.briefText ?? ""))}
            >
              <MessageCircle size={14} />
              Open in WhatsApp
            </button>
          ) : null}
          <p className="tally-books-hint">Sales means {file.salesDefinition}</p>
        </section>

        <section className="tally-books-card">
          <div className="tally-books-section-head">
            <h3>Overdue</h3>
            <button
              type="button"
              className="tally-books-btn"
              disabled={checking || !connected || !file.briefFigures}
              onClick={() => void runCheck()}
            >
              {checking ? "Checking…" : "Check against Tally"}
            </button>
          </div>
          {file.openBills.length === 0 ? (
            <p className="tally-books-hint">No bills on the last read.</p>
          ) : (
            <>
              <p className="tally-books-age">
                <span>Just crossed today</span>
                <strong>{formatInr(picture.justCrossed.total)}</strong>
                <span>
                  {picture.justCrossed.billCount} bills · {picture.justCrossed.parties.length} parties · due {today}
                </span>
              </p>
              {picture.justCrossed.parties.slice(0, 5).length > 0 ? (
                <ul className="tally-books-list">
                  {picture.justCrossed.parties.slice(0, 5).map((row) => (
                    <li key={row.party}>
                      <button type="button" className="tally-books-party" onClick={() => openParty(row.party)}>
                        <strong>{row.party}</strong>
                        <span>{row.billCount} {row.billCount === 1 ? "bill" : "bills"}</span>
                      </button>
                      <strong className="tally-books-amount">{formatInr(row.total)}</strong>
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="tally-books-age">
                <span>Not yet due</span>
                <strong>{formatInr(picture.notYetDue.total)}</strong>
                <span>{picture.notYetDue.billCount} bills · {picture.notYetDue.partyCount} parties</span>
              </p>
              <ul className="tally-books-buckets">
                {picture.buckets.map((bucket) => (
                  <li key={bucket.id}>
                    <span>{bucket.label}</span>
                    <strong>{formatInr(bucket.total)}</strong>
                    <span>{bucket.billCount} bills · {bucket.partyCount} parties</span>
                  </li>
                ))}
              </ul>
              <p className={picture.matches ? "tally-books-reconcile" : "tally-books-reconcile is-short"}>
                {overdueReconcileText(picture)}
              </p>
              {file.billsTruncated ? (
                <p className="tally-books-stale">
                  The bill list stopped early. Totals can be short of Tally.
                </p>
              ) : null}
            </>
          )}
          {checks ? (
            <ul className="tally-books-checks">
              {checks.map((check) => (
                <li key={check.label} className={check.status === "pass" ? "is-pass" : "is-warning"}>
                  <strong>{check.status === "pass" ? "Pass" : "Warning"} · {check.label}</strong>
                  <span>{check.detail}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="tally-books-card">
          <h3>Who to call</h3>
          <p className="tally-books-hint">Outstanding means {file.outstandingDefinition}</p>
          {callList.length === 0 ? (
            <p className="tally-books-hint">No overdue bills on the last read.</p>
          ) : (
            <ul className="tally-books-list">
              {callList.map((row) => (
                <li key={row.party}>
                  <button type="button" className="tally-books-party" onClick={() => openParty(row.party)}>
                    <strong>{row.party}</strong>
                    <span>
                      {row.daysOverdue} days
                      {row.note ? <em className={`tally-books-kind is-${row.note.kind}`}>{labelKind(row.note.kind)}</em> : null}
                    </span>
                  </button>
                  <strong className="tally-books-amount">{formatInr(row.amount)}</strong>
                  <button
                    type="button"
                    className="tally-books-btn tally-books-btn-wa"
                    aria-label={`WhatsApp ${row.party}`}
                    onClick={() =>
                      void openUrl(whatsAppLink(partyReminderText(file, row), row.note?.phone))
                    }
                  >
                    <MessageCircle size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {billsFor ? (
            <div className="tally-books-bills">
              <h4>{billsFor}</h4>
              {billError ? <p className="tally-books-stale">{billError}</p> : null}
              {bills.length === 0 && !billError ? <p className="tally-books-hint">No open bills for this party.</p> : null}
              <ul>
                {bills.map((bill) => (
                  <li key={`${bill.ref}-${bill.due}-${bill.amount}`}>
                    <span>{bill.ref}</span>
                    <span>{bill.due || "No due date"}</span>
                    <span>{bill.daysLabel}</span>
                    <strong>{bill.amount}</strong>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <section className="tally-books-card">
          <h3>Remember</h3>
          <form
            className="tally-books-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!company.trim() || !party.trim()) return;
              remember(company, { party, kind, phone });
              setParty("");
              setPhone("");
            }}
          >
            <input
              value={party}
              onChange={(event) => setParty(event.target.value)}
              placeholder="Party name"
              aria-label="Party name"
            />
            <select value={kind} onChange={(event) => setKind(event.target.value as NoteKind)} aria-label="Note">
              {KINDS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="Phone, if you have it"
              aria-label="Phone"
            />
            <button type="submit" className="tally-books-btn tally-books-btn-primary">Save</button>
          </form>
          {file.notes.length > 0 ? (
            <ul className="tally-books-list">
              {file.notes.map((note) => (
                <li key={note.party}>
                  <span className="tally-books-note">
                    <strong>{note.party}</strong>
                    <span>
                      <em className={`tally-books-kind is-${note.kind}`}>{labelKind(note.kind)}</em>
                      {note.phone ? note.phone : ""}
                    </span>
                  </span>
                  <button type="button" className="tally-books-btn" onClick={() => forget(company, note.party)}>Remove</button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tally-books-hint">A dispute, a callback, or a party to leave off the list.</p>
          )}
        </section>

        <section className="tally-books-card">
          <h3>Pinned questions</h3>
          <form
            className="tally-books-form tally-books-form-pin"
            onSubmit={(event) => {
              event.preventDefault();
              pin(company, question);
              setQuestion("");
            }}
          >
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask this again on live Tally"
              aria-label="Pinned question"
            />
            <button type="submit" className="tally-books-btn" disabled={file.pins.length >= 5}>Pin</button>
          </form>
          {file.pins.length > 0 ? (
            <ul className="tally-books-list">
              {file.pins.map((item) => (
                <li key={item}>
                  <span className="tally-books-pin">{item}</span>
                  <span className="tally-books-pin-actions">
                    <button type="button" className="tally-books-btn" onClick={() => { askPin(item); onClose(); }}>Run</button>
                    <button type="button" className="tally-books-btn" onClick={() => unpin(company, item)}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tally-books-hint">Up to five questions. Run asks them again on a fresh Tally read.</p>
          )}
        </section>

        <section className="tally-books-card">
          <h3>Definitions</h3>
          <label>
            Sales
            <textarea
              value={file.salesDefinition}
              onChange={(event) => patch(company, { salesDefinition: event.target.value })}
            />
          </label>
          <label>
            Outstanding
            <textarea
              value={file.outstandingDefinition}
              onChange={(event) => patch(company, { outstandingDefinition: event.target.value })}
            />
          </label>
        </section>

        <section className="tally-books-card">
          <div className="tally-books-section-head">
            <h3>Month pack</h3>
            <button type="button" className="tally-books-btn" disabled={busy !== null || !connected} onClick={() => void run("pack")}>
              {busy === "pack" ? "Reading…" : "Build this month"}
            </button>
          </div>
          {file.packs.length === 0 ? (
            <p className="tally-books-hint">The pack stays in this company file. Another company does not see it.</p>
          ) : (
            file.packs.map((pack) => (
              <article key={pack.month} className="tally-books-pack">
                <h4>{pack.month}</h4>
                <p>{pack.narrative}</p>
                <div className="tally-books-stats">
                  <div>
                    <span>Cash</span>
                    <strong>{formatInr(pack.cash)}</strong>
                  </div>
                  <div>
                    <span>Bank</span>
                    <strong>{formatInr(pack.bank)}</strong>
                  </div>
                </div>
                {pack.exceptions.length > 0 ? (
                  <ul>
                    {pack.exceptions.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))
          )}
        </section>
      </section>
    </div>
  );
}

function labelKind(kind: NoteKind): string {
  return KINDS.find((item) => item.id === kind)?.label ?? kind;
}

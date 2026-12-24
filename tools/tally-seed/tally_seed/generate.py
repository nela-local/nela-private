from __future__ import annotations

import json
import random
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from .import_builders import (
    BillAllocation,
    GroupSpec,
    LedgerSpec,
    EntryLeg,
    VoucherSpec,
    build_masters_xml,
    build_vouchers_xml,
    voucher_balanced,
)
from .safety import ensure_seed_company

SCENARIO_DIR = Path(__file__).resolve().parents[1] / "scenarios"

FIRST = [
    "Acme", "Bharat", "Coastal", "Delta", "Everest", "Falcon", "Ganga", "Horizon",
    "Indigo", "Jupiter", "Kaveri", "Lotus", "Metro", "Nexus", "Omega", "Pearl",
    "Quantum", "Ravi", "Summit", "Triveni", "Udaya", "Vertex", "Willow", "Zenith",
]
LAST = [
    "Traders", "Enterprises", "Agency", "Stores", "Supplies", "Mart", "Corp",
    "Industries", "Distributors", "Wholesale", "Retail", "Logistics", "Pharma",
]
UNICODE_SUFFIX = [" व्यापार", " स्टोर्स", " एजेंसी"]


def load_scenario(name: str) -> dict[str, Any]:
    path = SCENARIO_DIR / f"{name}.yaml"
    if not path.exists():
        raise FileNotFoundError(f"Scenario not found: {path}")
    try:
        import yaml  # type: ignore
    except ImportError as e:
        raise SystemExit(
            "PyYAML required. Run: pip install -r tools/tally-seed/requirements.txt"
        ) from e
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Scenario YAML must be a mapping")
    return data


def _party_name(rng: random.Random, i: int, unicode_names: bool, prefix: str = "") -> str:
    base = f"{prefix}{rng.choice(FIRST)} {rng.choice(LAST)} {i:04d}"
    if unicode_names and i % 7 == 0:
        base = f"{base}{rng.choice(UNICODE_SUFFIX)}"
    if i % 11 == 0:
        base = f"{base} & Co."
    return base


def _intl_party_name(rng: random.Random, i: int, scenario: dict[str, Any]) -> str:
    firsts = scenario.get("international_names") or ["Global", "Pacific"]
    suf = scenario.get("international_suffixes") or ["LLC", "Ltd"]
    return f"INTL {rng.choice(firsts)} {rng.choice(LAST)} {rng.choice(suf)} {i:04d}"


def _pick_type(rng: random.Random, mix: dict[str, float]) -> str:
    keys = list(mix.keys())
    weights = [float(mix[k]) for k in keys]
    return rng.choices(keys, weights=weights, k=1)[0]


def _round2(x: float) -> float:
    return round(x + 1e-9, 2)


def _mark_party_new_ref(legs: list[EntryLeg], party: str, bill_ref: str) -> None:
    """Attach New Ref bill allocation on the party ledger leg (opens AR/AP bill)."""
    for e in legs:
        if e.ledger == party:
            e.is_party_ledger = True
            e.bill_allocations = [
                BillAllocation(name=bill_ref, bill_type="New Ref", amount=e.amount)
            ]
            return


def _mark_party_agst_ref(
    legs: list[EntryLeg], party: str, bill_ref: str, settle_amount: float
) -> None:
    """Attach Agst Ref on the party leg to settle an open bill.

    settle_amount is the absolute amount being settled; sign follows the party leg.
    """
    for e in legs:
        if e.ledger == party:
            e.is_party_ledger = True
            # Party leg amount already carries the correct sign for Receipt/Payment.
            e.bill_allocations = [
                BillAllocation(
                    name=bill_ref, bill_type="Agst Ref", amount=e.amount
                )
            ]
            # settle_amount kept for callers that track residual open bills
            _ = settle_amount
            return


def _iter_allowed_dates(
    start: date,
    end: date,
    allowed_dom: list[int] | None,
) -> list[date]:
    """Return trading dates from start..end inclusive.

    If allowed_dom is set (e.g. [1, 2] for Edit Log EDU), only those
    days-of-month are included.
    """
    out: list[date] = []
    d = start
    while d <= end:
        if not allowed_dom or d.day in allowed_dom:
            out.append(d)
        d += timedelta(days=1)
    return out


def _gst_sales_legs(
    party: str,
    taxable: float,
    gst_rate: float,
    international: bool,
    sales_dom: str,
    sales_exp: str,
    cgst: str,
    sgst: str,
    igst: str,
) -> tuple[list[EntryLeg], float]:
    if international:
        tax = _round2(taxable * gst_rate)
        total = _round2(taxable + tax)
        legs = [
            EntryLeg(party, -total, True),
            EntryLeg(sales_exp, taxable, False),
            EntryLeg(igst, tax, False),
        ]
    else:
        tax = _round2(taxable * gst_rate / 2)
        total = _round2(taxable + tax * 2)
        legs = [
            EntryLeg(party, -total, True),
            EntryLeg(sales_dom, taxable, False),
            EntryLeg(cgst, tax, False),
            EntryLeg(sgst, tax, False),
        ]
    return legs, total


def _gst_purchase_legs(
    party: str,
    taxable: float,
    gst_rate: float,
    international: bool,
    purchase_dom: str,
    purchase_imp: str,
    cgst: str,
    sgst: str,
    igst: str,
) -> tuple[list[EntryLeg], float]:
    if international:
        tax = _round2(taxable * gst_rate)
        total = _round2(taxable + tax)
        legs = [
            EntryLeg(purchase_imp, -taxable, True),
            EntryLeg(igst, -tax, True),
            EntryLeg(party, total, False),
        ]
    else:
        tax = _round2(taxable * gst_rate / 2)
        total = _round2(taxable + tax * 2)
        legs = [
            EntryLeg(purchase_dom, -taxable, True),
            EntryLeg(cgst, -tax, True),
            EntryLeg(sgst, -tax, True),
            EntryLeg(party, total, False),
        ]
    return legs, total


def build_company_plan(scenario: dict[str, Any], scale: str, seed: int = 42) -> dict[str, Any]:
    rng = random.Random(seed)
    company = ensure_seed_company(scenario.get("company", "NELA Seed Co"))
    scales = scenario["scales"][scale]
    bill_wise = bool(scenario.get("bill_wise", False))
    gst = bool(scenario.get("gst", True))
    amount_cfg = scenario["amount"]
    gst_rate = float(amount_cfg.get("gst_rate", 0.18))
    prefix = scenario.get("voucher_number_prefix", "SEED")
    intl_share = float(scales.get("intl_share", 0.3))

    groups = [GroupSpec(g["name"], g["parent"]) for g in scenario.get("groups", [])]

    ledgers: list[LedgerSpec] = []
    for row in scenario.get("income_expense_ledgers", []):
        ledgers.append(LedgerSpec(row["name"], row["parent"]))
    for row in scenario.get("cash_bank_ledgers", []):
        ledgers.append(LedgerSpec(row["name"], row["parent"]))
    if gst:
        for row in scenario.get("gst_ledgers", []):
            ledgers.append(LedgerSpec(row["name"], row["parent"]))

    # --- parties (domestic + international) ---
    debtors_dom: list[str] = []
    debtors_intl: list[str] = []
    creditors_dom: list[str] = []
    creditors_intl: list[str] = []

    # Legacy small/medium/large scales
    if "n_debtors" in scales:
        debtor_parents = [g.name for g in groups if g.parent == "Sundry Debtors"] or [
            "Sundry Debtors"
        ]
        creditor_parents = [g.name for g in groups if g.parent == "Sundry Creditors"] or [
            "Sundry Creditors"
        ]
        for i in range(int(scales["n_debtors"])):
            name = _party_name(rng, i + 1, scales.get("unicode_names", False), prefix="D-")
            parent = debtor_parents[i % len(debtor_parents)]
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            debtors_dom.append(name)
        for i in range(int(scales["n_creditors"])):
            name = _party_name(
                rng, 10_000 + i + 1, scales.get("unicode_names", False), prefix="C-"
            )
            parent = creditor_parents[i % len(creditor_parents)]
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            creditors_dom.append(name)
    else:
        # Stress scale with domestic/international split
        n_dd = int(scales.get("n_debtors_domestic", 50))
        n_di = int(scales.get("n_debtors_international", 30))
        n_cd = int(scales.get("n_creditors_domestic", 30))
        n_ci = int(scales.get("n_creditors_international", 20))
        for i in range(n_dd):
            name = _party_name(rng, i + 1, scales.get("unicode_names", False), prefix="DOM-")
            parent = "West Zone Debtors" if i % 2 == 0 else "East Zone Debtors"
            if not any(g.name == parent for g in groups):
                parent = "Sundry Debtors"
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            debtors_dom.append(name)
        for i in range(n_di):
            name = _intl_party_name(rng, i + 1, scenario)
            parent = "Overseas Debtors"
            if not any(g.name == parent for g in groups):
                parent = "Sundry Debtors"
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            debtors_intl.append(name)
        for i in range(n_cd):
            name = _party_name(
                rng, 20_000 + i + 1, scales.get("unicode_names", False), prefix="DOM-V-"
            )
            parent = "Local Creditors"
            if not any(g.name == parent for g in groups):
                parent = "Sundry Creditors"
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            creditors_dom.append(name)
        for i in range(n_ci):
            name = _intl_party_name(rng, 5_000 + i + 1, scenario)
            # distinguish creditor names
            name = name.replace("INTL ", "INTL-V ", 1)
            parent = "Overseas Creditors"
            if not any(g.name == parent for g in groups):
                parent = "Sundry Creditors"
            ledgers.append(LedgerSpec(name, parent, bill_wise=bill_wise))
            creditors_intl.append(name)

    # Bill-wise Outstandings: also create parties directly under Sundry Debtors /
    # Sundry Creditors so Bills Receivable/Payable + CHILDOF reports fill even
    # without nested-group walkers.
    if bill_wise:
        n_direct_ar = int(scales.get("n_direct_debtors", 40))
        n_direct_ap = int(scales.get("n_direct_creditors", 30))
        for i in range(n_direct_ar):
            name = _party_name(rng, 50_000 + i + 1, False, prefix="AR-")
            ledgers.append(LedgerSpec(name, "Sundry Debtors", bill_wise=True))
            debtors_dom.append(name)
        for i in range(n_direct_ap):
            name = _party_name(rng, 60_000 + i + 1, False, prefix="AP-")
            ledgers.append(LedgerSpec(name, "Sundry Creditors", bill_wise=True))
            creditors_dom.append(name)

    debtors = debtors_dom + debtors_intl
    creditors = creditors_dom + creditors_intl
    is_intl_party = {n: True for n in debtors_intl + creditors_intl}
    for n in debtors_dom + creditors_dom:
        is_intl_party[n] = False

    fy = date.fromisoformat(scenario["fy_start"])
    fy_end = date.fromisoformat(scenario.get("fy_end") or scenario["fy_start"])
    allowed_dom = scenario.get("allowed_days_of_month")

    # Legacy day count vs stress allowed-day packing
    if "vouchers_per_allowed_day" in scales:
        dates = _iter_allowed_dates(fy, fy_end, allowed_dom)
        vpd = int(scales["vouchers_per_allowed_day"])
    else:
        n_days = int(scales["n_days"])
        dates = [fy + timedelta(days=i) for i in range(n_days)]
        if allowed_dom:
            dates = [d for d in dates if d.day in allowed_dom]
        vpd = int(scales["vouchers_per_day"])

    long_narr = bool(scales.get("long_narration", False))
    mix = scenario["voucher_mix"]
    amin = float(amount_cfg["min"])
    amax = float(amount_cfg["max"])

    cash_ledgers = [x["name"] for x in scenario.get("cash_bank_ledgers", [])]
    sales_l = "Sales"
    sales_exp = "Sales - Export" if any(
        l.name == "Sales - Export" for l in ledgers
    ) else "Sales"
    purchase_l = "Purchase"
    purchase_imp = "Purchase - Import" if any(
        l.name == "Purchase - Import" for l in ledgers
    ) else "Purchase"
    cgst, sgst, igst = "CGST", "SGST", "IGST"

    # Outstanding trackers for realistic receipts/payments
    ar: dict[str, float] = {n: 0.0 for n in debtors}
    ap: dict[str, float] = {n: 0.0 for n in creditors}
    # Open bills for Agst Ref settlements (party -> [{ref, amount}])
    open_ar_bills: dict[str, list[dict[str, Any]]] = {n: [] for n in debtors}
    open_ap_bills: dict[str, list[dict[str, Any]]] = {n: [] for n in creditors}

    vouchers: list[VoucherSpec] = []
    counters: dict[str, int] = {}
    counters_dom = 0
    counters_intl = 0

    for day in dates:
        for _ in range(vpd):
            vtype = _pick_type(rng, mix)
            counters[vtype] = counters.get(vtype, 0) + 1
            vno = f"{prefix}-{vtype[:1].upper()}{vtype[-1].upper()}-{counters[vtype]:06d}"
            base = _round2(rng.uniform(amin, amax))
            party = None
            legs: list[EntryLeg] = []
            international = False
            reference: str | None = None

            if vtype == "Sales":
                international = rng.random() < intl_share and bool(debtors_intl)
                pool = debtors_intl if international else (debtors_dom or debtors)
                party = rng.choice(pool)
                international = is_intl_party.get(party, False)
                if gst:
                    legs, total = _gst_sales_legs(
                        party,
                        base,
                        gst_rate,
                        international,
                        sales_l,
                        sales_exp,
                        cgst,
                        sgst,
                        igst,
                    )
                else:
                    total = base
                    legs = [EntryLeg(party, -base, True), EntryLeg(sales_l, base, False)]
                ar[party] = _round2(ar.get(party, 0.0) + total)
                if bill_wise:
                    reference = vno
                    _mark_party_new_ref(legs, party, vno)
                    open_ar_bills.setdefault(party, []).append(
                        {"ref": vno, "amount": total}
                    )
                counters_intl += int(international)
                counters_dom += int(not international)
            elif vtype == "Purchase":
                international = rng.random() < intl_share and bool(creditors_intl)
                pool = creditors_intl if international else (creditors_dom or creditors)
                party = rng.choice(pool)
                international = is_intl_party.get(party, False)
                if gst:
                    legs, total = _gst_purchase_legs(
                        party,
                        base,
                        gst_rate,
                        international,
                        purchase_l,
                        purchase_imp,
                        cgst,
                        sgst,
                        igst,
                    )
                else:
                    total = base
                    legs = [
                        EntryLeg(purchase_l, -base, True),
                        EntryLeg(party, base, False),
                    ]
                ap[party] = _round2(ap.get(party, 0.0) + total)
                if bill_wise:
                    reference = vno
                    _mark_party_new_ref(legs, party, vno)
                    open_ap_bills.setdefault(party, []).append(
                        {"ref": vno, "amount": total}
                    )
                counters_intl += int(international)
                counters_dom += int(not international)
            elif vtype == "Receipt":
                # Prefer parties with open bill-wise receivables
                billed = [p for p, bills in open_ar_bills.items() if bills]
                owed = [p for p, bal in ar.items() if bal > 1]
                party = (
                    rng.choice(billed)
                    if billed
                    else (rng.choice(owed) if owed else rng.choice(debtors))
                )
                international = is_intl_party.get(party, False)
                due = ar.get(party, 0.0)
                bills = open_ar_bills.get(party) or []
                if bill_wise and bills:
                    bill = bills[0]
                    pay = _round2(
                        min(bill["amount"], max(amin, bill["amount"] * rng.uniform(0.3, 1.0)))
                    )
                    bank = (
                        "SBI EEFC"
                        if international and "SBI EEFC" in cash_ledgers
                        else rng.choice(cash_ledgers)
                    )
                    legs = [
                        EntryLeg(bank, -pay, True),
                        EntryLeg(party, pay, False),
                    ]
                    _mark_party_agst_ref(legs, party, bill["ref"], pay)
                    residual = _round2(bill["amount"] - pay)
                    if residual > 0.5:
                        bill["amount"] = residual
                    else:
                        bills.pop(0)
                    ar[party] = _round2(max(0.0, due - pay))
                else:
                    pay = (
                        _round2(min(due, max(amin, due * rng.uniform(0.2, 1.0))))
                        if due > 1
                        else base
                    )
                    bank = (
                        "SBI EEFC"
                        if international and "SBI EEFC" in cash_ledgers
                        else rng.choice(cash_ledgers)
                    )
                    legs = [
                        EntryLeg(bank, -pay, True),
                        EntryLeg(party, pay, False),
                    ]
                    ar[party] = _round2(max(0.0, due - pay))
            elif vtype == "Payment":
                billed = [p for p, bills in open_ap_bills.items() if bills]
                owed = [p for p, bal in ap.items() if bal > 1]
                party = (
                    rng.choice(billed)
                    if billed
                    else (rng.choice(owed) if owed else rng.choice(creditors))
                )
                international = is_intl_party.get(party, False)
                due = ap.get(party, 0.0)
                bills = open_ap_bills.get(party) or []
                if bill_wise and bills:
                    bill = bills[0]
                    pay = _round2(
                        min(bill["amount"], max(amin, bill["amount"] * rng.uniform(0.3, 1.0)))
                    )
                    bank = (
                        "SBI EEFC"
                        if international and "SBI EEFC" in cash_ledgers
                        else rng.choice(cash_ledgers)
                    )
                    legs = [
                        EntryLeg(party, -pay, True),
                        EntryLeg(bank, pay, False),
                    ]
                    _mark_party_agst_ref(legs, party, bill["ref"], pay)
                    residual = _round2(bill["amount"] - pay)
                    if residual > 0.5:
                        bill["amount"] = residual
                    else:
                        bills.pop(0)
                    ap[party] = _round2(max(0.0, due - pay))
                else:
                    pay = (
                        _round2(min(due, max(amin, due * rng.uniform(0.2, 1.0))))
                        if due > 1
                        else base
                    )
                    bank = (
                        "SBI EEFC"
                        if international and "SBI EEFC" in cash_ledgers
                        else rng.choice(cash_ledgers)
                    )
                    legs = [
                        EntryLeg(party, -pay, True),
                        EntryLeg(bank, pay, False),
                    ]
                    ap[party] = _round2(max(0.0, due - pay))
            elif vtype == "Contra":
                a, b = (
                    rng.sample(cash_ledgers, 2)
                    if len(cash_ledgers) >= 2
                    else (cash_ledgers[0], cash_ledgers[0])
                )
                legs = [EntryLeg(a, -base, True), EntryLeg(b, base, False)]
            elif vtype == "Credit Note":
                party = rng.choice(debtors)
                international = is_intl_party.get(party, False)
                sales_head = sales_exp if international else sales_l
                legs = [
                    EntryLeg(sales_head, -base, True),
                    EntryLeg(party, base, False),
                ]
                if bill_wise and open_ar_bills.get(party):
                    bill = open_ar_bills[party][0]
                    settle = _round2(min(base, bill["amount"]))
                    # Adjust party amount to settle amount if partial
                    legs[-1].amount = settle
                    legs[0].amount = -settle
                    _mark_party_agst_ref(legs, party, bill["ref"], settle)
                    residual = _round2(bill["amount"] - settle)
                    if residual > 0.5:
                        bill["amount"] = residual
                    else:
                        open_ar_bills[party].pop(0)
                    ar[party] = _round2(max(0.0, ar.get(party, 0.0) - settle))
                else:
                    ar[party] = _round2(max(0.0, ar.get(party, 0.0) - base))
            elif vtype == "Debit Note":
                party = rng.choice(creditors)
                international = is_intl_party.get(party, False)
                purchase_head = purchase_imp if international else purchase_l
                legs = [
                    EntryLeg(party, -base, True),
                    EntryLeg(purchase_head, base, False),
                ]
                if bill_wise and open_ap_bills.get(party):
                    bill = open_ap_bills[party][0]
                    settle = _round2(min(base, bill["amount"]))
                    legs[0].amount = -settle
                    legs[1].amount = settle
                    _mark_party_agst_ref(legs, party, bill["ref"], settle)
                    residual = _round2(bill["amount"] - settle)
                    if residual > 0.5:
                        bill["amount"] = residual
                    else:
                        open_ap_bills[party].pop(0)
                    ap[party] = _round2(max(0.0, ap.get(party, 0.0) - settle))
                else:
                    ap[party] = _round2(max(0.0, ap.get(party, 0.0) - base))
            else:  # Journal
                party = rng.choice(debtors + creditors)
                expense = "Freight Inward"
                legs = [
                    EntryLeg(expense, -base, True),
                    EntryLeg(party, base, False),
                ]

            scope = "INTL" if international else "DOM"
            narr = f"{vtype} {scope} {vno} {day.isoformat()}"
            if long_narr:
                narr = (
                    f"{narr} | party={party or '-'} | auto NELA stress seed "
                    f"| AR/AP chain. " + ("·" * 40)
                )

            vouchers.append(
                VoucherSpec(
                    vch_type=vtype,
                    date=day,
                    party=party,
                    narration=narr,
                    legs=legs,
                    voucher_number=vno,
                    reference=reference,
                )
            )

    unbalanced = [v.voucher_number for v in vouchers if not voucher_balanced(v)]
    if unbalanced:
        raise RuntimeError(f"Unbalanced vouchers generated: {unbalanced[:5]}")

    open_ar = sorted(
        ({"party": p, "amount": a} for p, a in ar.items() if a > 0.5),
        key=lambda x: -x["amount"],
    )[:25]
    open_ap = sorted(
        ({"party": p, "amount": a} for p, a in ap.items() if a > 0.5),
        key=lambda x: -x["amount"],
    )[:25]

    return {
        "company": company,
        "scenario": scenario["name"],
        "scale": scale,
        "seed": seed,
        "fy_start": scenario["fy_start"],
        "fy_end": scenario.get("fy_end"),
        "allowed_days_of_month": allowed_dom,
        "trading_dates": [d.isoformat() for d in dates],
        "gst": gst,
        "groups": [{"name": g.name, "parent": g.parent} for g in groups],
        "ledgers": [
            {"name": l.name, "parent": l.parent, "bill_wise": l.bill_wise} for l in ledgers
        ],
        "debtors": debtors,
        "creditors": creditors,
        "debtors_domestic": debtors_dom,
        "debtors_international": debtors_intl,
        "creditors_domestic": creditors_dom,
        "creditors_international": creditors_intl,
        "vouchers": vouchers,
        "stats": {
            "n_groups": len(groups),
            "n_ledgers": len(ledgers),
            "n_vouchers": len(vouchers),
            "n_trading_dates": len(dates),
            "vouchers_per_day": vpd,
            "by_type": dict(counters),
            "sales_domesticish": counters_dom,
            "sales_purchase_intl": counters_intl,
            "open_ar_sample": open_ar,
            "open_ap_sample": open_ap,
            "open_ar_total": _round2(sum(ar.values())),
            "open_ap_total": _round2(sum(ap.values())),
        },
    }


def write_seed(
    out_dir: Path,
    plan: dict[str, Any],
    voucher_batch_size: int = 100,
) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    company = plan["company"]
    groups = [GroupSpec(**g) for g in plan["groups"]]
    ledgers = [
        LedgerSpec(name=l["name"], parent=l["parent"], bill_wise=l.get("bill_wise", False))
        for l in plan["ledgers"]
    ]
    vouchers: list[VoucherSpec] = plan["vouchers"]

    # Split masters: groups first, then ledgers (TallyHelp guidance)
    g_stem, g_xml = build_masters_xml(company, groups, [], "01_groups")
    (out_dir / f"{g_stem}.xml").write_text(g_xml, encoding="utf-8")
    l_stem, l_xml = build_masters_xml(company, [], ledgers, "02_ledgers")
    (out_dir / f"{l_stem}.xml").write_text(l_xml, encoding="utf-8")

    manifest_files = [f"{g_stem}.xml", f"{l_stem}.xml"]
    for bi, start in enumerate(range(0, len(vouchers), voucher_batch_size)):
        batch = vouchers[start : start + voucher_batch_size]
        vstem, vxml = build_vouchers_xml(company, batch, bi)
        fname = f"03_{vstem}.xml"
        (out_dir / fname).write_text(vxml, encoding="utf-8")
        manifest_files.append(fname)

    # JSON-safe stats (no non-serializable)
    stats = plan["stats"]
    manifest = {
        "company": company,
        "scenario": plan["scenario"],
        "scale": plan["scale"],
        "seed": plan["seed"],
        "fy_start": plan["fy_start"],
        "fy_end": plan.get("fy_end"),
        "allowed_days_of_month": plan.get("allowed_days_of_month"),
        "trading_dates": plan.get("trading_dates"),
        "stats": stats,
        "files": manifest_files,
        "order": ["All Masters (groups)", "All Masters (ledgers)", "Vouchers"],
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2), encoding="utf-8"
    )
    summary = {
        **manifest,
        "debtors_domestic_sample": plan.get("debtors_domestic", [])[:8],
        "debtors_international_sample": plan.get("debtors_international", [])[:8],
        "creditors_domestic_sample": plan.get("creditors_domestic", [])[:8],
        "creditors_international_sample": plan.get("creditors_international", [])[:8],
    }
    (out_dir / "plan_summary.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return manifest

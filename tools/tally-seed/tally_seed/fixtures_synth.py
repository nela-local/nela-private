"""Synthesize Export-shaped XML fixtures when live Tally is unavailable."""

from __future__ import annotations

from pathlib import Path

from .generate import build_company_plan, load_scenario
from .xml_util import escape_xml, yyyymmdd


def _ledger_block(name: str, parent: str, closing: float | None) -> str:
    bal = ""
    if closing is not None:
        bal = f"     <CLOSINGBALANCE>{closing:.2f}</CLOSINGBALANCE>\n"
    return f"""    <LEDGER NAME="{escape_xml(name)}" RESERVEDNAME="">
     <PARENT TYPE="String">{escape_xml(parent)}</PARENT>
{bal}    </LEDGER>
"""


def _group_block(name: str, parent: str) -> str:
    return f"""    <GROUP NAME="{escape_xml(name)}">
     <PARENT>{escape_xml(parent)}</PARENT>
    </GROUP>
"""


def _voucher_block(v) -> str:
    party = (
        f" <PARTYLEDGERNAME>{escape_xml(v.party)}</PARTYLEDGERNAME>\n" if v.party else ""
    )
    legs = ""
    for e in v.entries:
        deemed = "Yes" if e.is_deemed_positive else "No"
        legs += f""" <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>{escape_xml(e.ledger)}</LEDGERNAME>
  <ISDEEMEDPOSITIVE>{deemed}</ISDEEMEDPOSITIVE>
  <AMOUNT>{e.amount:.2f}</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
"""
    return f"""<VOUCHER VCHTYPE="{escape_xml(v.vch_type)}" ACTION="Create">
 <DATE>{yyyymmdd(v.date)}</DATE>
 <VOUCHERNUMBER>{escape_xml(v.voucher_number)}</VOUCHERNUMBER>
 <VOUCHERTYPENAME>{escape_xml(v.vch_type)}</VOUCHERTYPENAME>
{party} <NARRATION>{escape_xml(v.narration[:200])}</NARRATION>
{legs}</VOUCHER>
"""


def _envelope(body: str) -> str:
    return f"""<?xml version="1.0"?>
<ENVELOPE>
 <HEADER>
  <VERSION>1</VERSION>
  <STATUS>1</STATUS>
 </HEADER>
 <BODY>
  <DATA>
{body}
  </DATA>
 </BODY>
</ENVELOPE>
"""


def generate_fixtures(
    scenario_name: str,
    scale: str,
    out_dir: Path,
    seed: int = 42,
    daybook_limit: int | None = None,
) -> dict:
    scenario = load_scenario(scenario_name)
    plan = build_company_plan(scenario, scale, seed=seed)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Companies
    (out_dir / "list_companies.xml").write_text(
        _envelope(
            f"""   <COLLECTION>
    <COMPANY>
     <NAME>{escape_xml(plan['company'])}</NAME>
    </COMPANY>
   </COLLECTION>
"""
        ),
        encoding="utf-8",
    )

    # Groups
    reserved = [
        ("Sundry Debtors", "Current Assets"),
        ("Sundry Creditors", "Current Liabilities"),
        ("Cash-in-Hand", "Current Assets"),
        ("Bank Accounts", "Current Assets"),
        ("Sales Accounts", "Income"),
        ("Purchase Accounts", "Expenses"),
        ("Duties & Taxes", "Current Liabilities"),
    ]
    gbody = "   <COLLECTION>\n"
    for name, parent in reserved:
        gbody += _group_block(name, parent)
    for g in plan["groups"]:
        gbody += _group_block(g["name"], g["parent"])
    gbody += "   </COLLECTION>\n"
    (out_dir / "list_groups.xml").write_text(_envelope(gbody), encoding="utf-8")

    # All ledgers
    lbody = "   <COLLECTION>\n"
    for i, l in enumerate(plan["ledgers"]):
        # Fake closing: debtors positive, creditors negative-ish
        closing = None
        if l["parent"] in ("Sundry Debtors",) or "Debtors" in l["parent"]:
            closing = 1000.0 + (i % 50) * 137.25
        elif "Creditors" in l["parent"]:
            closing = -(800.0 + (i % 40) * 91.5)
        elif l["parent"] in ("Cash-in-Hand", "Bank Accounts"):
            closing = -(5000.0 + i * 10)
        lbody += _ledger_block(l["name"], l["parent"], closing)
    lbody += "   </COLLECTION>\n"
    (out_dir / "list_ledgers.xml").write_text(_envelope(lbody), encoding="utf-8")

    def write_childof(fname: str, parent_substr: str) -> None:
        body = "   <COLLECTION>\n"
        for i, l in enumerate(plan["ledgers"]):
            if parent_substr in l["parent"] or l["parent"] == parent_substr:
                closing = 1000.0 + i * 11.5
                if "Creditor" in parent_substr:
                    closing = -closing
                if parent_substr in ("Cash-in-Hand", "Bank Accounts"):
                    closing = -(2000.0 + i * 5)
                body += _ledger_block(l["name"], l["parent"], closing)
        body += "   </COLLECTION>\n"
        (out_dir / fname).write_text(_envelope(body), encoding="utf-8")

    write_childof("ledgers_debtors.xml", "Debtors")
    write_childof("ledgers_creditors.xml", "Creditors")
    write_childof("ledgers_cash.xml", "Cash-in-Hand")
    write_childof("ledgers_bank.xml", "Bank Accounts")

    # Trial balance DSP pairs
    tb_rows = [
        ("Capital Account", None, "500000.00"),
        ("Fixed Assets", "-120000.00", None),
        ("Sundry Debtors", "-85000.00", None),
        ("Sundry Creditors", None, "42000.00"),
        ("Sales Accounts", None, "310000.00"),
        ("Purchase Accounts", "-180000.00", None),
        ("Cash-in-Hand", "-15000.00", None),
        ("Bank Accounts", "-88000.00", None),
        ("Duties & Taxes", None, "12000.00"),
        ("Profit &amp; Loss A/c", "-62000.00", None),
    ]
    tb = ""
    for name, debit, credit in tb_rows:
        d = debit or ""
        c = credit or ""
        tb += f""" <DSPACCNAME>
  <DSPDISPNAME>{name}</DSPDISPNAME>
 </DSPACCNAME>
 <DSPACCINFO>
  <DSPCLDRAMT><DSPCLDRAMTA>{d}</DSPCLDRAMTA></DSPCLDRAMT>
  <DSPCLCRAMT><DSPCLCRAMTA>{c}</DSPCLCRAMTA></DSPCLCRAMT>
 </DSPACCINFO>
"""
    (out_dir / "trial_balance.xml").write_text(
        f"""<?xml version="1.0"?>
<ENVELOPE>
 <HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER>
 <BODY>
{tb}
 </BODY>
</ENVELOPE>
""",
        encoding="utf-8",
    )

    vouchers = plan["vouchers"]
    if daybook_limit is not None:
        vouchers = vouchers[:daybook_limit]
    elif scale == "large":
        # Cap fixture size but still large enough to stress parsers (>256KiB often)
        vouchers = vouchers[:2500]
    elif scale == "medium":
        vouchers = vouchers[:800]
    else:
        vouchers = vouchers[:120]

    daybook_body = "".join(_voucher_block(v) for v in vouchers)
    (out_dir / "daybook.xml").write_text(
        f"""<?xml version="1.0"?>
<ENVELOPE>
 <HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER>
 <BODY>
{daybook_body}
 </BODY>
</ENVELOPE>
""",
        encoding="utf-8",
    )

    sales = [v for v in vouchers if v.vch_type == "Sales"]
    sales_body = "".join(_voucher_block(v) for v in sales)
    (out_dir / "daybook_sales.xml").write_text(
        f"""<?xml version="1.0"?>
<ENVELOPE>
 <HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER>
 <BODY>
{sales_body}
 </BODY>
</ENVELOPE>
""",
        encoding="utf-8",
    )

    # STATUS=0 sample for error handling tests
    (out_dir / "error_status0.xml").write_text(
        """<?xml version="1.0"?>
<ENVELOPE>
 <HEADER><VERSION>1</VERSION><STATUS>0</STATUS></HEADER>
 <BODY><DATA><LINEERROR>Could not find Report</LINEERROR></DATA></BODY>
</ENVELOPE>
""",
        encoding="utf-8",
    )

    # Multicurrency edge ledger
    (out_dir / "ledgers_multicurrency.xml").write_text(
        _envelope(
            """   <COLLECTION>
    <LEDGER NAME="FX Customer" RESERVEDNAME="">
     <PARENT TYPE="String">Sundry Debtors</PARENT>
     <CLOSINGBALANCE TYPE="Amount">-$44524.70 @ ? 54/$ = -? 2404333.80</CLOSINGBALANCE>
    </LEDGER>
   </COLLECTION>
"""
        ),
        encoding="utf-8",
    )

    meta = {
        "synthetic": True,
        "scenario": plan["scenario"],
        "scale": scale,
        "company": plan["company"],
        "stats": plan["stats"],
        "daybook_vouchers": len(vouchers),
    }
    (out_dir / "SYNTH_META.json").write_text(
        __import__("json").dumps(meta, indent=2), encoding="utf-8"
    )
    return meta

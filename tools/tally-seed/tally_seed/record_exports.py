from __future__ import annotations

from pathlib import Path

from .http_client import post_and_check
from .safety import ensure_localhost, ensure_seed_company
from .xml_util import display_date, export_collection, export_data, nela_ledgers_tdl
from datetime import date


def record_exports(
    host: str,
    port: int,
    company: str,
    out_dir: Path,
    from_date: date | None = None,
    to_date: date | None = None,
) -> dict:
    ensure_localhost(host)
    company = ensure_seed_company(company)
    out_dir.mkdir(parents=True, exist_ok=True)

    fy = from_date or date(2026, 4, 1)
    to = to_date or date(2027, 3, 31)
    fdisp, tdisp = display_date(fy), display_date(to)

    jobs = [
        ("list_companies.xml", export_collection("List of Companies")),
        ("list_ledgers.xml", export_collection("List of Ledgers", company)),
        ("list_groups.xml", export_collection("List of Groups", company)),
        (
            "ledgers_debtors.xml",
            export_collection("NELA Ledgers", company, nela_ledgers_tdl("Sundry Debtors")),
        ),
        (
            "ledgers_creditors.xml",
            export_collection(
                "NELA Ledgers", company, nela_ledgers_tdl("Sundry Creditors")
            ),
        ),
        (
            "ledgers_cash.xml",
            export_collection("NELA Ledgers", company, nela_ledgers_tdl("Cash-in-Hand")),
        ),
        (
            "ledgers_bank.xml",
            export_collection("NELA Ledgers", company, nela_ledgers_tdl("Bank Accounts")),
        ),
        (
            "trial_balance.xml",
            export_data("Trial Balance", company, fdisp, tdisp),
        ),
        (
            "daybook.xml",
            export_data("Day Book", company, fdisp, tdisp),
        ),
        (
            "daybook_sales.xml",
            export_data(
                "Day Book",
                company,
                fdisp,
                tdisp,
                tdl="""      <TDL>
        <TDLMESSAGE>
          <SYSTEM TYPE="Formulae" NAME="NELAVchTypeFilter">$VoucherTypeName = "Sales"</SYSTEM>
        </TDLMESSAGE>
      </TDL>
""",
            ),
        ),
    ]

    written = []
    for fname, xml in jobs:
        body = post_and_check(host, port, xml, timeout=180.0)
        path = out_dir / fname
        path.write_text(body, encoding="utf-8")
        written.append(fname)

    meta = out_dir / "RECORD_META.txt"
    meta.write_text(
        f"company={company}\nhost={host}\nport={port}\nfrom={fdisp}\nto={tdisp}\n",
        encoding="utf-8",
    )
    return {"ok": True, "files": written, "out": str(out_dir)}

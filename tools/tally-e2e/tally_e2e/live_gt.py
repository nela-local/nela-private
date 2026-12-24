"""
Live Tally XML ground-truth snapshot fallback (used when Rust Layer 1 is skipped).
Ensures Layer 2 always validates against the actual live company state in Tally
rather than stale static `plan_summary.json` fixtures.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from .config_loader import E2EConfig
from .tally_http import post_xml


def _parse_num_abs(raw: str | None) -> float | None:
    if not raw:
        return None
    cleaned = re.sub(r"[^0-9.\-]", "", raw)
    if not cleaned or cleaned in ("-", ".", "-."):
        return None
    try:
        return abs(float(cleaned))
    except ValueError:
        return None


def _ledgers_envelope(company: str, child_of: str | None = None) -> str:
    child_xml = f"<CHILDOF>{xml_escape(child_of)}</CHILDOF>" if child_of else ""
    return f"""<ENVELOPE>
 <HEADER>
  <VERSION>1</VERSION>
  <TALLYREQUEST>Export</TALLYREQUEST>
  <TYPE>Collection</TYPE>
  <ID>NelaLiveGtLedgers</ID>
 </HEADER>
 <BODY>
  <DESC>
   <STATICVARIABLES>
    <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
    <SVCURRENTCOMPANY>{xml_escape(company)}</SVCURRENTCOMPANY>
   </STATICVARIABLES>
   <TDL>
    <TDLMESSAGE>
     <COLLECTION NAME="NelaLiveGtLedgers" ISMODIFY="No">
      <TYPE>Ledger</TYPE>
      {child_xml}
      <BELONGSTO>Yes</BELONGSTO>
      <FETCH>NAME,PARENT,CLOSINGBALANCE</FETCH>
     </COLLECTION>
    </TDLMESSAGE>
   </TDL>
  </DESC>
 </BODY>
</ENVELOPE>
"""


def _tb_envelope(company: str) -> str:
    return f"""<ENVELOPE>
 <HEADER>
  <VERSION>1</VERSION>
  <TALLYREQUEST>Export</TALLYREQUEST>
  <TYPE>Data</TYPE>
  <ID>Trial Balance</ID>
 </HEADER>
 <BODY>
  <DESC>
   <STATICVARIABLES>
    <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
    <SVCURRENTCOMPANY>{xml_escape(company)}</SVCURRENTCOMPANY>
   </STATICVARIABLES>
  </DESC>
 </BODY>
</ENVELOPE>
"""


def extract_live_ground_truth(cfg: E2EConfig) -> dict[str, Any]:
    gt: dict[str, Any] = {"company": cfg.company}

    # 1) Trial Balance top magnitude
    try:
        tb_xml = post_xml(cfg.host, cfg.port, _tb_envelope(cfg.company), timeout=45.0)
        amounts = [
            _parse_num_abs(m.group(1))
            for m in re.finditer(
                r"<(?:DSPCLDRAMTA|DSPCLCRAMTA|CLOSINGBALANCE)[^>]*>([^<]+)<",
                tb_xml,
                flags=re.I,
            )
        ]
        vals = [v for v in amounts if v and v > 0]
        if vals:
            gt["tb_top_abs"] = max(vals)
    except Exception:
        pass

    # 2) Sundry Debtors (including child subgroups via BELONGSTO=Yes)
    try:
        debtors_xml = post_xml(
            cfg.host,
            cfg.port,
            _ledgers_envelope(cfg.company, "Sundry Debtors"),
            timeout=45.0,
        )
        clean = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", debtors_xml)
        root = ET.fromstring(clean)
        all_debtors_abs: list[float] = []
        for led in root.iter("LEDGER"):
            bal = _parse_num_abs(led.findtext("CLOSINGBALANCE"))
            if bal is not None:
                all_debtors_abs.append(bal)
        first100_nz = [b for b in all_debtors_abs[:100] if b > 0]
        if first100_nz:
            # Matches `executeTallyListLedgers` default `maxRows = 100` (clamped at 200 in chat)
            gt["debtors_top1_abs"] = max(first100_nz)
        # First 40 in Tally export order matches `executeTallyOutstanding` default `maxRows = 40`
        first40_nz = [b for b in all_debtors_abs[:40] if b > 0]
        if first40_nz:
            gt["outstanding_top_debtor_abs"] = max(first40_nz)
    except Exception:
        pass

    for group_name, gt_key in (
        ("Cash-in-Hand", "cash_total_abs"),
        ("Bank Accounts", "bank_total_abs"),
    ):
        try:
            g_xml = post_xml(
                cfg.host,
                cfg.port,
                _ledgers_envelope(cfg.company, group_name),
                timeout=30.0,
            )
            clean = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", g_xml)
            root = ET.fromstring(clean)
            signed_sum = 0.0
            count = 0
            for led in root.iter("LEDGER"):
                raw_bal = (led.findtext("CLOSINGBALANCE") or "").strip()
                cleaned = re.sub(r"[^0-9.\-]", "", raw_bal)
                if cleaned and cleaned not in ("-", ".", "-."):
                    signed_sum += float(cleaned)
                    count += 1
            if count > 0:
                gt[gt_key] = round(abs(signed_sum), 2)
        except Exception:
            pass

    return gt

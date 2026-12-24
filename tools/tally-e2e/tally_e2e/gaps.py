from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .config_loader import E2EConfig


IMPLEMENTED_EXPORT_SURFACES = [
    {
        "id": "http-xml-export-connect",
        "name": "Connect / scan / ping / status / disconnect",
        "nela_status": "implemented",
        "chat_tools": [],
    },
    {
        "id": "list_ledgers",
        "name": "List ledgers",
        "nela_status": "implemented",
        "chat_tools": ["tally_list_ledgers"],
    },
    {
        "id": "list_groups",
        "name": "List groups",
        "nela_status": "implemented",
        "chat_tools": [],
        "note": "Rust/Api only — not exposed as chat tool",
    },
    {
        "id": "trial_balance",
        "name": "Trial Balance",
        "nela_status": "implemented",
        "chat_tools": ["tally_trial_balance"],
    },
    {
        "id": "daybook",
        "name": "Day Book / vouchers",
        "nela_status": "implemented",
        "chat_tools": ["tally_daybook"],
    },
    {
        "id": "bills",
        "name": "Bills Receivable / Payable",
        "nela_status": "implemented",
        "chat_tools": [],
        "note": "Rust/Api only — not exposed as chat tool",
    },
    {
        "id": "outstanding",
        "name": "Outstanding (Debtors/Creditors)",
        "nela_status": "implemented",
        "chat_tools": ["tally_outstanding"],
    },
    {
        "id": "sales",
        "name": "Sales summary",
        "nela_status": "implemented",
        "chat_tools": ["tally_sales"],
    },
    {
        "id": "cash_bank",
        "name": "Cash & Bank",
        "nela_status": "implemented",
        "chat_tools": ["tally_cash_bank"],
    },
    {
        "id": "live_dashboard",
        "name": "Live dashboard artifact",
        "nela_status": "implemented",
        "chat_tools": ["tally_live_dashboard"],
    },
    {
        "id": "export_excel",
        "name": "Excel export artifact",
        "nela_status": "implemented",
        "chat_tools": ["tally_export_excel"],
    },
]


def load_ecosystem_gaps(cfg: E2EConfig) -> list[dict[str, Any]]:
    gaps: list[dict[str, Any]] = []
    catalog = cfg.api_ecosystem_catalog
    if catalog.is_file():
        data = json.loads(catalog.read_text(encoding="utf-8"))
        for surface in data.get("surfaces") or []:
            status = surface.get("nela_status") or "unknown"
            if status in ("implemented", "implemented_export_subset"):
                continue
            gaps.append(
                {
                    "id": surface.get("id"),
                    "name": surface.get("name"),
                    "nela_status": status,
                    "source": "api-ecosystem.json",
                }
            )
    # Hard-coded product gaps from gap map
    planned = [
        {"id": "balance_sheet", "name": "Balance Sheet", "nela_status": "implemented"},
        {"id": "profit_and_loss", "name": "Profit and Loss", "nela_status": "implemented"},
        {"id": "stock_summary", "name": "Stock Summary", "nela_status": "ignored"},
        {"id": "gst_returns", "name": "GST returns", "nela_status": "ignored"},
        {"id": "import_writes", "name": "Import / write in product", "nela_status": "ignored"},
        {"id": "remote_lan", "name": "Remote LAN hosts", "nela_status": "ignored"},
        {"id": "odbc", "name": "ODBC", "nela_status": "ignored"},
    ]
    seen = {g["id"] for g in gaps}
    for p in planned:
        if p["id"] not in seen:
            gaps.append({**p, "source": "nela-gap-map"})
    return gaps


def coverage_rows(
    layer1: dict[str, Any] | None,
    layer2: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    l1_by = {
        c.get("surface") or c.get("id"): c
        for c in (layer1 or {}).get("cases") or []
    }
    l2_by_tool: dict[str, list[dict[str, Any]]] = {}
    for c in (layer2 or {}).get("cases") or []:
        for t in c.get("expect_tools") or []:
            l2_by_tool.setdefault(t, []).append(c)

    rows = []
    for surf in IMPLEMENTED_EXPORT_SURFACES:
        sid = surf["id"]
        # map ids to layer1 case ids
        aliases = {
            "http-xml-export-connect": ["scan_ports", "connect", "ping", "status", "disconnect"],
            "list_ledgers": ["list_ledgers"],
            "list_groups": ["list_groups"],
            "trial_balance": ["trial_balance"],
            "daybook": ["daybook"],
            "bills": ["bills"],
            "outstanding": ["outstanding"],
            "sales": ["sales"],
            "cash_bank": ["cash_bank"],
            "live_dashboard": [],
            "export_excel": [],
        }
        l1_status = "skipped"
        related = aliases.get(sid, [sid])
        if related:
            statuses = [
                (l1_by.get(a) or {}).get("status") for a in related if a in l1_by
            ]
            if statuses:
                if any(s == "fail" for s in statuses):
                    l1_status = "fail"
                elif all(s == "pass" for s in statuses):
                    l1_status = "pass"
                elif any(s == "pass" for s in statuses):
                    l1_status = "pass"
                else:
                    l1_status = statuses[0] or "skipped"
        elif sid in ("live_dashboard", "export_excel"):
            l1_status = "n/a"

        l2_status = "n/a"
        tools = surf.get("chat_tools") or []
        if tools:
            related_cases = []
            for t in tools:
                related_cases.extend(l2_by_tool.get(t) or [])
            if related_cases:
                if any(c.get("status") == "fail" for c in related_cases):
                    l2_status = "fail"
                elif all(c.get("status") == "pass" for c in related_cases):
                    l2_status = "pass"
                elif any(c.get("status") == "skipped" for c in related_cases):
                    l2_status = "skipped"
                else:
                    l2_status = related_cases[0].get("status") or "skipped"
            else:
                l2_status = "skipped"
        elif surf.get("note"):
            l2_status = "api_only"

        rows.append(
            {
                "id": sid,
                "name": surf["name"],
                "layer1": l1_status,
                "layer2": l2_status,
                "chat_tools": tools,
                "note": surf.get("note"),
            }
        )
    return rows

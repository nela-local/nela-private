from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

import yaml

from .bridge import E2EBridgeServer
from .config_loader import E2EConfig
from .paths import CASES_DIR


# Supports ASCII `-`, Unicode minus `\u2212`, `₹` / `Rs.` / `INR` prefixes, and
# both Indian (`1,95,99,64.44`) and Western (`1,959,964.44`) digit grouping.
AMOUNT_RE = re.compile(
    r"([-\u2212])?\s*(?:₹|INR|Rs\.?\s*)?\s*([-\u2212]?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?)",
    re.IGNORECASE,
)

XLSX_ERROR_BANNERS = (
    "server unreachable",
    "was unreachable",
    "data pending",
    "export is pending",
    "awaiting data",
    "could not be fetched",
    "data fetch failed",
    "export blocked",
    "awaiting a successful export",
)


def _parse_amounts(text: str) -> list[float]:
    out: list[float] = []
    for m in AMOUNT_RE.finditer(text or ""):
        lead_sign = m.group(1) or ""
        raw = (m.group(2) or "").replace(",", "").replace("\u2212", "-")
        if lead_sign in ("-", "\u2212") and not raw.startswith("-"):
            raw = "-" + raw
        try:
            out.append(float(raw))
        except ValueError:
            continue
    return out


def _amount_found(
    expected: float,
    haystack: list[float],
    tol: float,
    *,
    match_abs: bool = False,
) -> bool:
    if match_abs:
        target = abs(expected)
        # Allow minor lakh/crore rounding if large, else strict `tol`
        eff_tol = max(tol, target * 1e-6)
        return any(abs(abs(x) - target) <= eff_tol for x in haystack)
    return any(abs(x - expected) <= tol for x in haystack)


def inspect_xlsx_artifact(path: Path) -> dict[str, Any]:
    """
    Inspect a generated `.xlsx` on disk without requiring third-party packages
    (uses stdlib `zipfile` + OOXML `workbook.xml` / `sharedStrings.xml` / `sheet*.xml`).
    """
    info: dict[str, Any] = {
        "path": str(path),
        "kind": "xlsx",
        "exists": path.is_file(),
    }
    if not path.is_file():
        info["ok"] = False
        info["error"] = f"Workbook missing on disk: {path}"
        return info

    size = path.stat().st_size
    info["size_bytes"] = size
    if size <= 0:
        info["ok"] = False
        info["error"] = "Workbook file is 0 bytes"
        return info

    try:
        with zipfile.ZipFile(path, "r") as zf:
            names = set(zf.namelist())
            # 1) Read sharedStrings if present
            shared_strings: list[str] = []
            if "xl/sharedStrings.xml" in names:
                ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
                for si in ss_root.iter():
                    if si.tag.endswith("}t") or si.tag == "t":
                        if si.text:
                            shared_strings.append(si.text)

            # 2) Map sheet names -> worksheet xml paths
            sheet_entries: list[tuple[str, str]] = []
            if "xl/workbook.xml" in names:
                wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
                sheets_found: list[str] = []
                for el in wb_root.iter():
                    if el.tag.endswith("}sheet") or el.tag == "sheet":
                        s_name = el.attrib.get("name") or f"Sheet{len(sheets_found)+1}"
                        sheets_found.append(s_name)
                for idx, s_name in enumerate(sheets_found, start=1):
                    ws_path = f"xl/worksheets/sheet{idx}.xml"
                    if ws_path in names:
                        sheet_entries.append((s_name, ws_path))

            if not sheet_entries:
                for n in sorted(names):
                    if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"):
                        sheet_entries.append((Path(n).stem, n))

            sheet_row_counts: dict[str, int] = {}
            sheet_numeric_cells: dict[str, int] = {}
            inline_texts: list[str] = []
            for s_name, ws_path in sheet_entries:
                ws_root = ET.fromstring(zf.read(ws_path))
                rows = 0
                num_cells = 0
                for el in ws_root.iter():
                    tag = el.tag.split("}")[-1]
                    if tag == "row":
                        rows += 1
                    elif tag == "t" and el.text:
                        inline_texts.append(el.text)
                    elif tag == "c":
                        c_type = el.attrib.get("t", "")
                        for child in el:
                            ctag = child.tag.split("}")[-1]
                            if ctag == "v" and child.text:
                                val_txt = child.text.strip()
                                if c_type in ("str", "inlineStr", "e"):
                                    inline_texts.append(val_txt)
                                elif c_type != "s" and c_type != "b":
                                    try:
                                        float(val_txt)
                                        num_cells += 1
                                    except ValueError:
                                        inline_texts.append(val_txt)
                sheet_row_counts[s_name] = rows
                sheet_numeric_cells[s_name] = num_cells

            info["sheets"] = sheet_row_counts
            info["numeric_cells_by_sheet"] = sheet_numeric_cells
            meta_tabs = {"summary", "legend", "status", "notes", "readme", "legend & notes"}
            data_rows = [
                cnt
                for s_name, cnt in sheet_row_counts.items()
                if s_name.strip().lower() not in meta_tabs
            ]
            data_num_cells = sum(
                cnt
                for s_name, cnt in sheet_numeric_cells.items()
                if s_name.strip().lower() not in meta_tabs
            )
            max_data_rows = max(data_rows) if data_rows else max(sheet_row_counts.values(), default=0)
            info["max_data_rows"] = max_data_rows
            info["data_numeric_cells"] = data_num_cells

            combined_text = " ".join(shared_strings + inline_texts).lower()
            for banner in XLSX_ERROR_BANNERS:
                if banner in combined_text:
                    info["ok"] = False
                    info["error"] = f"Workbook contains fallback error banner: {banner!r}"
                    return info

            if max_data_rows <= 1 or data_num_cells <= 0:
                info["ok"] = False
                info["error"] = (
                    f"Workbook has insufficient Tally data (max_data_rows={max_data_rows}, "
                    f"data_numeric_cells={data_num_cells}, sheets={sheet_row_counts})"
                )
                return info

            info["ok"] = True
            return info
    except Exception as e:
        info["ok"] = False
        info["error"] = f"Invalid .xlsx archive: {e}"
        return info


def inspect_html_artifact(path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {
        "path": str(path),
        "kind": "html",
        "exists": path.is_file(),
    }
    if not path.is_file():
        info["ok"] = False
        info["error"] = f"HTML artifact missing on disk: {path}"
        return info

    size = path.stat().st_size
    info["size_bytes"] = size
    if size < 1024:
        info["ok"] = False
        info["error"] = f"HTML artifact too small ({size} bytes < 1024 bytes)"
        return info

    text = path.read_text(encoding="utf-8", errors="replace")
    lower = text.lower()
    has_structure = "<html" in lower or "<!doctype html" in lower
    has_tally_marker = "tally" in lower and ("<script" in lower or "dashboard" in lower)
    if not (has_structure and has_tally_marker):
        info["ok"] = False
        info["error"] = "HTML artifact missing expected live Tally dashboard structure"
        return info

    info["ok"] = True
    return info


def inspect_artifacts_on_disk(
    artifacts: list[dict[str, Any]],
    expected_kind: str | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    checks: list[dict[str, Any]] = []
    errors: list[str] = []

    if not artifacts:
        errors.append("No artifacts returned by chat turn")
        return checks, errors

    matched_kind = False
    for art in artifacts:
        raw_path = str(art.get("path") or "").strip()
        kind = str(art.get("kind") or "").strip().lower()
        if not raw_path:
            errors.append("Artifact entry missing file path")
            continue
        p = Path(raw_path)
        ext = p.suffix.lower().lstrip(".")
        eff_kind = kind or ext

        if expected_kind and eff_kind == expected_kind.lower():
            matched_kind = True
        elif expected_kind and ext == expected_kind.lower():
            matched_kind = True

        if ext in ("xlsx", "xlsm") or eff_kind == "xlsx":
            res = inspect_xlsx_artifact(p)
        elif ext in ("html", "htm") or eff_kind == "html":
            res = inspect_html_artifact(p)
        else:
            exists = p.is_file()
            size = p.stat().st_size if exists else 0
            res = {
                "path": str(p),
                "kind": eff_kind,
                "exists": exists,
                "size_bytes": size,
                "ok": exists and size > 0,
                "error": None if (exists and size > 0) else f"Empty or missing artifact: {p}",
            }
        checks.append(res)
        if not res.get("ok"):
            errors.append(str(res.get("error") or f"Artifact check failed for {p}"))

    if expected_kind and not matched_kind:
        errors.append(
            f"Expected artifact of kind {expected_kind!r}, got {[a.get('kind') or Path(str(a.get('path',''))).suffix for a in artifacts]}"
        )

    return checks, errors


def load_questions(path: Path | None = None) -> list[dict[str, Any]]:
    p = path or (CASES_DIR / "questions.yaml")
    data = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    return list(data.get("cases") or [])


def run_layer2(
    cfg: E2EConfig,
    bridge: E2EBridgeServer,
    out_dir: Path,
    *,
    ground_truth: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Drive NL questions through the desktop E2E bridge (real chat + tools).
    Asserts:
      1. Every expected tool was called AND had at least one `ok !== false` outcome.
      2. Optional non-empty row count on expected data tools.
      3. Live Tally ground-truth numeric & text fidelity.
      4. On-disk `.xlsx` / `.html` artifact integrity (non-empty data rows, no fallback error sheets).
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    cases = load_questions()
    gt = ground_truth or {}
    results: list[dict[str, Any]] = []

    # Ensure Cloud routing + Tally connected + trusted before questions
    try:
        bridge.call("ensure_cloud", timeout=30)
        bridge.call(
            "connect_tally",
            {
                "host": cfg.host,
                "port": cfg.port,
                "company": cfg.company,
            },
            timeout=60,
        )
        bridge.call("grant_trust", timeout=15)
    except Exception as e:
        return {
            "ok": False,
            "error": f"Layer2 setup failed: {e}",
            "cases": [],
        }

    for case in cases:
        case_id = case.get("id") or case.get("name") or "unnamed"
        question = case.get("question") or ""
        expect_tools = list(case.get("expect_tools") or [])
        expect_amounts_keys = list(case.get("expect_amounts_from_gt") or [])
        expect_text_keys = list(case.get("expect_text_from_gt") or [])
        expect_nonempty_rows = bool(case.get("expect_nonempty_rows"))
        expect_artifact = bool(case.get("expect_artifact"))
        expect_artifact_kind = case.get("expect_artifact_kind")
        api_only = bool(case.get("api_only"))
        case_out: dict[str, Any] = {
            "id": case_id,
            "question": question,
            "expect_tools": expect_tools,
            "api_only": api_only,
        }

        if api_only:
            case_out["status"] = "skipped"
            case_out["note"] = "API-only surface; covered in Layer 1"
            results.append(case_out)
            continue

        try:
            bridge.call("reset_tool_log", timeout=15)
            chat = bridge.call(
                "send_chat",
                {"text": question},
                timeout=cfg.layer2_chat_timeout_sec,
            )
            tools = list(chat.get("tools") or [])
            tool_events = list(chat.get("tool_events") or [])
            answer = str(chat.get("answer") or "")
            artifacts = list(chat.get("artifacts") or [])
            case_out["tools"] = tools
            case_out["tool_events"] = [
                {
                    "name": e.get("name"),
                    "ok": e.get("ok", True),
                    "rowCount": e.get("rowCount"),
                    "artifactPath": e.get("artifactPath"),
                    "error": e.get("error"),
                }
                for e in tool_events
                if isinstance(e, dict)
            ]
            case_out["answer_excerpt"] = answer[:1200]
            case_out["artifacts"] = artifacts

            missing_tools = [t for t in expect_tools if t not in tools]
            case_out["missing_tools"] = missing_tools

            # Require at least one `ok !== False` execution for every expected tool.
            failed_tools: list[dict[str, Any]] = []
            empty_row_tools: list[str] = []
            for expected_tool in expect_tools:
                matching = [
                    e
                    for e in tool_events
                    if isinstance(e, dict) and e.get("name") == expected_tool
                ]
                if matching and not any(e.get("ok", True) is not False for e in matching):
                    last_err = next(
                        (e.get("error") for e in reversed(matching) if e.get("error")),
                        "tool returned ok=false",
                    )
                    failed_tools.append({"tool": expected_tool, "error": last_err})
                elif expect_nonempty_rows and matching:
                    has_rows = any(
                        isinstance(e.get("rowCount"), int) and e["rowCount"] > 0
                        for e in matching
                        if e.get("ok", True) is not False
                    )
                    if not has_rows:
                        empty_row_tools.append(expected_tool)

            case_out["failed_tools"] = failed_tools
            case_out["empty_row_tools"] = empty_row_tools

            # Text assertions from live GT (e.g. connected company name)
            missing_text: list[str] = []
            for key in expect_text_keys:
                expected_str = str(gt.get(key) or "").strip()
                if expected_str and expected_str.lower() not in answer.lower():
                    missing_text.append(expected_str)
            case_out["missing_text"] = missing_text

            # Numeric assertions against live Tally GT
            amounts_in_answer = _parse_amounts(answer)
            for tr in chat.get("tool_results") or []:
                if isinstance(tr, dict):
                    amounts_in_answer.extend(_parse_amounts(json.dumps(tr)))
                else:
                    amounts_in_answer.extend(_parse_amounts(str(tr)))

            missing_amounts: list[float] = []
            for key in expect_amounts_keys:
                val = gt.get(key)
                is_abs_key = key.endswith("_abs")
                if isinstance(val, (int, float)):
                    if not _amount_found(
                        float(val),
                        amounts_in_answer,
                        cfg.amount_tolerance,
                        match_abs=is_abs_key,
                    ):
                        missing_amounts.append(float(val))
                elif isinstance(val, list):
                    for item in val:
                        if isinstance(item, (int, float)):
                            if not _amount_found(
                                float(item),
                                amounts_in_answer,
                                cfg.amount_tolerance,
                                match_abs=is_abs_key,
                            ):
                                missing_amounts.append(float(item))
                        elif isinstance(item, dict) and "amount" in item:
                            amt = float(item["amount"])
                            if not _amount_found(
                                amt,
                                amounts_in_answer,
                                cfg.amount_tolerance,
                                match_abs=is_abs_key,
                            ):
                                missing_amounts.append(amt)
            case_out["missing_amounts"] = missing_amounts

            artifact_checks: list[dict[str, Any]] = []
            artifact_errors: list[str] = []
            if expect_artifact:
                artifact_checks, artifact_errors = inspect_artifacts_on_disk(
                    artifacts,
                    expected_kind=str(expect_artifact_kind) if expect_artifact_kind else None,
                )
            case_out["artifact_checks"] = artifact_checks
            case_out["artifact_errors"] = artifact_errors
            case_out["artifact_missing"] = bool(expect_artifact and (not artifacts or artifact_errors))

            ok = (
                not missing_tools
                and not failed_tools
                and not empty_row_tools
                and not missing_text
                and not missing_amounts
                and not case_out["artifact_missing"]
            )
            case_out["status"] = "pass" if ok else "fail"
            if not ok:
                hints = []
                if missing_tools:
                    hints.append(
                        "Check cloudNativeToolLoop.ts / cloudTools.ts tool routing; "
                        "model did not invoke expected tally_* tools."
                    )
                if failed_tools:
                    hints.append(
                        f"Expected tool(s) returned ok=false: {failed_tools}. "
                        "Check connectors/tally/http.rs and tallyTools.ts."
                    )
                if empty_row_tools:
                    hints.append(
                        f"Tool(s) returned 0 rows unexpectedly: {empty_row_tools}."
                    )
                if missing_text:
                    hints.append(f"Expected ground-truth text missing from answer: {missing_text}.")
                if missing_amounts:
                    hints.append(
                        "Numeric mismatch vs live Tally GT — check parse.rs / tool result "
                        "serialization or answer grounding."
                    )
                if case_out["artifact_missing"]:
                    hints.append(
                        f"Artifact validation failed ({artifact_errors or 'missing'}) — "
                        "check tally_live_dashboard / tally_export_excel."
                    )
                case_out["suggested_fixes"] = hints
        except Exception as e:
            case_out["status"] = "fail"
            case_out["error"] = str(e)
            case_out["suggested_fixes"] = [
                "Bridge/chat path failed — ensure NELA_E2E=1, Cloud signed in, "
                "and window.__NELA_E2E__ registered (src/app/e2e/nelaE2eBridge.ts)."
            ]

        results.append(case_out)
        (out_dir / f"{case_id}.json").write_text(
            json.dumps(case_out, indent=2), encoding="utf-8"
        )

    failed = sum(1 for c in results if c.get("status") == "fail")
    passed = sum(1 for c in results if c.get("status") == "pass")
    skipped = sum(1 for c in results if c.get("status") == "skipped")
    summary = {
        "ok": failed == 0,
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "cases": results,
    }
    (out_dir / "layer2_results.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return summary

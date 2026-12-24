from __future__ import annotations

import json
import re
import time
from pathlib import Path

from .http_client import post_xml
from .safety import ensure_localhost, ensure_seed_company
from .xml_util import extract_lineerror, response_status_ok


def _parse_import_result(body: str) -> dict:
    def num(tag: str) -> int:
        m = re.search(rf"<{tag}>(\d+)</{tag}>", body, re.I)
        return int(m.group(1)) if m else 0

    return {
        "created": num("CREATED"),
        "altered": num("ALTERED"),
        "exceptions": num("EXCEPTIONS"),
        "errors": num("ERRORS"),
        "ignored": num("IGNORED"),
        "lineerror": extract_lineerror(body),
        "status_ok": response_status_ok(body),
    }


def push_dir(
    out_dir: Path,
    host: str,
    port: int,
    company: str,
    dry_run: bool = False,
    stop_on_error: bool = False,
    sleep_s: float = 0.05,
) -> dict:
    ensure_localhost(host)
    company = ensure_seed_company(company)
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("company") and manifest["company"] != company:
        raise ValueError(
            f"manifest company {manifest['company']!r} != CLI company {company!r}"
        )

    results = []
    totals = {"created": 0, "altered": 0, "exceptions": 0, "errors": 0}
    for fname in manifest["files"]:
        path = out_dir / fname
        xml = path.read_text(encoding="utf-8")
        if dry_run:
            results.append({"file": fname, "ok": True, "dry_run": True})
            continue
        try:
            body = post_xml(host, port, xml, timeout=180.0)
            parsed = _parse_import_result(body)
            for k in ("created", "altered", "exceptions", "errors"):
                totals[k] += parsed[k]
            # Masters often STATUS=1 with CREATED>0; vouchers may STATUS=1 with EXCEPTIONS.
            is_master = any(x in fname for x in ("masters", "groups", "ledgers"))
            ok = parsed["status_ok"] and parsed["errors"] == 0 and (
                parsed["created"] > 0 or parsed["altered"] > 0 or is_master
            )
            results.append(
                {
                    "file": fname,
                    "ok": ok,
                    **parsed,
                    "response_preview": body[:180].replace("\n", " "),
                }
            )
            if not ok and stop_on_error:
                break
            time.sleep(sleep_s)
        except Exception as e:  # noqa: BLE001
            results.append({"file": fname, "ok": False, "error": str(e)})
            if stop_on_error:
                break

    ok = bool(results) and all(r.get("ok") for r in results)
    return {
        "ok": ok,
        "company": company,
        "host": host,
        "port": port,
        "totals": totals,
        "results": results,
    }

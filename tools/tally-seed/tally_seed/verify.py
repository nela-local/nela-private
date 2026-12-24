from __future__ import annotations

import json
import re
from pathlib import Path


def _sum_amounts_in_voucher_block(block: str) -> float:
    total = 0.0
    for m in re.finditer(r"<AMOUNT>\s*([+-]?\d+(?:\.\d+)?)\s*</AMOUNT>", block, re.I):
        total += float(m.group(1))
    return total


def verify_out_dir(out_dir: Path) -> dict:
    manifest_path = out_dir / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"No manifest.json in {out_dir}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    errors: list[str] = []
    warnings: list[str] = []

    for fname in manifest.get("files", []):
        path = out_dir / fname
        if not path.exists():
            errors.append(f"missing file {fname}")
            continue
        text = path.read_text(encoding="utf-8")
        if "Import" not in text and "IMPORT" not in text:
            errors.append(f"{fname}: expected Import envelope")
        if "<STATUS>0</STATUS>" in text.upper():
            warnings.append(f"{fname}: contains STATUS 0 (unexpected in generated files)")

        if "Vouchers" in text or "02_vouchers" in fname:
            # Split by VOUCHER open tags
            parts = re.split(r"(?=<VOUCHER\b)", text, flags=re.I)
            for part in parts:
                if not re.search(r"<VOUCHER\b", part, re.I):
                    continue
                # Only sum ALLLEDGERENTRIES amounts
                legs = re.findall(
                    r"<ALLLEDGERENTRIES\.LIST>.*?</ALLLEDGERENTRIES\.LIST>",
                    part,
                    flags=re.I | re.S,
                )
                if not legs:
                    errors.append(f"{fname}: voucher without ALLLEDGERENTRIES.LIST")
                    continue
                total = 0.0
                for leg in legs:
                    m = re.search(r"<AMOUNT>\s*([+-]?\d+(?:\.\d+)?)\s*</AMOUNT>", leg, re.I)
                    if not m:
                        errors.append(f"{fname}: leg missing AMOUNT")
                        continue
                    total += float(m.group(1))
                if abs(total) > 0.05:
                    vno = re.search(r"<VOUCHERNUMBER>(.*?)</VOUCHERNUMBER>", part, re.I | re.S)
                    label = vno.group(1).strip() if vno else "unknown"
                    errors.append(f"{fname}: unbalanced voucher {label} sum={total:.4f}")

        if "All Masters" in text or "01_masters" in fname:
            if "<LEDGER" not in text.upper() and "<GROUP" not in text.upper():
                errors.append(f"{fname}: masters file has no GROUP/LEDGER")

    ok = not errors
    return {
        "ok": ok,
        "errors": errors,
        "warnings": warnings,
        "files": len(manifest.get("files", [])),
        "stats": manifest.get("stats"),
    }

from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config_loader import E2EConfig
from .gaps import coverage_rows, load_ecosystem_gaps


def _git_sha(cwd: Path) -> str:
    try:
        return (
            subprocess.check_output(
                ["git", "rev-parse", "--short", "HEAD"],
                cwd=str(cwd),
                text=True,
            ).strip()
        )
    except Exception:
        return "unknown"


def build_report(
    cfg: E2EConfig,
    run_dir: Path,
    *,
    setup: dict[str, Any],
    layer1: dict[str, Any] | None,
    layer2: dict[str, Any] | None,
    duration_sec: float,
) -> dict[str, Any]:
    gaps = load_ecosystem_gaps(cfg)
    coverage = coverage_rows(layer1, layer2)

    suggested: list[str] = []
    for c in (layer1 or {}).get("cases") or []:
        if c.get("status") == "fail":
            surf = c.get("surface") or c.get("id")
            suggested.append(
                f"Layer1 `{surf}` failed: {c.get('error') or c.get('diff') or 'see case dump'}. "
                f"Likely files: connectors/tally/{{xml,parse,mod}}.rs"
            )
    for c in (layer2 or {}).get("cases") or []:
        if c.get("status") == "fail":
            for h in c.get("suggested_fixes") or [c.get("error") or "see case dump"]:
                suggested.append(f"Layer2 `{c.get('id')}`: {h}")

    report = {
        "title": "NELA × Tally Hybrid E2E Report",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "git_sha": _git_sha(cfg.nela_cwd),
        "company": cfg.company,
        "host": cfg.host,
        "port": cfg.port,
        "scenario": cfg.scenario,
        "scale": cfg.scale,
        "duration_sec": round(duration_sec, 2),
        "setup": setup,
        "coverage": coverage,
        "layer1": layer1,
        "layer2": layer2,
        "gaps": gaps,
        "suggested_fixes_for_coding_agent": suggested,
        "ok": bool((layer1 or {}).get("ok", True))
        and bool((layer2 or {}).get("ok", True))
        and bool(setup.get("ok", True)),
    }

    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "report.json").write_text(
        json.dumps(report, indent=2), encoding="utf-8"
    )
    (run_dir / "report.md").write_text(render_markdown(report), encoding="utf-8")
    return report


def render_markdown(report: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append(f"# {report['title']}")
    lines.append("")
    lines.append(
        f"**Verdict:** `{'PASS' if report.get('ok') else 'FAIL'}` · "
        f"git `{report.get('git_sha')}` · "
        f"{report.get('duration_sec')}s · "
        f"{report.get('company')} @ {report.get('host')}:{report.get('port')}"
    )
    lines.append("")
    lines.append("## Run metadata")
    lines.append("")
    lines.append(f"- Generated: `{report.get('generated_at')}`")
    lines.append(f"- Scenario / scale: `{report.get('scenario')}` / `{report.get('scale')}`")
    lines.append("")
    lines.append("## Setup checklist")
    lines.append("")
    setup = report.get("setup") or {}
    for k, v in setup.items():
        if k == "ok":
            continue
        lines.append(f"- **{k}:** `{v}`")
    lines.append("")
    lines.append("## Coverage (implemented Export surface)")
    lines.append("")
    lines.append("| Surface | Layer 1 | Layer 2 | Chat tools | Notes |")
    lines.append("|---------|---------|---------|------------|-------|")
    for row in report.get("coverage") or []:
        tools = ", ".join(row.get("chat_tools") or []) or "—"
        note = row.get("note") or ""
        lines.append(
            f"| {row.get('name')} | `{row.get('layer1')}` | `{row.get('layer2')}` | "
            f"{tools} | {note} |"
        )
    lines.append("")

    lines.append("## Layer 1 — Connector goldens")
    lines.append("")
    l1 = report.get("layer1") or {}
    lines.append(
        f"Passed {l1.get('passed', 0)} · Failed {l1.get('failed', 0)} · "
        f"Skipped {l1.get('skipped', 0)}"
    )
    lines.append("")
    for c in l1.get("cases") or []:
        status = c.get("status")
        lines.append(
            f"- `{c.get('surface') or c.get('id')}` — **{status}**"
            + (f": {c.get('error')}" if c.get("error") else "")
        )
        if c.get("diff"):
            lines.append(f"  - diff: `{c.get('diff')}`")
    lines.append("")

    lines.append("## Layer 2 — NL chat suite")
    lines.append("")
    l2 = report.get("layer2") or {}
    if l2.get("error"):
        lines.append(f"**Setup error:** {l2['error']}")
        lines.append("")
    lines.append(
        f"Passed {l2.get('passed', 0)} · Failed {l2.get('failed', 0)} · "
        f"Skipped {l2.get('skipped', 0)}"
    )
    lines.append("")
    for c in l2.get("cases") or []:
        lines.append(f"### `{c.get('id')}` — **{c.get('status')}**")
        if c.get("question"):
            lines.append(f"- Question: {c['question']}")
        if c.get("tools") is not None:
            lines.append(f"- Tools used: `{c.get('tools')}`")
        if c.get("missing_tools"):
            lines.append(f"- Missing tools: `{c.get('missing_tools')}`")
        if c.get("failed_tools"):
            lines.append(f"- Failed tools (`ok=false`): `{c.get('failed_tools')}`")
        if c.get("empty_row_tools"):
            lines.append(f"- Empty-row tools: `{c.get('empty_row_tools')}`")
        if c.get("missing_text"):
            lines.append(f"- Missing ground-truth text: `{c.get('missing_text')}`")
        if c.get("missing_amounts"):
            lines.append(f"- Missing amounts: `{c.get('missing_amounts')}`")
        if c.get("artifact_errors"):
            lines.append(f"- Artifact validation errors: `{c.get('artifact_errors')}`")
        if c.get("answer_excerpt"):
            excerpt = str(c["answer_excerpt"]).replace("\n", " ")[:400]
            lines.append(f"- Answer excerpt: {excerpt}")
        if c.get("error"):
            lines.append(f"- Error: {c['error']}")
        lines.append("")

    lines.append("## Gap inventory (out of product scope)")
    lines.append("")
    lines.append("These are **not** failing tests — reported for roadmap/coding agents.")
    lines.append("")
    for g in report.get("gaps") or []:
        lines.append(
            f"- `{g.get('id')}` — {g.get('name')} "
            f"(`{g.get('nela_status')}`, source={g.get('source')})"
        )
    lines.append("")

    lines.append("## Suggested fixes for coding agent")
    lines.append("")
    fixes = report.get("suggested_fixes_for_coding_agent") or []
    if not fixes:
        lines.append("- None — suite passed.")
    else:
        for f in fixes:
            lines.append(f"- {f}")
    lines.append("")
    return "\n".join(lines)

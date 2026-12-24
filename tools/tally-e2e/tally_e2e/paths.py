from __future__ import annotations

from pathlib import Path


PACKAGE_DIR = Path(__file__).resolve().parent
TOOL_ROOT = PACKAGE_DIR.parent
NELA_ROOT = TOOL_ROOT.parent
DEFAULT_CONFIG = PACKAGE_DIR / "config.yaml"
CASES_DIR = TOOL_ROOT / "cases"
REPORTS_DIR = TOOL_ROOT / "reports"


def expand(path: str | Path, base: Path | None = None) -> Path:
    p = Path(str(path)).expanduser()
    if not p.is_absolute():
        p = (base or TOOL_ROOT).joinpath(p).resolve()
    return p

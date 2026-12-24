from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .paths import DEFAULT_CONFIG, TOOL_ROOT, expand


@dataclass
class E2EConfig:
    host: str = "127.0.0.1"
    port: int = 9000
    company: str = "NELA Seed Co"
    scenario: str = "msme-trading-gst"
    scale: str = "small"
    seed: int = 42
    wine_prefix: Path = field(default_factory=lambda: Path("~/.wine").expanduser())
    tally_exe: Path = field(
        default_factory=lambda: Path(
            "~/.wine/drive_c/Program Files/TallyPrimeEditLog/tally.exe"
        ).expanduser()
    )
    nela_cwd: Path = field(default_factory=Path)
    tally_seed_cwd: Path = field(default_factory=Path)
    e2e_bridge_host: str = "127.0.0.1"
    e2e_bridge_port: int = 17321
    vite_url: str = "http://127.0.0.1:5173"
    tally_ready_timeout_sec: int = 120
    nela_ready_timeout_sec: int = 300
    layer2_chat_timeout_sec: int = 180
    amount_tolerance: float = 0.01
    api_ecosystem_catalog: Path = field(default_factory=Path)
    gap_map: Path = field(default_factory=Path)
    raw: dict[str, Any] = field(default_factory=dict)


def load_config(path: Path | None = None) -> E2EConfig:
    cfg_path = path or DEFAULT_CONFIG
    data: dict[str, Any] = {}
    if cfg_path.is_file():
        data = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}

    # Resolve relative paths against tools/tally-e2e (not the package subfolder).
    base = TOOL_ROOT
    return E2EConfig(
        host=str(data.get("host", "127.0.0.1")),
        port=int(data.get("port", 9000)),
        company=str(data.get("company", "NELA Seed Co")),
        scenario=str(data.get("scenario", "msme-trading-gst")),
        scale=str(data.get("scale", "small")),
        seed=int(data.get("seed", 42)),
        wine_prefix=expand(data.get("wine_prefix", "~/.wine"), base),
        tally_exe=expand(
            data.get(
                "tally_exe",
                "~/.wine/drive_c/Program Files/TallyPrimeEditLog/tally.exe",
            ),
            base,
        ),
        nela_cwd=expand(data.get("nela_cwd", "../../genhat-desktop"), base),
        tally_seed_cwd=expand(data.get("tally_seed_cwd", "../tally-seed"), base),
        e2e_bridge_host=str(data.get("e2e_bridge_host", "127.0.0.1")),
        e2e_bridge_port=int(data.get("e2e_bridge_port", 17321)),
        vite_url=str(data.get("vite_url", "http://127.0.0.1:5173")),
        tally_ready_timeout_sec=int(data.get("tally_ready_timeout_sec", 120)),
        nela_ready_timeout_sec=int(data.get("nela_ready_timeout_sec", 300)),
        layer2_chat_timeout_sec=int(data.get("layer2_chat_timeout_sec", 180)),
        amount_tolerance=float(data.get("amount_tolerance", 0.01)),
        api_ecosystem_catalog=expand(
            data.get(
                "api_ecosystem_catalog",
                "../../.cursor/skills/tally-xml-api/catalog/api-ecosystem.json",
            ),
            base,
        ),
        gap_map=expand(
            data.get(
                "gap_map",
                "../../.cursor/skills/tally-xml-api/reference/nela-gap-map.md",
            ),
            base,
        ),
        raw=data,
    )

"""Render a compiler PPTX to slide PNGs. HTML previews are not accepted as a substitute."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


class RendererMissing(RuntimeError):
    """LibreOffice or pdftoppm is not installed. This is infrastructure, not a bad candidate."""


def render_pptx(pptx_path: str | Path, output_dir: str | Path, dpi: int = 120) -> list[Path]:
    pptx = Path(pptx_path)
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    if not pptx.is_file() or pptx.stat().st_size < 64:
        raise FileNotFoundError(f"PPTX is missing or empty: {pptx}")
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    pdftoppm = shutil.which("pdftoppm")
    if not soffice or not pdftoppm:
        raise RendererMissing("PPTX rendering needs LibreOffice (soffice) and poppler (pdftoppm).")
    pdf = out / "deck.pdf"
    completed = subprocess.run(
        [soffice, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", str(out), str(pptx)],
        capture_output=True,
        text=True,
        check=False,
        timeout=180,
    )
    produced = out / f"{pptx.stem}.pdf"
    if completed.returncode != 0 or not produced.is_file():
        raise RuntimeError(f"LibreOffice did not render {pptx.name}: {completed.stderr[-500:]}")
    if produced != pdf:
        produced.replace(pdf)
    prefix = out / "slide"
    raster = subprocess.run(
        [pdftoppm, "-png", "-r", str(dpi), str(pdf), str(prefix)],
        capture_output=True,
        text=True,
        check=False,
        timeout=180,
    )
    images = sorted(out.glob("slide-*.png")) + sorted(out.glob("slide*.png"))
    images = [path for path in images if path.suffix == ".png"]
    # pdftoppm names are slide-1.png. De-duplicate if both globs match.
    unique = list(dict.fromkeys(images))
    if raster.returncode != 0 or not unique:
        raise RuntimeError(f"pdftoppm produced no slides: {raster.stderr[-500:]}")
    return unique

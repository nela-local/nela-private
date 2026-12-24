from __future__ import annotations

import os
import signal
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO

from .config_loader import E2EConfig
from .tally_http import tally_http_ready


@dataclass
class ManagedProcess:
    name: str
    proc: subprocess.Popen[str] | None = None
    log_path: Path | None = None
    _log_fh: IO[str] | None = field(default=None, repr=False)

    def stop(self, grace_sec: float = 5.0) -> None:
        if not self.proc or self.proc.poll() is not None:
            self._close_log()
            return
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                self.proc.terminate()
            except Exception:
                pass
        deadline = time.time() + grace_sec
        while time.time() < deadline:
            if self.proc.poll() is not None:
                break
            time.sleep(0.2)
        if self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                try:
                    self.proc.kill()
                except Exception:
                    pass
        self._close_log()

    def _close_log(self) -> None:
        if self._log_fh:
            try:
                self._log_fh.close()
            except Exception:
                pass
            self._log_fh = None


def _popen(
    name: str,
    cmd: list[str],
    *,
    cwd: Path | None,
    env: dict[str, str],
    log_path: Path,
) -> ManagedProcess:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    fh = log_path.open("w", encoding="utf-8")
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd) if cwd else None,
        env=env,
        stdout=fh,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    return ManagedProcess(name=name, proc=proc, log_path=log_path, _log_fh=fh)


def start_tally(cfg: E2EConfig, log_dir: Path) -> ManagedProcess | None:
    """Launch TallyPrime via Wine if HTTP is not already up."""
    if tally_http_ready(cfg.host, cfg.port):
        return None
    if not cfg.tally_exe.is_file():
        raise FileNotFoundError(
            f"Tally executable not found at {cfg.tally_exe}. "
            "Install TallyPrime Edit Log under Wine or update config.yaml."
        )
    env = os.environ.copy()
    env["WINEPREFIX"] = str(cfg.wine_prefix)
    # Non-interactive best effort; user may still need company open + HTTP on.
    cmd = ["wine", str(cfg.tally_exe)]
    return _popen(
        "tally",
        cmd,
        cwd=cfg.tally_exe.parent,
        env=env,
        log_path=log_dir / "tally.log",
    )


def wait_tally_ready(cfg: E2EConfig) -> None:
    deadline = time.time() + cfg.tally_ready_timeout_sec
    while time.time() < deadline:
        if tally_http_ready(cfg.host, cfg.port):
            return
        time.sleep(1.5)
    raise TimeoutError(
        f"Tally HTTP not ready at {cfg.host}:{cfg.port} within "
        f"{cfg.tally_ready_timeout_sec}s. Enable HTTP Server (F1 → Connectivity) "
        f"and open company {cfg.company!r}."
    )


def start_nela(cfg: E2EConfig, log_dir: Path) -> ManagedProcess:
    env = os.environ.copy()
    env["NELA_E2E"] = "1"
    env["VITE_NELA_E2E"] = "1"
    env["NELA_SKIP_AUTO_INDEX"] = "1"
    env["NELA_E2E_FORCE_CLOUD"] = "1"
    env["VITE_NELA_E2E_FORCE_CLOUD"] = "1"
    env["NELA_E2E_BRIDGE_URL"] = (
        f"ws://{cfg.e2e_bridge_host}:{cfg.e2e_bridge_port}"
    )
    env["VITE_NELA_E2E_BRIDGE_URL"] = env["NELA_E2E_BRIDGE_URL"]
    # Soften Tauri/Vite startup noise in logs
    env.setdefault("RUST_LOG", "info")
    return _popen(
        "nela",
        ["npm", "run", "tauri:dev"],
        cwd=cfg.nela_cwd,
        env=env,
        log_path=log_dir / "nela.log",
    )


def wait_vite_ready(cfg: E2EConfig) -> None:
    import urllib.request

    urls = [cfg.vite_url]
    if "127.0.0.1" in cfg.vite_url:
        urls.append(cfg.vite_url.replace("127.0.0.1", "localhost"))
    deadline = time.time() + cfg.nela_ready_timeout_sec
    last_err = ""
    while time.time() < deadline:
        for url in urls:
            try:
                with urllib.request.urlopen(url, timeout=3) as resp:
                    if 200 <= resp.status < 500:
                        return
            except Exception as e:
                last_err = str(e)
        time.sleep(2)
    raise TimeoutError(
        f"NELA Vite not ready at {cfg.vite_url} within "
        f"{cfg.nela_ready_timeout_sec}s ({last_err})"
    )


def run_seed(
    cfg: E2EConfig,
    out_dir: Path,
    *,
    skip_push: bool = False,
) -> dict:
    """Generate/verify (and optionally push) seed data via tally-seed CLI."""
    import json
    import sys

    seed_root = cfg.tally_seed_cwd
    py = sys.executable
    env = os.environ.copy()
    # Ensure tally_seed package resolves
    env["PYTHONPATH"] = str(seed_root) + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
    )

    def run(argv: list[str]) -> dict:
        proc = subprocess.run(
            [py, "-m", "tally_seed", *argv],
            cwd=str(seed_root),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        payload: dict = {
            "argv": argv,
            "returncode": proc.returncode,
            "stdout": proc.stdout[-4000:],
            "stderr": proc.stderr[-2000:],
        }
        try:
            # Last JSON object in stdout
            text = proc.stdout.strip()
            if text:
                # find last '{'
                idx = text.rfind("{")
                if idx >= 0:
                    payload["json"] = json.loads(text[idx:])
        except Exception:
            pass
        if proc.returncode != 0:
            raise RuntimeError(
                f"tally_seed {' '.join(argv)} failed ({proc.returncode}): "
                f"{proc.stderr or proc.stdout}"
            )
        return payload

    out_dir.mkdir(parents=True, exist_ok=True)
    results: dict = {"out_dir": str(out_dir)}
    results["generate"] = run(
        [
            "generate",
            "--scenario",
            cfg.scenario,
            "--scale",
            cfg.scale,
            "--seed",
            str(cfg.seed),
            "--out",
            str(out_dir),
        ]
    )
    results["verify"] = run(["verify", "--dir", str(out_dir)])
    if not skip_push:
        results["push"] = run(
            [
                "push",
                "--host",
                cfg.host,
                "--port",
                str(cfg.port),
                "--company",
                cfg.company,
                "--dir",
                str(out_dir),
            ]
        )
    else:
        results["push"] = {"skipped": True}
    return results

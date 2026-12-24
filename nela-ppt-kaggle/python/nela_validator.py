"""Persistent JSONL bridge to the NELA presentation compiler validator."""

from __future__ import annotations

import json
import os
import queue
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


class InfrastructureError(RuntimeError):
    """The validator process failed. This is not a candidate JSON error."""


@dataclass
class ValidationResult:
    json_parse_valid: bool = False
    schema_valid: bool = False
    semantic_valid: bool = False
    complete: bool = False
    renderer_compatible: bool = False
    diagnostics: list[dict[str, Any]] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[dict[str, Any]] = field(default_factory=list)
    validation_time_ms: float = 0.0
    infrastructure_error: dict[str, Any] | None = None
    kind: str = "unknown"
    slide_count: int | None = None
    request_id: str | None = None

    @property
    def valid(self) -> bool:
        return bool(self.renderer_compatible) and self.infrastructure_error is None


class NelaPresentationValidator:
    def __init__(
        self,
        compiler_path: str,
        strict: bool = True,
        timeout_seconds: float = 10,
        node_bin: str = "node",
        env: dict[str, str] | None = None,
    ):
        if not strict:
            raise ValueError("GRPO validation only supports strict mode")
        self.compiler_path = Path(compiler_path)
        self.timeout_seconds = timeout_seconds
        self.node_bin = node_bin
        self.env = env or {}
        self._process: subprocess.Popen[str] | None = None
        self._responses: queue.Queue[dict[str, Any]] = queue.Queue()
        self._reader: threading.Thread | None = None
        self._stderr: list[str] = []

    def __enter__(self) -> "NelaPresentationValidator":
        self._ensure()
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        process = self._process
        self._process = None
        if process and process.poll() is None:
            if process.stdin:
                process.stdin.close()
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
            for pipe in (process.stdout, process.stderr):
                if pipe:
                    pipe.close()

    def validate(
        self,
        generated_text: str,
        expected_slide_count: int | None = None,
        expected_schema_version: str = "1.0.0",
        kind: str = "auto",
        required_content_ids: list[str] | None = None,
        required_numbers: list[str] | None = None,
        asset_root: str | None = None,
    ) -> ValidationResult:
        results = self.validate_batch(
            [generated_text],
            expected_slide_count=expected_slide_count,
            expected_schema_version=expected_schema_version,
            kind=kind,
            required_content_ids=required_content_ids,
            required_numbers=required_numbers,
            asset_root=asset_root,
        )
        return results[0]

    def validate_batch(
        self,
        candidates: list[str],
        expected_slide_count: int | list[int] | None = None,
        expected_schema_version: str = "1.0.0",
        kind: str | list[str] = "auto",
        required_content_ids: list[str] | None = None,
        required_numbers: list[str] | None = None,
        asset_root: str | None = None,
    ) -> list[ValidationResult]:
        self._ensure()
        assert self._process and self._process.stdin
        ids: list[str] = []
        for index, candidate in enumerate(candidates):
            request_id = uuid.uuid4().hex
            ids.append(request_id)
            payload = {
                "request_id": request_id,
                "candidate": candidate,
                "mode": "strict",
                "kind": kind[index] if isinstance(kind, list) else kind,
                "expected_schema_version": expected_schema_version,
                "required_content_ids": required_content_ids or [],
                "required_numbers": required_numbers or [],
            }
            count = expected_slide_count[index] if isinstance(expected_slide_count, list) else expected_slide_count
            if count is not None:
                payload["expected_slide_count"] = count
            if asset_root:
                payload["asset_root"] = asset_root
            self._process.stdin.write(json.dumps(payload) + "\n")
        self._process.stdin.flush()
        pending = set(ids)
        found: dict[str, dict[str, Any]] = {}
        deadline = time.monotonic() + self.timeout_seconds * max(1, len(candidates))
        while pending and time.monotonic() < deadline:
            try:
                message = self._responses.get(timeout=0.05)
            except queue.Empty:
                if self._process.poll() is not None:
                    self._process = None
                    raise InfrastructureError("NELA validator worker exited: " + " ".join(self._stderr[-5:]))
                continue
            request_id = message.get("request_id")
            if request_id in pending:
                found[str(request_id)] = message
                pending.remove(str(request_id))
        if pending:
            self.close()
            raise InfrastructureError("NELA validator timed out")
        return [_to_result(found[request_id]) for request_id in ids]

    def compile(self, candidate_json: str, output_dir: str, generate_pptx: bool = True, generate_preview: bool = False) -> dict[str, Any]:
        """Phase II hook. Not used by the Phase I reward."""
        if not generate_pptx and not generate_preview:
            raise ValueError("compile() generates a PPTX or a preview; use validate() for Phase I")
        out = Path(output_dir)
        out.mkdir(parents=True, exist_ok=True)
        source = out / "candidate.json"
        source.write_text(candidate_json, encoding="utf-8")
        command = [
            self.node_bin,
            str(self._worker_path().parent / "cli.js"),
            "compile" if generate_pptx else "render",
            "--input",
            str(source),
            "--output",
            str(out / "presentation.pptx"),
            "--diagnostics",
            str(out / "diagnostics.json"),
        ]
        if generate_preview:
            command.extend(["--preview-dir", str(out / "slides")])
        completed = subprocess.run(command, cwd=self.compiler_path, capture_output=True, text=True, check=False)
        diagnostics: dict[str, Any] = {}
        diag_path = out / "diagnostics.json"
        if diag_path.exists():
            diagnostics = json.loads(diag_path.read_text(encoding="utf-8"))
        previews = sorted(str(path) for path in (out / "slides").glob("*.html")) if generate_preview else []
        return {
            "compile_success": completed.returncode == 0,
            "pptx_path": str(out / "presentation.pptx") if generate_pptx else None,
            "preview_paths": previews,
            "diagnostics": diagnostics,
            "stderr": completed.stderr,
        }

    def _ensure(self) -> None:
        if self._process and self._process.poll() is None:
            return
        worker = self._worker_path()
        if not worker.is_file():
            raise InfrastructureError(f"Validator bundle is missing {worker}. Build the compiler first.")
        env = os.environ.copy()
        env.update(self.env)
        self._process = subprocess.Popen(
            [self.node_bin, str(worker)],
            cwd=self.compiler_path,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            env=env,
        )
        assert self._process.stdout and self._process.stderr
        self._reader = threading.Thread(target=self._read_stdout, args=(self._process.stdout,), daemon=True)
        self._reader.start()
        threading.Thread(target=self._read_stderr, args=(self._process.stderr,), daemon=True).start()

    def _worker_path(self) -> Path:
        return self.compiler_path / "dist" / "src" / "worker.js"

    def _read_stdout(self, pipe: Any) -> None:
        for line in pipe:
            line = line.strip()
            if not line:
                continue
            try:
                self._responses.put(json.loads(line))
            except json.JSONDecodeError as exc:
                self._responses.put({
                    "request_id": None,
                    "ok": False,
                    "infrastructure_error": {"code": "BAD_WORKER_OUTPUT", "message": str(exc)},
                })

    def _read_stderr(self, pipe: Any) -> None:
        for line in pipe:
            self._stderr.append(line.strip())
            del self._stderr[:-20]


def _to_result(message: dict[str, Any]) -> ValidationResult:
    infra = message.get("infrastructure_error")
    errors = list(message.get("errors") or [])
    warnings = list(message.get("warnings") or [])
    return ValidationResult(
        json_parse_valid=bool(message.get("json_parse_valid")),
        schema_valid=bool(message.get("schema_valid")),
        semantic_valid=bool(message.get("semantic_valid")),
        complete=bool(message.get("complete")),
        renderer_compatible=bool(message.get("renderer_compatible")),
        diagnostics=errors + warnings,
        errors=errors,
        warnings=warnings,
        validation_time_ms=float(message.get("validation_time_ms") or 0),
        infrastructure_error=infra if isinstance(infra, dict) else None,
        kind=str(message.get("kind") or "unknown"),
        slide_count=message.get("slide_count"),
        request_id=message.get("request_id"),
    )

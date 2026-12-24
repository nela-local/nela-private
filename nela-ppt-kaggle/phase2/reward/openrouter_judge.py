"""OpenRouter multimodal judge. An API failure is raised. It is never rewritten as a low candidate reward."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from phase2.reward.judge_rubric import response_schema, rubric_prompt, validate_judge_scores


class JudgeUnavailable(RuntimeError):
    """The teacher could not be reached or did not return a valid score. Do not train on a substitute reward."""


class JudgeBudgetExceeded(RuntimeError):
    """A configured request or spend cap was reached. Stop before another paid call."""


class OpenRouterJudge:
    def __init__(
        self,
        model: str,
        cache_dir: str | Path,
        max_requests: int = 40,
        max_spend_usd: float | None = None,
        timeout_seconds: float = 90,
        max_retries: int = 3,
        max_images: int = 8,
        max_tokens: int = 1800,
        image_max_edge: int = 1280,
    ):
        self.model = model
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.max_requests = max_requests
        self.max_spend_usd = max_spend_usd
        self.timeout_seconds = timeout_seconds
        self.max_retries = max_retries
        self.max_images = max_images
        self.max_tokens = max_tokens
        self.image_max_edge = image_max_edge
        self.requests = 0
        self.spend_usd = 0.0
        self.usage: list[dict[str, Any]] = []

    def score(self, packet_text: str, image_paths: list[str], cache_key: str) -> dict[str, Any]:
        cached = self.cache_dir / f"{cache_key}.json"
        if cached.is_file():
            return json.loads(cached.read_text(encoding="utf-8"))
        if self.requests >= self.max_requests:
            raise JudgeBudgetExceeded(f"Judge request cap {self.max_requests} reached")
        if self.max_spend_usd is not None and self.spend_usd >= self.max_spend_usd:
            raise JudgeBudgetExceeded(f"Judge spend cap {self.max_spend_usd} reached")
        key = os.environ.get("OPENROUTER_API_KEY", "")
        if not key:
            raise JudgeUnavailable("OPENROUTER_API_KEY is not set")
        payload = self._request(key, packet_text, image_paths[: self.max_images])
        cached.write_text(json.dumps(payload), encoding="utf-8")
        return payload

    def _request(self, key: str, packet_text: str, image_paths: list[str]) -> dict[str, Any]:
        content: list[dict[str, Any]] = [{"type": "text", "text": packet_text}]
        for path in image_paths:
            content.append({"type": "image_url", "image_url": {"url": _data_url(path, self.image_max_edge)}})
        body = {
            "model": self.model,
            "temperature": 0,
            "max_tokens": self.max_tokens,
            "messages": [
                {"role": "system", "content": rubric_prompt()},
                {"role": "user", "content": content},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "nela_slide_rubric",
                    "strict": True,
                    "schema": response_schema(),
                },
            },
            "provider": {"require_parameters": True},
        }
        delay = 1.0
        last_error = "no response"
        for _attempt in range(self.max_retries + 1):
            request = urllib.request.Request(
                "https://openrouter.ai/api/v1/chat/completions",
                data=json.dumps(body).encode(),
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(request, timeout=self.timeout_seconds) as response:
                    raw = json.loads(response.read().decode())
                self.requests += 1
                self._record_usage(raw)
                finish = raw.get("choices", [{}])[0].get("finish_reason") if isinstance(raw.get("choices"), list) else None
                try:
                    return _parse_message(raw)
                except JudgeUnavailable as exc:
                    if finish == "length" or isinstance(exc.__cause__, json.JSONDecodeError):
                        last_error = "truncated JSON"
                    else:
                        raise
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode()[:300]
                last_error = f"HTTP {exc.code}"
                if exc.code in {401, 403}:
                    raise JudgeUnavailable("OpenRouter rejected the API key") from None
                if exc.code not in {408, 409, 429, 500, 502, 503, 504}:
                    raise JudgeUnavailable(f"OpenRouter returned HTTP {exc.code}: {detail}") from None
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError) as exc:
                last_error = exc.__class__.__name__
            time.sleep(delay)
            delay *= 2
        raise JudgeUnavailable(f"OpenRouter judge failed after retries: {last_error}")

    def _record_usage(self, raw: dict[str, Any]) -> None:
        usage = raw.get("usage") if isinstance(raw.get("usage"), dict) else {}
        cost = usage.get("cost")
        if isinstance(cost, (int, float)):
            self.spend_usd += float(cost)
        self.usage.append({
            "id": raw.get("id"),
            "model": raw.get("model") or self.model,
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
            "cost": cost,
        })


def cache_key_for(**parts: str) -> str:
    digest = hashlib.sha256()
    for key in sorted(parts):
        digest.update(key.encode())
        digest.update(b"\0")
        digest.update(parts[key].encode())
        digest.update(b"\0")
    return digest.hexdigest()


def _parse_message(raw: dict[str, Any]) -> dict[str, Any]:
    try:
        text = raw["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise JudgeUnavailable("OpenRouter response did not include a message") from exc
    if isinstance(text, list):
        text = "".join(part.get("text", "") for part in text if isinstance(part, dict))
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise JudgeUnavailable("OpenRouter judge did not return JSON") from exc
    if not isinstance(parsed, dict):
        raise JudgeUnavailable("OpenRouter judge JSON was not an object")
    return validate_judge_scores(parsed)


def _data_url(path: str, max_edge: int) -> str:
    from PIL import Image
    import io
    image = Image.open(path).convert("RGB")
    image.thumbnail((max_edge, max_edge))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=85)
    encoded = base64.b64encode(buffer.getvalue()).decode()
    return f"data:image/jpeg;base64,{encoded}"

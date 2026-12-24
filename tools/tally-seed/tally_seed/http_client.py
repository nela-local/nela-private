from __future__ import annotations

import urllib.error
import urllib.request

from .safety import ensure_localhost
from .xml_util import extract_lineerror, response_status_ok


def post_xml(host: str, port: int, xml: str, timeout: float = 60.0) -> str:
    ensure_localhost(host)
    if not (1 <= port <= 65535):
        raise ValueError("Invalid port")
    url = f"http://{host.strip()}:{port}/"
    req = urllib.request.Request(
        url,
        data=xml.encode("utf-8"),
        headers={
            "Content-Type": "text/xml; charset=utf-8",
            "Accept": "text/xml, application/xml, */*",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.URLError as e:
        raise RuntimeError(
            f"Could not reach Tally at {url}. Is HTTP Server enabled? ({e})"
        ) from e
    return body


def post_and_check(host: str, port: int, xml: str, timeout: float = 120.0) -> str:
    body = post_xml(host, port, xml, timeout=timeout)
    if not response_status_ok(body):
        err = extract_lineerror(body) or "STATUS=0 or unrecognized failure"
        raise RuntimeError(f"Tally rejected request: {err}\n---\n{body[:800]}")
    return body

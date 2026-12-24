"""Localhost + allowlisted seed company guards."""

from __future__ import annotations

ALLOWED_COMPANIES = frozenset(
    {
        "NELA Seed Co",
        "NELA Seed GST",
        "NELA Seed Test",
    }
)

LOCALHOST = frozenset({"127.0.0.1", "localhost", "::1"})


def ensure_localhost(host: str) -> None:
    h = host.strip().lower()
    if h not in LOCALHOST:
        raise ValueError(
            f"Host {host!r} rejected — tally-seed only posts to localhost "
            "(127.0.0.1 / localhost / ::1)."
        )


def ensure_seed_company(company: str) -> str:
    name = company.strip()
    if name not in ALLOWED_COMPANIES:
        allowed = ", ".join(sorted(ALLOWED_COMPANIES))
        raise ValueError(
            f"Company {name!r} is not allowlisted for Import. Use one of: {allowed}"
        )
    return name

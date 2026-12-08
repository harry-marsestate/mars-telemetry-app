"""The vintage rule for the Python ingestion (docs/SECURITY.md, "Vintage =
Nov 1 - Oct 31"): vintage N runs Nov 1 of N-1 through Oct 31 of N (Pacific
dates). Same rule as supabase/functions/_shared/vintage.ts and
public.harvest_vintage(); tests/vintage-rule.test.ts runs this one too.

    (cd ingestion && poetry run python -c "from vintage import vintage_of; print(vintage_of('2026-11-15'))")
"""
from __future__ import annotations

from datetime import date, datetime


def vintage_of(d: date | datetime | str) -> int:
    """Vintage of a Pacific calendar date (a date, a naive local datetime, or 'YYYY-MM-DD...')."""
    if not isinstance(d, (date, datetime)):
        d = date.fromisoformat(str(d)[:10])
    return d.year + 1 if d.month >= 11 else d.year

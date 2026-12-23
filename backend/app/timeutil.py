"""Times leave the server as ISO 8601 with the Chennai offset (CONTRACTS.md section 0)."""

from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))


def iso(moment: datetime | None) -> str | None:
    return moment.astimezone(IST).isoformat() if moment else None

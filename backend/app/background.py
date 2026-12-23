"""Jobs that run again and again while the server is up."""

import asyncio
import logging
from collections.abc import Awaitable, Callable

log = logging.getLogger(__name__)


async def repeat(every_s: float, job: Callable[[], Awaitable[None]]) -> None:
    """Run job again and again. One failure is logged and must never stop the job."""
    while True:
        await asyncio.sleep(every_s)
        try:
            await job()
        except Exception:
            log.exception("Background job %s failed; trying again", getattr(job, "__name__", job))

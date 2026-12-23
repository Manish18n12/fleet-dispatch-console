"""Counts and times GPS batches, so the scale test can say what was lost and how slow the database was."""

import time
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager

MAX_SAMPLES = 5000


class LoadMeter:
    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.points_received = self.points_moved = self.points_refused = 0
        self.points_replaced = 0  # not sent, because a newer position came first (DispatchHub.driver_moved)
        self._write_ms: deque[float] = deque(maxlen=MAX_SAMPLES)

    @contextmanager
    def time_write(self) -> Iterator[None]:
        """Around one batch's transaction: from its first statement until the commit is confirmed."""
        started = time.perf_counter()
        yield
        self._write_ms.append((time.perf_counter() - started) * 1000)

    def count(self, received: int, moved: int, refused: int) -> None:
        self.points_received += received
        self.points_moved += moved
        self.points_refused += refused

    def read(self) -> dict[str, int | float | None]:
        times = sorted(self._write_ms)
        return {
            "points_received": self.points_received, "points_moved": self.points_moved,
            "points_refused": self.points_refused, "points_replaced": self.points_replaced,
            "batches": len(times),
            "db_write_ms_p50": _percentile(times, 0.5), "db_write_ms_p95": _percentile(times, 0.95),
        }


def _percentile(ordered: list[float], share: float) -> float | None:
    return round(ordered[min(len(ordered) - 1, int(len(ordered) * share))], 1) if ordered else None

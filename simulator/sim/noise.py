"""GPS noise: signal drops and inaccurate readings (CONTRACTS.md §6)."""
import random
from dataclasses import dataclass

from sim.geo import LatLng, move_point
from sim.scenario import Noise

GOOD_ACCURACY_M = (3.0, 10.0)
BAD_ACCURACY_M = (30.0, 100.0)


@dataclass(frozen=True)
class Reading:
    point: LatLng
    accuracy_m: float


def read_gps(rng: random.Random, noise: Noise, true_point: LatLng) -> Reading | None:
    """One reading for one driver and tick; None means the signal dropped.

    Both dice are always rolled, in the same order, so one driver's random stream
    stays the same whatever the other outcome was.
    """
    dropped = rng.random() < noise.drop_rate
    bad = rng.random() < noise.bad_reading_rate
    if dropped:
        return None
    if bad:
        offset_m = rng.uniform(*noise.bad_reading_m)
        direction = rng.uniform(0, 360)
        return Reading(move_point(true_point, offset_m, direction), round(rng.uniform(*BAD_ACCURACY_M), 1))
    return Reading(true_point, round(rng.uniform(*GOOD_ACCURACY_M), 1))

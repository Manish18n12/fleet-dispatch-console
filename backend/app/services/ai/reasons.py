"""Is the AI's reason for a driver true? The first real run called the farthest of three drivers "shortest distance"."""

import re
from collections.abc import Sequence
from typing import Protocol

from app.services.ai.guard import ANY_ID, normalise_ids


class Facts(Protocol):
    eta_to_pickup_min: float
    distance_to_pickup_m: int
    deadline_slack_min: float
    waiting_orders_within_2km: int
    active_incidents_within_1km: int


CLOSEST = re.compile(r"\b(?:closest|nearest|shortest|fastest|quickest|soonest|earliest|lowest)\b", re.IGNORECASE)
FEWEST = re.compile(r"\bfewest\b", re.IGNORECASE)
MOST_SPARE = re.compile(r"\b(?:most|largest|biggest|highest|best)\b[\w ]{0,12}\b(?:slack|spare|time)\b", re.IGNORECASE)
NO_ORDERS = re.compile(r"\b(?:no|zero|without)\b(?: \w+){0,3} orders?\b", re.IGNORECASE)
NO_INCIDENTS = re.compile(r"\b(?:no|zero|without)\b(?: \w+){0,3} incidents?\b", re.IGNORECASE)
ENOUGH_TIME = re.compile(r"\b(?:on time|in time|slack|spare|on schedule)\b", re.IGNORECASE)
NUMBER = re.compile(r"\d+(?:\.\d+)?")
NEARBY = re.compile(r"\b[12] ?km\b")  # "within 2 km" is how the facts are counted, not a claim


def is_true(reason: str, driver: Facts, others: Sequence[Facts]) -> bool:
    """Every number is this driver's own, and "closest" or "no orders nearby" is really so. A doubt counts as false."""
    everyone = [driver, *others]
    claims = [
        (CLOSEST, _is_least(driver.eta_to_pickup_min, [d.eta_to_pickup_min for d in everyone])
            or _is_least(driver.distance_to_pickup_m, [d.distance_to_pickup_m for d in everyone])),
        (FEWEST, _is_least(driver.waiting_orders_within_2km, [d.waiting_orders_within_2km for d in everyone])),
        (MOST_SPARE, _is_least(-driver.deadline_slack_min, [-d.deadline_slack_min for d in everyone])),
        (NO_ORDERS, driver.waiting_orders_within_2km == 0),
        (ENOUGH_TIME, driver.deadline_slack_min >= 0),
        (NO_INCIDENTS, driver.active_incidents_within_1km == 0),
    ]
    text = normalise_ids(reason)[0]  # "two orders" becomes "2 orders"
    if any(words.search(text) and not holds for words, holds in claims):
        return False
    return all(_is_own_number(float(n), driver) for n in NUMBER.findall(NEARBY.sub("", ANY_ID.sub("", text))))


def _is_least(value: float, values: list[float]) -> bool:
    return value <= min(values)


def _is_own_number(number: float, driver: Facts) -> bool:
    minutes = (driver.eta_to_pickup_min, abs(driver.deadline_slack_min))
    km = driver.distance_to_pickup_m / 1000
    exact = (driver.waiting_orders_within_2km, driver.active_incidents_within_1km, driver.distance_to_pickup_m)
    return number in exact or any(abs(number - m) <= 0.5 for m in minutes) or abs(number - km) <= 0.05

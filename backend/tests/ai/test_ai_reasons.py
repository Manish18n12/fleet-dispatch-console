"""An AI reason is shown only when it fits the numbers. Drivers and first cases are from the first real run."""

import pytest

from app.services.ai.reasons import is_true
from app.services.ai.suggestions import Candidate

FIRST = Candidate("D0007", 3.5, 1682, 35.1, "Z-SOUTH", 0, 0)
SECOND = Candidate("D0011", 3.7, 1902, 35.0, "Z-SOUTH", 2, 0)
THIRD = Candidate("D0018", 4.5, 2617, 34.2, "Z-CENTRAL", 1, 1)
LATE = Candidate("D0020", 3.0, 1500, -5.2, "Z-NORTH", 5, 0)


@pytest.mark.parametrize(("driver", "reason", "true"), [
    (FIRST, "Fastest ETA to pickup and plenty of slack time.", True),
    (THIRD, "Shortest distance to pickup, still good slack, but farther zone.", False),
    (FIRST, "Closest, and no other order is waiting nearby.", True),
    (SECOND, "Good slack and no other order is waiting nearby.", False),
    (THIRD, "No incidents near this driver.", False),
    (SECOND, "Only 3.7 min away, 35 min to spare.", True),
    (SECOND, "About 1.9 km away, but two orders are waiting nearby.", True),
    (SECOND, "Only 2.5 min away.", False),
    (THIRD, "Farther than D0007, with one incident within 1 km.", True),
    (THIRD, "Most slack of all.", False),
    (LATE, "Closest, and will arrive on time.", False),
    (LATE, "Closest, plenty of slack.", False),
    (LATE, "Closest, but about 5 min late.", True),
    (LATE, "Closest, with 2 orders waiting nearby.", False),  # there are 5
    (LATE, "Closest, with 5 orders waiting within 2 km.", True),
])
def test_a_reason_must_fit_the_numbers(driver, reason, true):
    assert is_true(reason, driver, [d for d in (FIRST, SECOND, THIRD) if d is not driver]) is true

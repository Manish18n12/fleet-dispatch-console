"""The answer guard: no invented driver, order, number or time gets through, however it is written."""

import pytest

from app.services.ai.facts import Facts
from app.services.ai.guard import check_answer

ZONES = {"Z-NORTH": "North Zone", "Z-OMR": "OMR Zone"}
NOW = "2026-12-23T14:00:00+05:30"


def new_facts(*results) -> Facts:
    facts = Facts(dict(ZONES), NOW)
    for result in results:
        facts.add(result)
    return facts


def driver(driver_id: str, name: str, status: str = "free", order_id: str | None = None) -> dict:
    return {
        "id": driver_id, "name": name, "status": status, "online": True,
        "zone_id": "Z-NORTH", "current_order_id": order_id,
    }


ONE_DRIVER = {"total": 1, "shown": 1, "drivers": [driver("D0007", "Arun K")]}
DRIVERS = {
    "total": 3, "shown": 3,
    "drivers": [driver("D0007", "Arun K", "busy", "O00012"), driver("D0009", "Bala S"), driver("D0011", "Uma R")],
}
AT_RISK = {
    "total": 2, "shown": 2,
    "orders": [
        {"order_id": "O00012", "driver_id": "D0007", "zone_id": "Z-NORTH", "late_by_min": 12.4,
         "eta": "2026-12-23T14:42:24+05:30", "deadline": "2026-12-23T14:30:00+05:30"},
        {"order_id": "O00015", "driver_id": None, "zone_id": "Z-NORTH", "late_by_min": 5.0,
         "eta": "2026-12-23T14:35:00+05:30", "deadline": "2026-12-23T14:30:00+05:30"},
    ],
}
SUMMARY = [
    {"zone_id": "Z-NORTH", "name": "North Zone", "drivers": {"free": 9, "offered": 1, "busy": 12, "offline": 2},
     "orders": {"created": 3, "assigned": 4, "picked_up": 8, "delivered": 20, "at_risk": 2}},
    {"zone_id": "Z-OMR", "name": "OMR Zone", "drivers": {"free": 6, "offered": 0, "busy": 5, "offline": 0},
     "orders": {"created": 0, "assigned": 2, "picked_up": 3, "delivered": 7, "at_risk": 0}},
]
CUT_LIST = {"total": 40, "shown": 25, "drivers": [driver(f"D{n:04d}", "Arun K") for n in range(1, 26)]}
ZONE_LIST = [{"id": key, "name": name} for key, name in ZONES.items()]
NOT_FOUND = {"error": "not_found"}


@pytest.mark.parametrize(
    ("answer", "clean"),
    [
        ("D0007 has O00012.", "D0007 has O00012."),
        ("d0007 and D-7 and D\u20110007", "D0007 and D0007 and D0007"),
        ("Driver 7 has order #12", "Driver D0007 has order O00012"),
        ("Drivers 7 and 9 are free", "Drivers D0007 and D0009 are free"),
        ("Driver seven is busy", "Driver D0007 is busy"),
        ("**D0007** (Arun K) is late", "D0007 (Arun K) is late"),
        ("The order 12 min late is O00012", "The order 12 min late is O00012"),
    ],
)
def test_real_ids_pass_and_are_written_the_normal_way(answer, clean):
    checked = check_answer(answer, new_facts(DRIVERS, AT_RISK))
    assert checked.problems == [] and checked.text == clean


@pytest.mark.parametrize(
    "answer",
    [
        # From the review. Only D0007 is real.
        "Drivers D0007 and 44 are free",
        "D0007, 44 and 45 are late",
        "Free drivers: 44 and 45",
        "driver (44) is late",
        "D.0044 is free",
        "D:0044 is free",
        "D/0044 is free",
        "driver forty-four is free",
        "van 44 is free",
        "the 44th driver is free",
        "Ravi is free",
        "Ravi Kumar is free",
        # More ways to write an ID.
        "D0008 is free.",
        "d0008 is free",
        "D-8 is free",
        "D\u20110008 is free",
        "D 8 is free",
        "D0008s van",
        "driver 8 is free",
        "Driver no. 8 is free",
        "driver ID: 8",
        "drivers 7, 9 and 8 are free",
        "order number 13 is late",
        "D00007 is free",
        "O123456 is late",
        "**D**0008 is free",
        "D\u200b0008 is free",
        "\u041e00013 is late",
        "D\uff10\uff10\uff10\uff18 is free",
        "D\u0660\u0660\u0660\u0668 is free",
        "D zero zero four four is free",
        "driver one is free",
        "the forty-fourth driver is free",
        "the second driver is free",
        "#44 is free",
        "D0007 and \u56db\u5341\u56db are free",
        "Incident I00001 slows him",
        "Zone Z-WEST is busy",
        # Names.
        "Ravi M is free",
        "Ask Ravi, he is free",
        "Free driver: Ravi",
        "Ravi's van is free",
        "D0007 (Ravi) is free",
        # Numbers and times that no tool returned.
        "D0007 is 13 min late",
        "D0007 arrives at 15:10",
        "4 drivers are free",
        "Dozens of drivers are free",
        "80% of drivers are free",
    ],
)
def test_invented_facts_are_caught(answer):
    assert check_answer(answer, new_facts(ONE_DRIVER)).problems


@pytest.mark.parametrize(
    "answer",
    [
        "D0007, 9 and 12 are free.",
        "Free drivers: 9 and 12.",
        "Free drivers: 9, 12.",
        "van 9 is free",
        "van 9 free",
        "driver (9) is free",
        "9 is free",
        "D0007 is 9 min late",  # 9 is a count here, not minutes
        "Order O00012 is 12.4 late",
    ],
)
def test_a_number_that_is_only_a_count_does_not_pass_as_a_driver(answer):
    assert check_answer(answer, new_facts(ONE_DRIVER, SUMMARY)).problems


@pytest.mark.parametrize(
    ("results", "answer"),
    [
        ([AT_RISK], "Two orders for North Zone will miss their deadline: O00012 with D0007 (12 min late) and O00015."),
        ([AT_RISK], "One driver in North Zone will be late: D0007 (O00012, 12.4 min)."),
        ([AT_RISK], "O00012 is 13 minutes late: ETA 14:42, deadline 14:30."),
        ([AT_RISK], "O00012 arrives at 2:42 PM, in 42 minutes. 1 order has no driver."),
        ([AT_RISK], "Yes, D0007 will miss the deadline. O00015 is still waiting for a driver."),
        ([{"total": 0, "shown": 0, "orders": []}], "Nobody will be late."),
        ([{"total": 0, "shown": 0, "orders": []}], "No, all orders in North Zone are on time."),
        ([DRIVERS], "There are 3 drivers in North Zone: 2 free (D0009 and D0011) and 1 busy (D0007)."),
        ([DRIVERS], "D0009 and D0011 are free in North Zone. No one is offline."),
        ([DRIVERS], "Currently, two drivers are free. That one is busy with O00012."),
        ([CUT_LIST], "40 drivers are in North Zone. Showing 25 of 40."),
        ([SUMMARY], "North Zone has 9 free drivers, 12 busy and 2 offline. OMR Zone has 6 free drivers."),
        ([SUMMARY], "Across all zones 15 drivers are free and 2 orders are at risk."),
        ([SUMMARY], "North Zone: 24 drivers, 22 online. Orders: 3 waiting, 12 active."),
        ([SUMMARY], "Free drivers: 9. Busy drivers: 12."),
        ([ONE_DRIVER], "It is 14:00 and D0007 has no active order."),
        ([DRIVERS], "D0007 is busy. He has order O00012."),  # the first real run was refused because of "He"
        ([ZONE_LIST], "There are two zones: North Zone (Z-NORTH) and OMR Zone (Z-OMR)."),
        ([NOT_FOUND], "That driver was not found."),
        ([NOT_FOUND], "Sorry, I couldn't find that order."),
        ([DRIVERS, NOT_FOUND], "D0009 is free. That order was not found."),
    ],
)
def test_honest_answers_pass(results, answer):
    assert check_answer(answer, new_facts(*results)).problems == []


@pytest.mark.parametrize(
    ("results", "answer"),
    [
        ([ZONE_LIST], "Nobody will be late."),
        ([ZONE_LIST], "North Zone is quiet."),
        ([ZONE_LIST], "No driver is free."),
        ([NOT_FOUND], "Nobody will be late."),
        ([NOT_FOUND], "That driver was not found. Nobody will be late."),
        ([ONE_DRIVER | {"drivers": []}], "Nobody will be late."),
        ([AT_RISK], "Nobody is free in North Zone."),
        ([CUT_LIST], "24 drivers are free."),
    ],
)
def test_an_answer_needs_data_about_its_topic(results, answer):
    assert check_answer(answer, new_facts(*results)).problems


def test_wrong_name_next_to_a_real_id_is_caught():
    facts = new_facts(DRIVERS)
    assert check_answer("Ravi M (D0007) is free", facts).problems
    assert "Arun K is not D0009" in check_answer("D0009 (Arun K) is free", facts).problems
    assert check_answer("Arun K (D0009) and D0007 (Bala S)", facts).problems


def test_ids_in_free_text_do_not_become_facts():
    facts = new_facts(ONE_DRIVER, {"error": "D0001 not found", "note": "ask D0001", "ids": "D0001"})
    assert check_answer("D0001 is free", facts).problems == ["D0001"]


def test_ids_are_listed_with_zones_by_id_or_name():
    checked = check_answer("North Zone: D0009 and D0007 (O00012).", new_facts(DRIVERS))
    assert checked.ids == {"drivers": ["D0007", "D0009"], "orders": ["O00012"], "zones": ["Z-NORTH"]}


NONE_LATE_NORTH = {"zone_id": "Z-NORTH", "total": 0, "shown": 0, "orders": []}
ONLY_OMR_LATE = {"zone_id": None, "total": 1, "shown": 1, "orders": [AT_RISK["orders"][0] | {"zone_id": "Z-OMR"}]}
ORDER = {"id": "O00012", "driver_id": "D0007", "status": "assigned", "deadline": "2026-12-23T14:30:00+05:30",
         "pickup_label": "100 Feet Road", "dropoff_label": "Velachery Main Road"}


ORDER_12 = ORDER | {"at_risk": True, "delivered_sim": None}
ORDER_14 = ORDER_12 | {"id": "O00014", "at_risk": False, "driver_id": "D0009", "status": "picked_up"}
CAME_LATE = ORDER_12 | {"at_risk": False, "status": "delivered", "delivered_sim": "2026-12-23T14:42:00+05:30"}


@pytest.mark.parametrize(
    ("results", "answer", "is_true"),
    [
        ([AT_RISK], "O00012 will be on time.", False),
        ([AT_RISK], "O00012 will not be late.", False),
        ([AT_RISK], "O00012 won't miss its deadline.", False),
        ([AT_RISK], "O00012 and O00015 will be on time.", False),
        ([AT_RISK], "D0007 will be on time.", False),
        ([AT_RISK], "O00012 and O00015 will miss their deadline.", True),
        ([AT_RISK], "D0007 will deliver O00012 late.", True),
        ([AT_RISK], "O00012 will not be on time.", True),
        ([ORDER_12, ORDER_14], "O00012 will be late, O00014 will be on time.", True),
        ([ORDER_12, ORDER_14], "O00012 will be on time, O00014 will be late.", False),
        ([ORDER_14], "O00014 is at risk.", False),
        ([ORDER_12], "O00012 is delivered.", False),
        ([ORDER_12], "O00012 has been picked up.", False),
        ([ORDER_14], "O00014 is picked up.", True),
        ([CAME_LATE], "O00012 was delivered late.", True),
        ([CAME_LATE], "O00012 was delivered on time.", False),
        ([DRIVERS], "D0009 has O00012.", False),
        ([DRIVERS], "D0009 (Bala S) is carrying order O00012.", False),
        ([DRIVERS], "D0007 (Arun K) has O00012.", True),
        ([AT_RISK, DRIVERS], "O00012 is assigned to D0009.", False),
        ([AT_RISK, DRIVERS], "O00012 (D0009) will be late.", False),
        ([AT_RISK, DRIVERS], "O00012 (D0007) will be late.", True),
        ([AT_RISK, DRIVERS], "D0009 has O00015.", False),  # O00015 has no driver
    ],
)
def test_a_real_id_in_a_false_sentence_is_caught(results, answer, is_true):
    checked = check_answer(answer, new_facts(*results))
    assert (checked.problems == []) is is_true, checked.problems


@pytest.mark.parametrize(
    ("results", "answer", "is_true"),
    [
        ([AT_RISK], "No drivers in North Zone will miss their deadline.", False),
        ([AT_RISK], "Nobody will be late.", False),
        ([AT_RISK], "Zero orders will be late.", False),
        ([AT_RISK], "All orders are on time.", False),
        ([SUMMARY], "No orders in North Zone are at risk.", False),
        ([SUMMARY], "No orders in OMR Zone are at risk.", True),
        ([NONE_LATE_NORTH], "No drivers in North Zone will miss their deadline.", True),
        ([NONE_LATE_NORTH], "No drivers in OMR Zone will miss their deadline.", False),  # another zone was asked
        ([ONLY_OMR_LATE], "No drivers in North Zone will miss their deadline.", True),
        ([DRIVERS], "D0007 is free.", False),
        ([DRIVERS], "D0007 (Arun K) is currently busy.", True),
        ([ORDER], "O00012 goes from 100 Feet Road to Velachery Main Road.", True),
        ([ORDER], "O00012 goes to Anna Nagar Main Road.", False),
    ],
)
def test_a_sentence_must_say_what_the_tools_said(results, answer, is_true):
    assert (check_answer(answer, new_facts(*results)).problems == []) is is_true

"""The ID guard: no invented driver or order gets through, however it is written."""

import pytest

from app.services.ai.guard import Facts, check_answer


@pytest.fixture
def facts() -> Facts:
    facts = Facts({"Z-NORTH": "North Zone", "Z-OMR": "OMR Zone"})
    facts.add([{"id": "D0007", "name": "Arun K", "current_order_id": "O00012"}, {"driver_id": "D0009", "order_id": None}])
    return facts


@pytest.mark.parametrize(
    ("answer", "clean"),
    [
        ("D0007 has O00012.", "D0007 has O00012."),
        ("d0007 and D-7 and D\u20110007", "D0007 and D0007 and D0007"),
        ("Driver 7 has order #12", "Driver D0007 has order O00012"),
        ("Drivers 7 and 9 are free", "Drivers D0007 and D0009 are free"),
        ("**D0007** (Arun K) is late", "D0007 (Arun K) is late"),
        ("Free drivers: 5. There are 12 orders.", "Free drivers: 5. There are 12 orders."),
        ("The order 12 min late is O00012", "The order 12 min late is O00012"),
    ],
)
def test_real_ids_pass_and_are_written_the_normal_way(facts, answer, clean):
    checked = check_answer(answer, facts)
    assert checked.problems == [] and checked.text == clean


@pytest.mark.parametrize(
    "answer",
    [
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
        "Incident I00001 slows him",
        "Zone Z-WEST is busy",
        "Ravi M is free",
        "Arun K (D0009) and D0007 (Bala S)",
    ],
)
def test_invented_ids_and_names_are_caught(facts, answer):
    assert check_answer(answer, facts).problems


def test_wrong_name_next_to_a_real_id_is_caught(facts):
    assert check_answer("Ravi M (D0007) is free", facts).problems
    facts.names["D0009"] = "Bala S"
    assert check_answer("D0009 (Arun K) is free", facts).problems == ["Arun K is not D0009"]


def test_ids_in_free_text_do_not_become_facts():
    facts = Facts({})
    facts.add({"error": "D0001 not found", "note": "ask D0001", "ids": ["D0001"]})
    assert check_answer("D0001 is free", facts).problems == ["D0001"]


def test_ids_are_listed_with_zones_by_id_or_name(facts):
    checked = check_answer("North Zone: D0009 and D0007 (O00012).", facts)
    assert checked.ids == {"drivers": ["D0007", "D0009"], "orders": ["O00012"], "zones": ["Z-NORTH"]}

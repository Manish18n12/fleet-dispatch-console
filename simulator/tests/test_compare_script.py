"""The scoring of scripts/compare_ai_vs_rule.py: a mistake here would make the reported numbers wrong."""
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parents[2] / "scripts"))
from compare_ai_vs_rule import score  # noqa: E402


def order(number, delivered, deadline="2026-12-23T10:00:00+05:30"):
    return {"id": f"O0000{number}", "driver_id": "D0001", "deadline": deadline, "delivered_sim": delivered,
            "distance_m": 1500.0 if delivered else None}


def test_score_counts_on_time_late_and_undelivered_orders():
    summary = {
        "sim_end": "2026-12-23T10:30:00+05:30", "total_km": 4.5,
        "decisions": [{"ref": "a", "order_id": "O00001", "driver_id": "D0001", "source": "llm", "model": "m"},
                      {"ref": "b", "order_id": "O00002", "driver_id": "D0001", "source": "rule_fallback", "model": None}],
    }
    orders = [
        order(2, "2026-12-23T04:40:00+00:00"),  # 10:10 in Chennai: 10 minutes late, written in another time zone
        order(1, "2026-12-23T10:00:00+05:30"),  # exactly at the deadline is on time
        order(3, None),                         # never delivered: late until the end of the run
    ]
    result = score(summary, orders)
    assert (result["on_time"], result["late"], result["not_delivered"]) == (1, 2, 1)
    assert (result["avg_late_min"], result["total_late_min"], result["on_time_pct"]) == (20.0, 40.0, 33.3)
    assert result["fallback_decisions"] == 1
    assert [row["ref"] for row in result["orders"]] == ["a", "b", None]

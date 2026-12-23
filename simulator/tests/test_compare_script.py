"""The scoring of scripts/compare_ai_vs_rule.py: a mistake here would make the reported numbers wrong."""
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parents[2] / "scripts"))
from compare_ai_vs_rule import MODELS, find_problems, run_env, score, with_run  # noqa: E402


def order(number, delivered, deadline="2026-12-23T10:00:00+05:30"):
    return {"id": f"O0000{number}", "driver_id": "D0001", "deadline": deadline, "delivered_sim": delivered,
            "distance_m": 1500.0 if delivered else None}


def test_score_counts_on_time_late_and_undelivered_orders():
    summary = {
        "sim_end": "2026-12-23T10:30:00+05:30", "total_km": 4.5, "offers_expired": 0,
        "decisions": [{"ref": "a", "order_id": "O00001", "driver_id": "D0001", "source": "llm", "model": "m",
                       "free_drivers": 3, "not_nearest": True},
                      {"ref": "b", "order_id": "O00002", "driver_id": "D0001", "source": "rule_fallback", "model": None,
                       "free_drivers": 1, "not_nearest": False}],
    }
    orders = [
        order(2, "2026-12-23T04:40:00+00:00"),  # 10:10 in Chennai: 10 minutes late, written in another time zone
        order(1, "2026-12-23T10:00:00+05:30"),  # exactly at the deadline is on time
        order(3, None),                         # never delivered: late until the end of the run
    ]
    result = score(summary, orders)
    assert (result["on_time"], result["late"], result["not_delivered"]) == (1, 2, 1)
    assert (result["avg_late_min"], result["total_late_min"], result["on_time_pct"]) == (20.0, 40.0, 33.3)
    assert (result["fallback_decisions"], result["with_a_choice"], result["not_nearest"]) == (1, 1, 1)
    assert [row["ref"] for row in result["orders"]] == ["a", "b", None]


def test_a_run_is_only_fair_when_the_right_one_chose_every_driver():
    def run(source, model, **extra):
        return {"orders": [{}], "not_delivered": 0, "offers_expired": 0, "decisions": [{"source": source, "model": model}], **extra}

    one = {"orders_total": 1}
    assert find_problems("rule", run("rule", None), one) == find_problems("groq", run("llm", MODELS["groq"]), one) == []
    for bad in (run("rule_fallback", None), run("llm", MODELS["gemini"]), run("llm", MODELS["groq"], offers_expired=1), run("llm", MODELS["groq"], not_delivered=1)):
        assert len(find_problems("groq", bad, one)) == 1
    assert find_problems("gemini", run("llm", MODELS["gemini"]), {"orders_total": 2}) == ["1 of 2 orders exist"]


def test_the_backend_may_use_only_the_model_of_the_run():
    env = run_env("gemini")
    assert (env["LLM_PROVIDERS"], env["GEMINI_MODEL"]) == ("gemini", MODELS["gemini"]) and "GROQ_MODEL" not in env


def test_a_new_run_replaces_only_its_own_model_and_keeps_a_why_that_still_fits():
    run = {"on_time": 14, "late": 26, "total_km": 670.1, "avg_late_min": 14.9, "with_a_choice": 14, "problems": []}
    old = {"runs": {"rule": run, "gemini": run | {"on_time": 13}}, "why": "Because."}
    again = with_run(old, "rule", 10, dict(run))
    assert (again["runs"], again["why"]) == (old["runs"], "Because.")
    assert with_run(old, "rule", 10, run | {"on_time": 15})["why"] is None

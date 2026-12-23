"""Run the same 40 orders twice, first with the nearest-driver rule, then with the AI (CONTRACTS.md section 6.2).

    python scripts/compare_ai_vs_rule.py                 both runs, about 25 minutes each
    python scripts/compare_ai_vs_rule.py --only rule     one run; the other one in the file is kept
    python scripts/compare_ai_vs_rule.py --why "..."     only write the explanation into the file

Needs only Python and Docker: the stack must be up (`docker compose up`). The running shift is cleared.
"""

import argparse
import json
import os
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESULT_FILE = ROOT / "docs" / "results" / "compare.json"
SCENARIO = "compare_40_orders"
MODEL = "openai/gpt-oss-120b"
BACKEND_URL = "http://localhost:8000"
# One model, and it waits for the small free quota: a run answered by the rule would not be an AI run.
AI_RUN_ENV = {"GROQ_MODEL": MODEL, "LLM_PROVIDERS": "groq", "LLM_MAX_WAIT_S": "90", "LLM_TOTAL_TIMEOUT_S": "190"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", choices=("rule", "ai"))
    parser.add_argument("--why", help="write this explanation into the result file and stop")
    args = parser.parse_args()
    if args.why:
        save({**read_result(), "why": args.why})
        return 0

    result = read_result()
    modes = [args.only] if args.only else ["rule", "ai"]
    compose(["up", "-d", "--wait", "backend"], AI_RUN_ENV)
    try:
        for mode in modes:
            if mode == "ai" and not groq_key_is_set():
                print("GROQ_API_KEY is empty, so the AI run is skipped.", file=sys.stderr)
                continue
            result = with_run(result, mode, run_scenario(mode))
            save(result)
    finally:
        compose(["up", "-d", "--wait", "backend"], {})
        compose(["restart", "simulator"], {})  # back to the normal shift
    print_table(result)
    others = {d["model"] for d in result["runs"].get("ai", {}).get("decisions", []) if d["model"] not in (None, MODEL)}
    if others:
        print(f"NOT A VALID AI RUN: some drivers were ranked by {others}", file=sys.stderr)
    return 1 if others else 0


def compose(arguments: list[str], extra_env: dict[str, str], capture: bool = False) -> str:
    done = subprocess.run(
        ["docker", "compose", *arguments], cwd=ROOT, env={**os.environ, **extra_env},
        check=True, text=True, encoding="utf-8", stdout=subprocess.PIPE if capture else sys.stderr,
    )
    return done.stdout or ""


def groq_key_is_set() -> bool:
    """Asks only whether the backend has a key; the key itself never leaves the container."""
    code = "import os; print(bool(os.environ.get('GROQ_API_KEY', '').strip()))"
    return compose(["exec", "-T", "backend", "python", "-c", code], AI_RUN_ENV, capture=True).strip() == "True"


def run_scenario(mode: str) -> dict:
    print(f"Running {SCENARIO} with dispatch {mode} ...", file=sys.stderr)
    output = compose(
        ["run", "--rm", "-T", "--no-deps", "simulator", f"--scenario=scenarios/{SCENARIO}.json",
         f"--dispatch={mode}", "--backend=http://backend:8000", "--summary-file=/dev/stdout"],
        AI_RUN_ENV, capture=True,
    )
    summary = json.loads(output)
    with urllib.request.urlopen(f"{BACKEND_URL}/api/orders", timeout=30) as response:
        orders = json.load(response)
    return score(summary, orders)


def score(summary: dict, orders: list[dict]) -> dict:
    """On time means delivered_sim <= deadline. An undelivered order is late until the end of the run."""
    run_end = datetime.fromisoformat(summary["sim_end"])
    refs = {decision["order_id"]: decision["ref"] for decision in summary["decisions"]}
    rows = [{"ref": refs.get(order["id"]), **order_row(order, run_end)} for order in sorted(orders, key=lambda o: o["id"])]
    late = [row["late_min"] for row in rows if row["late_min"] > 0 or not row["delivered"]]
    on_time = len(rows) - len(late)
    return {
        "on_time": on_time,
        "late": len(late),
        "on_time_pct": round(100 * on_time / len(rows), 1),
        "total_km": round(summary["total_km"], 1),
        "avg_late_min": round(sum(late) / len(late), 1) if late else 0,
        "total_late_min": round(sum(late), 1),
        "not_delivered": sum(not row["delivered"] for row in rows),
        "fallback_decisions": sum(d["source"] == "rule_fallback" for d in summary["decisions"]),
        "decisions": summary["decisions"],
        "orders": rows,
    }


def order_row(order: dict, run_end: datetime) -> dict:
    end = datetime.fromisoformat(order["delivered_sim"]) if order["delivered_sim"] else run_end
    late_min = (end - datetime.fromisoformat(order["deadline"])).total_seconds() / 60
    return {
        "order_id": order["id"],
        "driver_id": order["driver_id"],
        "late_min": round(max(0.0, late_min), 2),
        "km": round((order["distance_m"] or 0) / 1000, 2),
        "delivered": order["delivered_sim"] is not None,
    }


def with_run(result: dict, mode: str, run: dict) -> dict:
    scenario = json.loads((ROOT / "simulator" / "scenarios" / f"{SCENARIO}.json").read_text(encoding="utf-8"))
    return {
        "run_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "scenario": SCENARIO, "seed": scenario["seed"],
        "drivers": scenario["drivers"]["count"], "orders": len(scenario["orders"]),
        "model": MODEL,
        "runs": {**result.get("runs", {}), mode: run},
        "why": None,  # an old explanation does not belong to new numbers
    }


def read_result() -> dict:
    return json.loads(RESULT_FILE.read_text(encoding="utf-8")) if RESULT_FILE.exists() else {}


def save(result: dict) -> None:
    RESULT_FILE.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def print_table(result: dict) -> None:
    columns = ("on_time", "late", "on_time_pct", "total_km", "avg_late_min", "total_late_min", "fallback_decisions")
    print("run   " + "  ".join(columns))
    for mode, run in result.get("runs", {}).items():
        print(f"{mode:5} " + "  ".join(f"{run[c]:>{len(c)}}" for c in columns))


if __name__ == "__main__":
    sys.exit(main())

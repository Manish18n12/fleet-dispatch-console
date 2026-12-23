"""Run the same 40 orders with the nearest-driver rule and with one AI model (CONTRACTS.md section 6.2).

    python scripts/compare_ai_vs_rule.py                 the rule and Groq, a few minutes each
    python scripts/compare_ai_vs_rule.py --drivers 20    the same orders with more drivers, in its own file
    python scripts/compare_ai_vs_rule.py --runs gemini   one run; the others in the file are kept
    python scripts/compare_ai_vs_rule.py --find-drivers  rule only: how many drivers give the AI a choice?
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
RESULTS = ROOT / "docs" / "results"
SCENARIO = "compare_40_orders"
MODELS = {"rule": None, "groq": "openai/gpt-oss-120b", "gemini": "gemini-3.5-flash-lite"}
BACKEND_URL = "http://localhost:8000"
# It waits for the small free quota: a run answered by the rule would not be an AI run.
PATIENT_ENV = {"LLM_MAX_WAIT_S": "90", "LLM_TIMEOUT_S": "60", "LLM_TOTAL_TIMEOUT_S": "190"}
DEFAULT_DRIVERS = 10
MOST_DRIVERS = 60
CHOICE_KEYS = ("with_a_choice", "on_time", "late", "total_km", "avg_late_min", "problems")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runs", nargs="+", choices=tuple(MODELS), default=["rule", "groq"], help="who chooses the drivers")
    parser.add_argument("--why", help="write this explanation into the result file and stop")
    parser.add_argument("--drivers", type=int, default=DEFAULT_DRIVERS)
    parser.add_argument("--find-drivers", action="store_true", help="run the rule with more and more drivers")
    args = parser.parse_args()
    if args.find_drivers:
        return find_drivers()
    file = result_file(args.drivers)
    if args.why:
        save(file, {**read_result(file), "why": args.why})
        return 0

    result = read_result(file)  # a new run replaces only the old run of the same model
    try:
        for mode in args.runs:
            compose(["up", "-d", "--wait", "backend"], run_env(mode))
            if mode != "rule" and not key_is_set(mode):
                print(f"{mode.upper()}_API_KEY is empty, so this AI run is skipped.", file=sys.stderr)
                continue
            result = with_run(result, mode, args.drivers, run_scenario(mode, args.drivers))
            save(file, result)
    finally:
        compose(["up", "-d", "--wait", "backend"], {})
        compose(["restart", "simulator"], {})  # back to the normal shift
    print_table(result)
    problems = [f"{mode}: {p}" for mode, run in result.get("runs", {}).items() for p in run["problems"]]
    problems += [f"{mode}: no run" for mode in args.runs if mode not in result.get("runs", {})]
    for problem in problems:
        print(f"NOT A FAIR COMPARISON: {problem}", file=sys.stderr)
    return 1 if problems else 0


def find_drivers() -> int:
    """The smallest number of drivers where at least half of the decisions have a choice. The AI is never asked."""
    steps = []
    try:
        for drivers in range(DEFAULT_DRIVERS, MOST_DRIVERS + 1):
            run = run_scenario("rule", drivers)
            steps.append({"drivers": drivers, **{key: run[key] for key in CHOICE_KEYS}})
            print(steps[-1], file=sys.stderr)
            found = drivers if 2 * run["with_a_choice"] >= len(run["decisions"]) else None
            save(RESULTS / "choose_drivers.json", {"run_at": now(), "scenario": SCENARIO, "dispatch": "rule",
                                                   "steps": steps, "chosen_drivers": found})
            if found:
                return 0
        return 1
    finally:
        compose(["restart", "simulator"], {})


def result_file(drivers: int) -> Path:
    return RESULTS / ("compare.json" if drivers == DEFAULT_DRIVERS else f"compare_{drivers}_drivers.json")


def compose(arguments: list[str], extra_env: dict[str, str], capture: bool = False) -> str:
    done = subprocess.run(
        ["docker", "compose", *arguments], cwd=ROOT, env={**os.environ, **extra_env},
        check=True, text=True, encoding="utf-8", stdout=subprocess.PIPE if capture else sys.stderr,
    )
    return done.stdout or ""


def run_env(mode: str) -> dict[str, str]:
    """One model and no other: the backend may not switch to the next one."""
    if mode == "rule":
        return PATIENT_ENV
    return {**PATIENT_ENV, "LLM_PROVIDERS": mode, f"{mode.upper()}_MODEL": MODELS[mode]}


def key_is_set(provider: str) -> bool:
    """Asks only whether the backend has a key; the key itself never leaves the container."""
    code = f"import os; print(bool(os.environ.get('{provider.upper()}_API_KEY', '').strip()))"
    return compose(["exec", "-T", "backend", "python", "-c", code], run_env(provider), capture=True).strip() == "True"


def run_scenario(mode: str, drivers: int) -> dict:
    print(f"Running {SCENARIO} with {drivers} drivers. Who chooses: {MODELS[mode] or mode} ...", file=sys.stderr)
    started = now()
    output = compose(
        ["run", "--rm", "-T", "--no-deps", "simulator", f"--scenario=scenarios/{SCENARIO}.json",
         f"--dispatch={'rule' if mode == 'rule' else 'ai'}", f"--drivers={drivers}", "--fast", "--backend=http://backend:8000", "--summary-file=/dev/stdout"],
        run_env(mode), capture=True,
    )
    summary = json.loads(output)
    with urllib.request.urlopen(f"{BACKEND_URL}/api/orders", timeout=30) as response:
        orders = json.load(response)
    run = score(summary, orders)
    return {"model": MODELS[mode], "run_at": now(), "problems": find_problems(mode, run, summary), "ai_warnings": ai_warnings(mode, started), **run}


def ai_warnings(mode: str, since: str) -> list[str]:
    """Why the AI failed, kept with the result: the server's log is deleted with its container."""
    log = compose(["logs", "--no-log-prefix", "--since", since, "backend"], run_env(mode), capture=True)
    return [line for line in log.splitlines() if "WARNING app.services.ai" in line and "AI reason for" not in line]


def find_problems(mode: str, run: dict, summary: dict) -> list[str]:
    """What would make this run unfair. An empty list means the numbers can be used."""
    wanted = ("rule" if mode == "rule" else "llm", MODELS[mode])
    others = sum((d["source"], d["model"]) != wanted for d in run["decisions"])
    checks = [
        (len(run["orders"]) != summary["orders_total"], f"{len(run['orders'])} of {summary['orders_total']} orders exist"),
        (run["not_delivered"], f"{run['not_delivered']} orders were not delivered, so their km are missing"),
        (run["offers_expired"], f"{run['offers_expired']} offers ran out while the simulator waited"),
        (others, f"{others} drivers were not chosen by {wanted[1] or 'the rule'}"),
    ]
    return [text for failed, text in checks if failed]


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
        "offers_expired": summary["offers_expired"],
        "fallback_decisions": sum(d["source"] == "rule_fallback" for d in summary["decisions"]),
        "with_a_choice": sum(d["free_drivers"] >= 2 for d in summary["decisions"]),
        "not_nearest": sum(d["not_nearest"] for d in summary["decisions"]),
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


def with_run(result: dict, mode: str, drivers: int, run: dict) -> dict:
    scenario = json.loads((ROOT / "simulator" / "scenarios" / f"{SCENARIO}.json").read_text(encoding="utf-8"))
    old = result.get("runs", {}).get(mode, {})
    same_numbers = all(old.get(key) == run.get(key) for key in CHOICE_KEYS)
    return {
        "run_at": now(),
        "scenario": SCENARIO, "seed": scenario["seed"],
        "drivers": drivers, "orders": len(scenario["orders"]),
        "runs": {**result.get("runs", {}), mode: run},
        "why": result.get("why") if same_numbers else None,  # an old explanation does not belong to new numbers
    }


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def read_result(file: Path) -> dict:
    return json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}


def save(file: Path, result: dict) -> None:
    file.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def print_table(result: dict) -> None:
    columns = ("on_time", "late", "on_time_pct", "total_km", "avg_late_min", "total_late_min", "with_a_choice", "not_nearest", "fallback_decisions")
    print("run     " + "  ".join(columns))
    for mode, run in result.get("runs", {}).items():
        print(f"{mode:7} " + "  ".join(f"{run[c]:>{len(c)}}" for c in columns))


if __name__ == "__main__":
    sys.exit(main())

"""Command line: python -m sim --scenario scenarios/normal_shift.json [flags]"""
import argparse
import asyncio
import json
import os
import sys
from contextlib import nullcontext
from pathlib import Path

from sim.backend import Backend, BackendError, HttpBackend, RunReplaced, log
from sim.dryrun import DryRunBackend
from sim.engine import Simulation
from sim.roadgraph import RoadNetwork, graph_path
from sim.scenario import DISPATCH_MODES, Scenario, ScenarioError, load

SIM_ROOT = Path(__file__).resolve().parents[1]


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python -m sim", description="Fleet driver simulator. Flags override the scenario file.")
    p.add_argument("--scenario", required=True, type=Path, help="scenario JSON file")
    p.add_argument("--drivers", type=int, help="number of drivers")
    p.add_argument("--speed", type=float, help="sim seconds per real second (10 = ten times faster)")
    p.add_argument("--seed", type=int, help="seed for every random choice")
    p.add_argument("--dispatch", choices=DISPATCH_MODES, help="who assigns scenario orders")
    p.add_argument("--duration-min", type=float, help="sim minutes to run")
    p.add_argument("--keep-running", action="store_true", help="never end: after the last order, drivers drive on until stopped")
    p.add_argument("--fast", action="store_true", help="do not wait for the next real second (only for a lockstep scenario)")
    p.add_argument("--backend", default=os.environ.get("BACKEND_URL", "http://localhost:8000"))
    p.add_argument("--dry-run", action="store_true", help="no network: print the messages as JSON lines")
    p.add_argument("--out", type=Path, help="with --dry-run: write the lines to this file instead of stdout")
    p.add_argument("--summary-file", type=Path, help="write the end-of-run summary as JSON to this file")
    return p


def resolve_scenario_path(path: Path) -> Path:
    # Also accept paths relative to the simulator folder, so it works from the repo root and inside Docker.
    return path if path.exists() else SIM_ROOT / path


def make_scenario(args: argparse.Namespace) -> Scenario:
    scenario = load(resolve_scenario_path(args.scenario))
    return scenario.with_overrides(drivers=args.drivers, speed=args.speed, seed=args.seed,
                                   dispatch=args.dispatch, duration_min=args.duration_min)


async def run(args: argparse.Namespace) -> dict:
    scenario = make_scenario(args)
    log(f"Loading road graph {graph_path()} ...")
    net = RoadNetwork.load()
    sink = open(args.out, "w", encoding="utf-8", newline="\n") if args.dry_run and args.out else nullcontext(sys.stdout)
    if args.keep_running and args.dry_run:
        raise ScenarioError("--keep-running needs a real backend: a dry run that never ends would fill the disk")
    if args.fast and not scenario.lockstep:
        raise ScenarioError("--fast needs a lockstep scenario: without it the backend could not keep up")
    with sink as out:
        backend: Backend = DryRunBackend(net, out) if args.dry_run else HttpBackend(args.backend)
        sim = Simulation(scenario, net, backend, pace=not (args.dry_run or args.fast), keep_running=args.keep_running)
        log(f"Scenario {scenario.name}: {scenario.driver_count} drivers, speed {scenario.speed:g}x, seed {scenario.seed}, "
            f"dispatch {scenario.dispatch}{', lockstep' if scenario.lockstep else ''}, {'until stopped' if args.keep_running else f'{sim.total_ticks} ticks'}")
        return await sim.run()


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        summary = asyncio.run(run(args))
    except ScenarioError as exc:
        log(f"Scenario error: {exc}")
        return 2
    except BackendError as exc:
        log(f"The backend refused the run: {exc}")
        return 1
    except RunReplaced:
        log("Stopped: another simulator run was started, and only one may run at a time.")
        return 0  # not a failure, so docker compose does not start this one again
    except OSError as exc:
        log(f"Cannot read a file: {exc}")
        return 2
    except KeyboardInterrupt:
        log("Stopped.")
        return 130
    brief = {k: v for k, v in summary.items() if k not in ("delivered", "orders_not_delivered", "decisions")}
    log("Finished: " + json.dumps(brief))
    if args.summary_file:
        args.summary_file.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return 0

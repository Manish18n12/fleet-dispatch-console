"""Same file + same seed = same output, byte for byte (CONTRACTS.md §6)."""
import io
import json
from pathlib import Path

from sim.scenario import load

from conftest import new_sim, run_dry

SCENARIOS = Path(__file__).resolve().parents[1] / "scenarios"


def dry_run_text(net, scenario) -> str:
    import asyncio
    sim, out = new_sim(net, scenario)
    asyncio.run(sim.run())
    return out.getvalue()


def small(name: str, **overrides):
    return load(SCENARIOS / f"{name}.json").with_overrides(drivers=8, duration_min=8, **overrides)


def test_same_seed_gives_identical_output(net):
    assert dry_run_text(net, small("normal_shift")) == dry_run_text(net, small("normal_shift"))


def test_different_seed_gives_different_output(net):
    assert dry_run_text(net, small("normal_shift", seed=1)) != dry_run_text(net, small("normal_shift", seed=2))


def test_seed_flag_overrides_the_file(net):
    from_file = dry_run_text(net, small("normal_shift"))
    assert json.loads(from_file.splitlines()[0])["body"]["seed"] == 42
    assert json.loads(dry_run_text(net, small("normal_shift", seed=5)).splitlines()[0])["body"]["seed"] == 5


def test_lockstep_dispatch_run_is_repeatable(net):
    scenario = load(SCENARIOS / "compare_40_orders.json").with_overrides(duration_min=40)
    assert dry_run_text(net, scenario) == dry_run_text(net, scenario)


def test_reset_is_the_first_line_and_names_ids_are_d_numbers(net):
    first = run_dry(net, small("normal_shift"))[0]
    assert (first["channel"], first["path"]) == ("rest", "/api/admin/reset")
    ids = [d["id"] for d in first["body"]["drivers"]]
    assert ids == [f"D{i:04d}" for i in range(1, 9)]

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
REGISTRY = Path(__file__).with_name("fault_points.json")
OUTSIDE_CORE = ("app/src-tauri/src/core_process.rs",)


def exists(test):
    path, _, name = test.partition("::")
    if not path.startswith("core/") and path not in OUTSIDE_CORE:
        return False
    source = ROOT / path
    pattern = rf"^\s*(?:async )?(?:def|fn) {re.escape(name.rpartition('::')[2])}\("
    return source.is_file() and re.search(pattern, source.read_text(encoding="utf-8"), re.M) is not None


def problems(registry):
    found = [entry["point"] for entry in registry["fault_points"]
             if not entry["end_state"].strip() or bool(entry.get("tests")) == bool(entry.get("open", "").strip())]
    found += [requirement for requirement, tests in registry["p0_requirements"].items()
              if not tests or not re.fullmatch(r"[A-Z]{2}-\d+", requirement)]
    named = [test for entry in registry["fault_points"] for test in entry.get("tests", [])]
    named += [test for tests in registry["p0_requirements"].values() for test in tests]
    return found + [test for test in dict.fromkeys(named) if not exists(test)]


def test_every_fault_point_and_p0_requirement_names_an_existing_test_or_why_it_has_none():
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    points = [entry["point"] for entry in registry["fault_points"]]
    assert len(points) == len(set(points))
    assert problems(registry) == []
    renamed = {**registry["fault_points"][0], "tests": [registry["fault_points"][0]["tests"][0] + "_renamed"]}
    mutated = {**registry, "fault_points": [renamed, {"point": "unexplained", "end_state": "Nothing is lost."}]}
    assert problems(mutated) == ["unexplained", renamed["tests"][0]]
    assert problems({**registry, "p0_requirements": {"TL-1": []}}) == ["TL-1"]

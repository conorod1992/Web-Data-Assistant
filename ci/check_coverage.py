"""Gate independent metrics using actual counts and write the Actions job summary."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

# Percentages are compared before rounding. Keep native form handling at 100%.
FLOORS = {
    "python": {"statements": 99.9, "branches": 99.75},
    "browser": {"statements": 100, "branches": 99.7, "functions": 100, "lines": 100},
}


def read_report(suite: str, folder: Path):
    if suite == "python":
        data = json.loads((folder / "coverage.json").read_text())
        if not data["meta"]["branch_coverage"]:
            raise ValueError("Python branch measurement is disabled")
        root = Path("custom_components/web_data_assistant")
        files = {Path(path).resolve(): result for path, result in data["files"].items()}
        expected = root.rglob("*.py")
        metrics = {}
        for label, totals in [
            ("Python", data["totals"]),
            ("config_flow.py", files[(root / "config_flow.py").resolve()]["summary"]),
        ]:
            for name, covered, total in [
                ("statements", "covered_lines", "num_statements"),
                ("branches", "covered_branches", "num_branches"),
            ]:
                floor = FLOORS[suite][name] if label == "Python" else 100
                metrics[f"{label} {name}"] = (totals[covered], totals[total], floor)
    else:
        data = json.loads((folder / "coverage-summary.json").read_text())
        files = {Path(path).resolve(): result for path, result in data.items() if path != "total"}
        expected = Path("frontend").rglob("*.js")
        metrics = {}
        for name, floor in FLOORS[suite].items():
            totals = data["total"][name]
            metrics[f"Frontend {name}"] = (totals["covered"], totals["total"], floor)
    missing = {path.resolve() for path in expected} - files.keys()
    if missing:
        raise ValueError(f"Unmeasured source files: {sorted(missing)}")
    return metrics


def check(suite: str) -> None:
    metrics = read_report(suite, Path("coverage", suite))
    table = ["| Coverage | Covered | Actual | Required |", "|:--|--:|--:|--:|"]
    failures = []
    for metric, (covered, total, minimum) in metrics.items():
        percent = 100 * covered / total if total else 0
        table.append(f"| {metric} | {covered}/{total} | {percent:.2f}% | {minimum}% |")
        if percent < minimum:
            failures.append(metric)
    report = "\n".join(table)
    print(report)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a", encoding="utf-8") as stream:
            print(report, file=stream)
    if failures:
        raise SystemExit("Coverage below minimum for " + ", ".join(failures))


if __name__ == "__main__":
    check(sys.argv[1])

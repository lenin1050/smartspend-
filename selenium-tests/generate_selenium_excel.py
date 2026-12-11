#!/usr/bin/env python3
"""Execute the Selenium/ML suite and create its Excel and Markdown reports."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "test-reporting"))
from xlsx_writer import write_xlsx  # noqa: E402


def main() -> int:
    report_dir = Path(__file__).resolve().parent / "reports"
    report_dir.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    result = subprocess.run(
        ["node", str(Path(__file__).resolve().parent / "tests" / "login-tests.js")],
        cwd=ROOT,
        text=True,
        capture_output=True,
        env=os.environ.copy(),
        timeout=120,
    )
    if result.returncode:
        print(result.stderr, file=sys.stderr)
        return result.returncode
    data = json.loads(result.stdout)
    duration_ms = int((time.monotonic() - started) * 1000)
    cases = data["results"]
    passed = sum(case["status"].startswith("Passed") for case in cases)
    failed = sum(case["status"] == "Failed" for case in cases)
    skipped = sum(case["status"].startswith("Skipped") for case in cases)
    pass_rate = (passed * 100 / len(cases)) if cases else 0

    summary = [
        ["Metric", "Value"],
        ["Total", len(cases)],
        ["Passed", passed],
        ["Failed", failed],
        ["Pass Rate", f"{pass_rate:.2f}%"],
        ["Execution Time (ms)", duration_ms],
        ["Skipped", skipped],
        ["Execution Mode", data["mode"]],
    ]
    headers = ["Test ID", "Module", "Scenario", "Preconditions", "Steps", "Expected Result", "Actual Result", "Status", "Duration ms"]
    rows = [headers] + [[
        case["id"], case["module"], case["scenario"], case["preconditions"], case["steps"],
        case["expected"], case["actual"], case["status"], case["durationMs"],
    ] for case in cases]
    workbook = report_dir / "selenium-test-report.xlsx"
    write_xlsx(workbook, [("Summary", summary), ("Test Cases", rows)])

    markdown = [
        "# SmartSpendAI Selenium Web E2E Report",
        "",
        f"- **Mode:** {data['mode']}",
        f"- **Total:** {len(cases)}",
        f"- **Passed:** {passed}",
        f"- **Failed:** {failed}",
        f"- **Skipped:** {skipped}",
        f"- **Pass rate:** {pass_rate:.2f}%",
        f"- **Execution time:** {duration_ms} ms",
        "",
        "| Test ID | Module | Scenario | Status | Duration (ms) |",
        "|---|---|---|---|---:|",
    ]
    markdown.extend(f"| {case['id']} | {case['module']} | {case['scenario']} | {case['status']} | {case['durationMs']} |" for case in cases)
    (report_dir / "selenium-test-report.md").write_text("\n".join(markdown) + "\n", encoding="utf-8")
    print(f"Generated {workbook} with {len(cases)} test cases ({passed} passed, {failed} failed, {skipped} skipped).")
    return 1 if failed or len(cases) == 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())

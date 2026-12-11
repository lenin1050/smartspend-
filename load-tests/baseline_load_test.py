#!/usr/bin/env python3
"""Concurrent HTTP baseline test for the locally served SmartSpendAI web app."""

from __future__ import annotations

import argparse
import math
import statistics
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

import sys

sys.path.insert(0, str(ROOT / "test-reporting"))
from xlsx_writer import write_xlsx  # noqa: E402


def percentile(values: list[float], value: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    position = max(0, math.ceil(value * len(ordered)) - 1)
    return ordered[position]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8081")
    parser.add_argument("--users", type=int, default=100)
    parser.add_argument("--duration-seconds", type=int, default=60)
    parser.add_argument("--timeout-seconds", type=float, default=8)
    args = parser.parse_args()
    if args.users < 1 or args.duration_seconds < 1:
        parser.error("--users and --duration-seconds must be positive.")

    base_url = args.base_url.rstrip("/")
    paths = ["/", "/sms", "/bills", "/coach"]
    started_at = time.monotonic()
    deadline = started_at + args.duration_seconds
    stop = threading.Event()
    results_lock = threading.Lock()
    latencies: list[float] = []
    endpoint_latencies: dict[str, list[float]] = defaultdict(list)
    endpoint_errors: dict[str, int] = defaultdict(int)
    second_counts: dict[int, list[float]] = defaultdict(list)
    total_errors = 0
    request_count = 0

    def worker(user_id: int) -> None:
        nonlocal total_errors, request_count
        request_index = user_id
        while not stop.is_set() and time.monotonic() < deadline:
            path = paths[request_index % len(paths)]
            request_index += args.users
            request_started = time.monotonic()
            status_error = False
            try:
                request = urllib.request.Request(
                    f"{base_url}{path}",
                    headers={"User-Agent": "SmartSpendAI-BaselineLoadTest/1.0", "Cache-Control": "no-cache"},
                )
                with urllib.request.urlopen(request, timeout=args.timeout_seconds) as response:
                    response.read(64 * 1024)
                    status_error = response.status < 200 or response.status >= 400
            except (urllib.error.URLError, TimeoutError, OSError):
                status_error = True
            elapsed_ms = (time.monotonic() - request_started) * 1000
            second = min(args.duration_seconds - 1, max(0, int(request_started - started_at)))
            with results_lock:
                request_count += 1
                latencies.append(elapsed_ms)
                endpoint_latencies[path].append(elapsed_ms)
                second_counts[second].append(elapsed_ms)
                if status_error:
                    total_errors += 1
                    endpoint_errors[path] += 1

    threads = [threading.Thread(target=worker, args=(user_id,), daemon=True) for user_id in range(args.users)]
    for thread in threads:
        thread.start()
    try:
        remaining = max(0, deadline - time.monotonic())
        time.sleep(remaining)
    except KeyboardInterrupt:
        stop.set()
    finally:
        stop.set()
        for thread in threads:
            thread.join(timeout=args.timeout_seconds + 1)

    elapsed_seconds = max(0.001, time.monotonic() - started_at)
    average_ms = statistics.fmean(latencies) if latencies else 0.0
    min_ms = min(latencies, default=0.0)
    max_ms = max(latencies, default=0.0)
    p95_ms = percentile(latencies, 0.95)
    error_rate = total_errors / request_count if request_count else 0.0
    rps = request_count / elapsed_seconds

    report_dir = Path(__file__).resolve().parent / "reports"
    workbook = report_dir / "load-test-report.xlsx"
    summary = [
        ["Metric", "Value"],
        ["Base URL", base_url],
        ["Virtual Users", args.users],
        ["Target Duration (seconds)", args.duration_seconds],
        ["Actual Duration (seconds)", round(elapsed_seconds, 3)],
        ["Total Requests", request_count],
        ["Requests Per Second (RPS)", round(rps, 3)],
        ["Errors", total_errors],
        ["Error Rate", f"{error_rate * 100:.3f}%"],
        ["Average Response Time (ms)", round(average_ms, 3)],
        ["Minimum Response Time (ms)", round(min_ms, 3)],
        ["Maximum Response Time (ms)", round(max_ms, 3)],
        ["P95 Response Time (ms)", round(p95_ms, 3)],
    ]
    timeseries = [["Second", "Requests", "RPS", "Average Latency (ms)", "P95 Latency (ms)"]]
    for second in range(args.duration_seconds):
        samples = second_counts.get(second, [])
        timeseries.append([second + 1, len(samples), len(samples), round(statistics.fmean(samples), 3) if samples else 0, round(percentile(samples, 0.95), 3)])
    endpoint_rows = [["Endpoint", "Requests", "Errors", "Error Rate", "Average Latency (ms)", "Min (ms)", "Max (ms)", "P95 (ms)"]]
    for endpoint, samples in sorted(endpoint_latencies.items()):
        failures = endpoint_errors.get(endpoint, 0)
        endpoint_rows.append([
            endpoint,
            len(samples),
            failures,
            f"{(failures / len(samples) * 100) if samples else 0:.3f}%",
            round(statistics.fmean(samples), 3) if samples else 0,
            round(min(samples), 3) if samples else 0,
            round(max(samples), 3) if samples else 0,
            round(percentile(samples, 0.95), 3),
        ])
    write_xlsx(workbook, [
        ("Summary Metrics", summary),
        ("Time-Series RPS & Latency", timeseries),
        ("Endpoint Breakdown", endpoint_rows),
    ])

    markdown = [
        "# SmartSpendAI Baseline Load Test",
        "",
        f"- **Target:** `{base_url}` (locally served web app; offline ML runs in-browser, not through an HTTP inference endpoint)",
        f"- **Virtual users:** {args.users}",
        f"- **Duration:** {elapsed_seconds:.2f} seconds",
        f"- **Total requests:** {request_count}",
        f"- **RPS:** {rps:.2f}",
        f"- **Error rate:** {error_rate * 100:.3f}%",
        f"- **Latency avg/min/max/P95:** {average_ms:.2f} / {min_ms:.2f} / {max_ms:.2f} / {p95_ms:.2f} ms",
        "",
        "## Endpoint breakdown",
        "",
        "| Endpoint | Requests | Errors | Average (ms) | P95 (ms) |",
        "|---|---:|---:|---:|---:|",
    ]
    markdown.extend(
        f"| {endpoint} | {len(samples)} | {endpoint_errors.get(endpoint, 0)} | {statistics.fmean(samples):.2f} | {percentile(samples, 0.95):.2f} |"
        for endpoint, samples in sorted(endpoint_latencies.items())
    )
    report_dir.mkdir(parents=True, exist_ok=True)
    (report_dir / "load-test-report.md").write_text("\n".join(markdown) + "\n", encoding="utf-8")
    print(f"Requests={request_count}; RPS={rps:.2f}; errors={total_errors}; avg={average_ms:.2f}ms; min={min_ms:.2f}ms; max={max_ms:.2f}ms; p95={p95_ms:.2f}ms")
    print(f"Report: {workbook}")
    return 0 if request_count and error_rate == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

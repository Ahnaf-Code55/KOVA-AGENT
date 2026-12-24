#!/usr/bin/env python3
"""Build/update the cost-per-task efficiency tracker from scoreboard run JSON.

Reads one or more `evals/scoreboard/runs/*.json` files produced by
`evals/run_scoreboard.py`, maps each task to a task type from
`evals/scoreboard/task-types.json`, and upserts one row per
(week_of, task_id, model_id) into `evals/scoreboard/cost-efficiency.csv`.

Columns: task type, model/tier, turns (OpenCode steps), duration, pass/fail,
token usage, actual CLI-reported cost, cost per task/pass/1k tokens.
Blocked-before-execution probes are skipped (they never ran a task).

Usage:
  python evals/cost_efficiency.py --run evals/scoreboard/runs/2026-12-24-weekly.json
  python evals/cost_efficiency.py --run a.json --run b.json --out evals/scoreboard/cost-efficiency.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_OUT = ROOT / "scoreboard" / "cost-efficiency.csv"
DEFAULT_TYPES = ROOT / "scoreboard" / "task-types.json"

COLUMNS = [
    "week_of",
    "run_date",
    "task_id",
    "task_name",
    "task_type",
    "model_family",
    "model_id",
    "tier",
    "turns",
    "duration_ms",
    "result",
    "tokens_in",
    "tokens_out",
    "tokens_cache_read",
    "tokens_cache_write",
    "tokens_total",
    "cost_usd",
    "cost_per_task_usd",
    "cost_per_pass_usd",
    "cost_per_1k_tokens_usd",
    "notes",
]

CATEGORY_ORDER = ["small_edit", "bug_fix", "multi_file_refactor", "review"]


def infer_tier(model_id: str, cost_usd: float) -> str:
    if model_id.startswith("opencode/") or model_id.endswith(":free"):
        return "free"
    return "free" if cost_usd == 0 else "paid"


def resolve_task_type(task_id: str, mapping: dict) -> str:
    return (mapping.get("tasks") or {}).get(task_id, "uncategorized")


def row_from_result(data: dict, result: dict, task_types: dict) -> dict:
    task_id = result["taskId"]
    passed = bool(result.get("passed"))
    cost = float(result.get("costUsd") or 0.0)
    total_tokens = int(result.get("totalTokens") or 0)
    notes = []
    if not passed:
        if result.get("timedOut"):
            notes.append("timeout")
        else:
            notes.append("failed checks")
    if result.get("overTokenTarget") or (result.get("tokenTarget") and total_tokens > int(result["tokenTarget"]["maxTotalTokens"])):
        notes.append("over initial token target")
    if result.get("cacheHitPct") is not None:
        notes.append(f"cache hit {result['cacheHitPct']:.1f}%")
    if result.get("tokensSavedPct") is not None:
        notes.append(f"tokens saved {result['tokensSavedPct']:+.1f}% vs reference")
    return {
        "week_of": data.get("weekOf", ""),
        "run_date": data.get("runDate", ""),
        "task_id": task_id,
        "task_name": result.get("taskTitle") or task_id,
        "task_type": resolve_task_type(task_id, task_types),
        "model_family": result.get("family", ""),
        "model_id": result.get("modelId", ""),
        "tier": infer_tier(result.get("modelId", ""), cost),
        "turns": result.get("steps", ""),
        "duration_ms": result.get("durationMs", ""),
        "result": "pass" if passed else "fail",
        "tokens_in": result.get("inputTokens", 0),
        "tokens_out": result.get("outputTokens", 0),
        "tokens_cache_read": result.get("cacheReadTokens", 0),
        "tokens_cache_write": result.get("cacheWriteTokens", 0),
        "tokens_total": total_tokens,
        "cost_usd": f"{cost:.6f}",
        "cost_per_task_usd": f"{cost:.6f}",
        "cost_per_pass_usd": f"{cost:.6f}" if passed else "",
        "cost_per_1k_tokens_usd": f"{(cost / total_tokens * 1000.0):.6f}" if total_tokens else "",
        "notes": "; ".join(notes),
    }


def load_existing(path: Path) -> dict[tuple[str, str, str], dict]:
    rows: dict[tuple[str, str, str], dict] = {}
    if not path.exists():
        return rows
    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            key = (row.get("week_of", ""), row.get("task_id", ""), row.get("model_id", ""))
            rows[key] = {col: row.get(col, "") for col in COLUMNS}
    return rows


def write_csv(path: Path, rows: dict[tuple[str, str, str], dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(
        rows.values(),
        key=lambda r: (
            r["week_of"],
            CATEGORY_ORDER.index(r["task_type"]) if r["task_type"] in CATEGORY_ORDER else 99,
            r["task_id"],
            r["model_id"],
        ),
    )
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(ordered)


def print_summary(rows: dict[tuple[str, str, str], dict], week: str) -> None:
    selected = [r for r in rows.values() if r["week_of"] == week]
    if not selected:
        return
    print(f"\nWeekly cost-per-task efficiency summary — week of {week}\n")
    print("| Task type | Model | Tier | Passed | Pass rate | Turns | Avg duration | Total tokens | Cost USD | Cost / pass USD |")
    print("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
    groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for r in selected:
        groups[(r["task_type"], r["model_id"])].append(r)
    for (task_type, model_id), items in sorted(groups.items(), key=lambda kv: (CATEGORY_ORDER.index(kv[0][0]) if kv[0][0] in CATEGORY_ORDER else 99, kv[0][1])):
        n = len(items)
        passed = sum(1 for r in items if r["result"] == "pass")
        turns = sum(int(r["turns"] or 0) for r in items)
        duration = sum(int(r["duration_ms"] or 0) for r in items)
        tokens = sum(int(r["tokens_total"] or 0) for r in items)
        cost = sum(float(r["cost_usd"] or 0) for r in items)
        cost_per_pass = f"${cost / passed:.6f}" if passed else "—"
        print(f"| `{task_type}` | `{model_id}` | {items[0]['tier']} | {passed}/{n} | {passed / n * 100:.1f}% | {turns} | {duration / n / 1000:.1f}s | {tokens:,} | ${cost:.4f} | {cost_per_pass} |")
    print("\nBest value per category (pass rate first, then lower tokens/duration; free tiers win ties at $0):")
    by_category: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    for r in selected:
        by_category[r["task_type"]][r["model_id"]].append(r)
    for category in CATEGORY_ORDER + [c for c in by_category if c not in CATEGORY_ORDER]:
        models = by_category.get(category)
        if not models:
            print(f"- `{category}`: no real samples yet — add runs with this task type.")
            continue
        ranked = []
        for model_id, items in models.items():
            passed = sum(1 for r in items if r["result"] == "pass")
            ranked.append((
                -passed / len(items),
                sum(int(r["tokens_total"] or 0) for r in items),
                sum(int(r["duration_ms"] or 0) for r in items),
                model_id,
                passed,
                len(items),
            ))
        ranked.sort()
        best = ranked[0]
        print(f"- `{category}`: best value = `{best[3]}` ({best[4]}/{best[5]} passed, {best[1]:,} tokens, {best[2] / best[5] / 1000:.1f}s avg)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run", action="append", required=True, help="scoreboard run JSON (repeatable)")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="cost-efficiency CSV to create/update")
    parser.add_argument("--task-types", default=str(DEFAULT_TYPES), help="task type mapping JSON")
    parser.add_argument("--no-write", action="store_true", help="print rows/summary without writing CSV")
    args = parser.parse_args()

    out_path = Path(args.out)
    if not out_path.is_absolute():
        out_path = ROOT.parent / out_path
    task_types = json.loads(Path(args.task_types).read_text(encoding="utf-8"))
    rows = load_existing(out_path)
    weeks = []
    added = 0
    for run_file in args.run:
        data = json.loads(Path(run_file).read_text(encoding="utf-8"))
        if data.get("weekOf") not in weeks:
            weeks.append(data.get("weekOf"))
        for result in data.get("results", []):
            if result.get("status") == "blocked":
                continue
            row = row_from_result(data, result, task_types)
            rows[(row["week_of"], row["task_id"], row["model_id"])] = row
            added += 1
    if not args.no_write:
        write_csv(out_path, rows)
    print(f"processed {added} completed task run(s) from {len(args.run)} file(s); CSV rows: {len(rows)}")
    for week in weeks:
        print_summary(rows, week)
    if not args.no_write:
        print(f"\nwrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

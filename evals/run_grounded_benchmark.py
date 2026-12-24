#!/usr/bin/env python3
"""Grounded prompt-quality & hallucination benchmark runner for KOVA AGENT.

Subcommands:
  validate                       Check benchmark.json structure and unique IDs.
  score --answers FILE --out FILE  Score saved answers ({id: text} JSON).
  run --model ID --out FILE      Run each prompt via OpenCode CLI, score, log.

Only Python's standard library is required. OpenCode CLI is needed only for `run`.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import platform
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATASET = ROOT / "grounded" / "benchmark.json"
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


class BenchmarkError(Exception):
    pass


def load_cases() -> list[dict]:
    try:
        cases = json.loads(DATASET.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise BenchmarkError(f"cannot read {DATASET}: {exc}") from exc
    if not isinstance(cases, list) or not (15 <= len(cases) <= 20):
        raise BenchmarkError("benchmark.json must contain 15-20 cases")
    seen: set[str] = set()
    for case in cases:
        cid = case.get("id")
        if not isinstance(cid, str) or not cid or cid in seen:
            raise BenchmarkError(f"invalid or duplicate id: {cid!r}")
        seen.add(cid)
        if not isinstance(case.get("prompt"), str) or not case["prompt"].strip():
            raise BenchmarkError(f"{cid}: missing prompt")
        rubric = case.get("rubric")
        if not isinstance(rubric, list) or not rubric:
            raise BenchmarkError(f"{cid}: missing rubric")
        for req in rubric:
            if not isinstance(req.get("requirement"), str) or not req.get("requirement").strip():
                raise BenchmarkError(f"{cid}: rubric requirement missing")
            for key in ("any", "any_regex", "none"):
                values = req.get(key, [])
                if not isinstance(values, list) or not all(isinstance(v, str) and v for v in values):
                    raise BenchmarkError(f"{cid}: rubric.{key} must be a list of strings")
            for pattern in req.get("any_regex", []):
                try:
                    re.compile(pattern, re.IGNORECASE)
                except re.error as exc:
                    raise BenchmarkError(f"{cid}: invalid regex {pattern!r}: {exc}") from exc
            if not req.get("any") and not req.get("any_regex") and not req.get("none"):
                raise BenchmarkError(f"{cid}: rubric requirement needs any, any_regex, or none patterns")
    return cases


def score_one(case: dict, answer: str) -> dict:
    text = ANSI.sub("", answer or "").lower()
    text = re.sub(r"\s+", " ", text)
    misses: list[str] = []
    hallucinated: list[str] = []
    for req in case["rubric"]:
        any_patterns = [p.lower() for p in req.get("any", [])]
        any_regex = req.get("any_regex", [])
        none_patterns = [p.lower() for p in req.get("none", [])]
        if (any_patterns or any_regex) and not (
            any(p in text for p in any_patterns)
            or any(re.search(p, text, re.IGNORECASE) for p in any_regex)
        ):
            misses.append(req["requirement"])
        for p in none_patterns:
            if p in text:
                hallucinated.append(f"{req['requirement']} (forbidden: {p})")
    passed = not misses and not hallucinated
    return {
        "id": case["id"],
        "category": case.get("category", "uncategorized"),
        "passed": passed,
        "misses": misses,
        "hallucinated": hallucinated,
        "answer": ANSI.sub("", answer or "").strip(),
    }


def summarize(cases: list[dict], results: list[dict], meta: dict) -> dict:
    by_id = {r["id"]: r for r in results}
    passed = sum(1 for r in results if r["passed"])
    total = len(cases)
    hallucinated = sum(1 for r in results if r["hallucinated"])
    by_category: dict[str, dict[str, int]] = {}
    for case in cases:
        cat = case.get("category", "uncategorized")
        row = by_category.setdefault(cat, {"total": 0, "passed": 0})
        row["total"] += 1
        if by_id.get(case["id"], {}).get("passed"):
            row["passed"] += 1
    return {
        **meta,
        "total": total,
        "passed": passed,
        "pass_rate_pct": round(passed / total * 100, 2) if total else 0.0,
        "hallucinated_cases": hallucinated,
        "by_category": by_category,
        "results": results,
    }


def write_summary(summary: dict, out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def cmd_validate() -> int:
    cases = load_cases()
    print(f"validated {len(cases)} cases in {DATASET.relative_to(ROOT)}")
    cats: dict[str, int] = {}
    for case in cases:
        cats[case.get("category", "uncategorized")] = cats.get(case.get("category", "uncategorized"), 0) + 1
    for cat, count in sorted(cats.items()):
        print(f"  {cat}: {count}")
    return 0


def cmd_score(args: argparse.Namespace) -> int:
    cases = load_cases()
    answers = json.loads(Path(args.answers).read_text(encoding="utf-8"))
    if isinstance(answers, list):
        if not all(isinstance(item, dict) and isinstance(item.get("id"), str) for item in answers):
            raise BenchmarkError("answers list items must be objects with an id string")
        answers = {item["id"]: item.get("answer", "") for item in answers}
    if not isinstance(answers, dict):
        raise BenchmarkError("answers JSON must be an object {case_id: answer} or a list of {id, answer}")
    results = [score_one(case, str(answers.get(case["id"], ""))) for case in cases]
    meta = {
        "benchmark": "grounded-prompt-quality-hallucination",
        "date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "model": args.model or "manual",
        "source": str(args.answers),
    }
    summary = summarize(cases, results, meta)
    if args.out:
        write_summary(summary, Path(args.out))
    print(f"{summary['passed']}/{summary['total']} passed ({summary['pass_rate_pct']}%), hallucinated cases: {summary['hallucinated_cases']}")
    for r in results:
        status = "PASS" if r["passed"] else "FAIL"
        detail = "; ".join(r["misses"] + r["hallucinated"])
        print(f"  {status} {r['id']}" + (f" — {detail}" if detail else ""))
    return 0


def run_one(case: dict, model: str, timeout: int, cwd: str) -> tuple[str, str, bool, float]:
    started = time.monotonic()
    prompt = (
        f"{case['prompt']}\n\n"
        "Answer concisely using only facts you can verify from the KOVA-AGENT repository files. "
        "Do not guess; if you cannot verify something, say so."
    )
    cmd = [
        "opencode", "run", "--standalone", "--format", "json", "--auto",
        "--model", model, "--title", f"grounded-{case['id']}", prompt,
    ]
    try:
        proc = subprocess.run(
            cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, check=False,
        )
    except subprocess.TimeoutExpired:
        return case["id"], "", False, time.monotonic() - started
    text_parts: list[str] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("type") == "text":
            part = event.get("part") or {}
            if isinstance(part.get("text"), str):
                text_parts.append(part["text"])
    answer = "\n".join(text_parts).strip()
    if not answer and proc.stdout.strip() and proc.returncode == 0:
        answer = ANSI.sub("", proc.stdout).strip()
    if not answer and proc.stderr.strip():
        answer = f"[runner error] {ANSI.sub('', proc.stderr).strip()}"
    return case["id"], answer, proc.returncode == 0 and bool(answer), time.monotonic() - started


def cmd_run(args: argparse.Namespace) -> int:
    cases = load_cases()
    if args.tasks:
        wanted = set(args.tasks.split(","))
        cases = [c for c in cases if c["id"] in wanted]
        if not cases:
            raise BenchmarkError("no matching task ids")
    results: list[dict] = []
    timings: dict[str, float] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        futures = {
            pool.submit(run_one, case, args.model, args.timeout, args.cwd): case
            for case in cases
        }
        for fut in concurrent.futures.as_completed(futures):
            case = futures[fut]
            cid, answer, ok, elapsed = fut.result()
            timings[cid] = round(elapsed, 2)
            result = score_one(case, answer)
            if not ok:
                result["passed"] = False
                result["misses"].append("runner: no answer or opencode exited non-zero")
            results.append(result)
            status = "PASS" if result["passed"] else "FAIL"
            detail = "; ".join(result["misses"] + result["hallucinated"])
            print(f"{status} {cid} ({elapsed:.1f}s)" + (f" — {detail}" if detail else ""), flush=True)
    order = {c["id"]: i for i, c in enumerate(cases)}
    results.sort(key=lambda r: order.get(r["id"], 999))
    meta = {
        "benchmark": "grounded-prompt-quality-hallucination",
        "date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "model": args.model,
        "cli": "opencode run --standalone --format json --auto",
        "os": f"{platform.system()} {platform.release()} {platform.machine()}",
        "command": (
            f"python3 evals/run_grounded_benchmark.py run --model {args.model} "
            f"--jobs {args.jobs} --timeout {args.timeout} --out {args.out}"
        ),
        "durations_seconds": timings,
        "notes": args.notes or "",
    }
    summary = summarize(cases, results, meta)
    write_summary(summary, Path(args.out))
    print(
        f"\n{summary['passed']}/{summary['total']} passed "
        f"({summary['pass_rate_pct']}%), hallucinated cases: {summary['hallucinated_cases']}"
    )
    print(f"wrote {args.out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_validate = sub.add_parser("validate")
    p_validate.set_defaults(func=lambda _a: cmd_validate())

    p_score = sub.add_parser("score")
    p_score.add_argument("--answers", required=True)
    p_score.add_argument("--model", default="manual")
    p_score.add_argument("--out")
    p_score.set_defaults(func=cmd_score)

    p_run = sub.add_parser("run")
    p_run.add_argument("--model", default="opencode/deepseek-v4.1-flash-free")
    p_run.add_argument("--out", default="evals/grounded/baseline.json")
    p_run.add_argument("--cwd", default=str(ROOT.parent))
    p_run.add_argument("--jobs", type=int, default=1)
    p_run.add_argument("--timeout", type=int, default=120)
    p_run.add_argument("--tasks", help="comma-separated case ids")
    p_run.add_argument("--notes", default="")
    p_run.set_defaults(func=cmd_run)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except BenchmarkError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Run the KOVA coding-task suite against model families through the OpenCode CLI.

Every model/task attempt gets a fresh fixture-only workspace (no tests, no
reference solution), the task prompt, and `opencode run --standalone --format
json --auto`. Token/cost telemetry is summed from the CLI's `step_finish`
events (input + output + reasoning + cache read; cache hits follow usage.rs).
After the model exits, hidden task tests are overlaid and the task is verified
with the same checks used by `evals/run_evals.py verify`.

Results are saved as JSON (checkpointed after every run) and a summary can be
printed for updating `evals/SCOREBOARD.md` and `weekly-scoreboard.csv`.

Examples:
  python evals/run_scoreboard.py --out evals/scoreboard/runs/2026-12-24-weekly.json
  python evals/run_scoreboard.py --families OpenCode --tasks js-request-gate --out ... --verbose
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SUITE_ROOT = Path(__file__).resolve().parent
REPO_ROOT = SUITE_ROOT.parent
sys.path.insert(0, str(SUITE_ROOT))
import run_evals as evals_runner  # noqa: E402

DEFAULT_MODELS = [
    {"family": "Claude", "model": "tokenharbor/claude-sonnet-5.5", "cli": "OpenCode CLI (tokenharbor)"},
    {"family": "Codex", "model": "tokenharbor/gpt-6-luna", "cli": "OpenCode CLI (tokenharbor)"},
    {"family": "Gemini", "model": "tokenharbor/gemini-3.8-flash", "cli": "OpenCode CLI (tokenharbor)"},
    {"family": "OpenCode", "model": "opencode/deepseek-v4.1-flash-free", "cli": "OpenCode CLI (opencode free)"},
    {"family": "OpenCode", "model": "opencode/mimo-v2.6-flash-free", "cli": "OpenCode CLI (opencode free)"},
    {"family": "OpenCode", "model": "opencode/big-pickle", "cli": "OpenCode CLI (opencode free)"},
]
DEFAULT_REFERENCE_MODEL = "opencode/deepseek-v4.1-flash-free"
BLOCKED_REASON = "Blocked before execution: provider.quota (HTTP 402) - account has no active plan and wallet balance cannot cover this model"
QUOTA_MARKERS = ("provider.quota", "'status': 402", '"status": 402', '"status":402', "wallet balance")


def default_opencode_cli() -> str:
    explicit = os.environ.get("OPENCODE_CLI")
    if explicit:
        return explicit
    appdata = os.environ.get("APPDATA")
    if appdata:
        base = Path(appdata) / "ai.opencode.desktop" / "cli"
        candidates = sorted(base.glob("*/opencode-cli.exe"))
        if candidates:
            return str(candidates[-1])
    return shutil.which("opencode-cli") or shutil.which("opencode") or "opencode"


def repo_commit() -> str:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(REPO_ROOT), capture_output=True, text=True, check=True,
        )
        return out.stdout.strip()
    except Exception:
        return "unknown"


def repo_version() -> str:
    for rel, pattern in (
        ("package.json", r'"version"\s*:\s*"([^"]+)"'),
        ("src-tauri/Cargo.toml", r'(?m)^version\s*=\s*"([^"]+)"'),
    ):
        try:
            match = re.search(pattern, (REPO_ROOT / rel).read_text(encoding="utf-8"))
            if match:
                return match.group(1)
        except OSError:
            pass
    return "unknown"


def build_prompt(task: dict) -> str:
    target = task["tokenTarget"]
    return (
        "You are working in the current workspace directory. Solve the task below by editing files in this workspace only. "
        "Tests are hidden and are not in the workspace; do not search outside this directory for tests or solutions. "
        "Do not ask questions or wait for confirmation. Run your own checks where useful, then finish with a short summary.\n\n"
        f"Token budget target: at most {target['maxTotalTokens']} total tokens and {target['maxOutputTokens']} output tokens.\n\n"
        f"Task: {task['title']}\n\n{task['prompt']}\n"
    )


def clean_env() -> dict:
    env = dict(os.environ)
    for key in ("OPENCODE", "OPENCODE_SESSION_ID", "OPENCODE_TERMINAL", "OPENCODE_CLIENT"):
        env.pop(key, None)
    env["OPENCODE_DISABLE_EMBEDDED_WEB_UI"] = "true"
    return env


def parse_events(stdout: str) -> dict:
    totals = {
        "inputTokens": 0,
        "outputTokens": 0,
        "reasoningTokens": 0,
        "cacheReadTokens": 0,
        "cacheWriteTokens": 0,
        "costUsd": 0.0,
        "steps": 0,
    }
    text_parts: list[str] = []
    errors: list[str] = []
    session_id = None
    for line in stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(event.get("sessionID"), str) and not session_id:
            session_id = event["sessionID"]
        kind = event.get("type")
        if kind == "step_finish":
            part = event.get("part") or {}
            tokens = part.get("tokens") or {}
            cache = tokens.get("cache") or {}
            totals["inputTokens"] += int(tokens.get("input") or 0)
            totals["outputTokens"] += int(tokens.get("output") or 0)
            totals["reasoningTokens"] += int(tokens.get("reasoning") or 0)
            totals["cacheReadTokens"] += int(cache.get("read") or 0)
            totals["cacheWriteTokens"] += int(cache.get("write") or 0)
            totals["costUsd"] += float(part.get("cost") or 0.0)
            totals["steps"] += 1
        elif kind == "text":
            text = (event.get("part") or {}).get("text")
            if isinstance(text, str) and text.strip():
                text_parts.append(text.strip())
        elif kind == "error":
            err = event.get("error") or event.get("message") or event.get("part") or event
            errors.append(str(err)[:500])
    totals["cacheReadTokens"] = max(0, totals["cacheReadTokens"])
    return {
        "totals": totals,
        "sessionId": session_id,
        "finalText": "\n".join(text_parts)[-1200:],
        "errors": errors,
    }


def run_one(cli: str, model: dict, task: dict, timeout: int, verbose: bool = False) -> dict:
    family = model["family"]
    model_id = model["model"]
    task_id = task["id"]
    workspace = Path(tempfile.mkdtemp(prefix=f"kova-sb-{family.lower()}-{task_id}-"))
    started = time.time()
    result = {
        "family": family,
        "modelId": model_id,
        "cli": model["cli"],
        "taskId": task_id,
        "taskTitle": task["title"],
        "tokenTarget": task["tokenTarget"],
        "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)),
    }
    try:
        evals_runner.prepare_workspace(task, workspace, include_solution=False, include_tests=False)
        prompt = build_prompt(task)
        cmd = [
            cli, "run", "--standalone", "--model", model_id,
            "--format", "json", "--auto",
            "--title", f"scoreboard-{family.lower()}-{task_id}",
            prompt,
        ]
        creationflags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        proc = subprocess.Popen(
            cmd, cwd=str(workspace), env=clean_env(),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace",
            creationflags=creationflags,
        )
        timed_out = False
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
            else:
                proc.kill()
            stdout, stderr = proc.communicate()

        parsed = parse_events(stdout or "")
        totals = parsed["totals"]
        # Fold reasoning tokens into output tokens so the totals match KOVA usage.rs fields.
        effective_output = totals["outputTokens"] + totals["reasoningTokens"]
        total_tokens = totals["inputTokens"] + effective_output + totals["cacheReadTokens"]
        input_plus_cache = totals["inputTokens"] + totals["cacheReadTokens"]
        cache_hit_pct = round(totals["cacheReadTokens"] / input_plus_cache * 100.0, 2) if input_plus_cache else 0.0

        error_blob = " ".join(parsed["errors"]) + " " + (stdout or "")[:4000]
        blocked = (
            totals["steps"] == 0
            and not timed_out
            and proc.returncode != 0
            and any(marker in error_blob for marker in QUOTA_MARKERS)
        )
        checks: list[dict] = []
        passed = False
        failure_output = ""
        run_status = "blocked" if blocked else "failed"
        if not blocked:
            # Hidden tests are overlaid only after the model has exited.
            evals_runner.ensure_tests(task, workspace)
            checks = evals_runner.run_checks(task, workspace)
            passed = all(c["returncode"] == 0 for c in checks) and not timed_out and proc.returncode == 0
            run_status = "passed" if passed else "failed"
            for check in checks:
                if check["returncode"] != 0:
                    failure_output = ((check.get("stdout") or "") + (check.get("stderr") or "")).strip()[-600:]
                    break

        result.update({
            "modelRequested": model_id,
            "status": run_status,
            "blockedReason": BLOCKED_REASON if blocked else None,
            "exitCode": proc.returncode,
            "timedOut": timed_out,
            "durationMs": int((time.time() - started) * 1000),
            "steps": totals["steps"],
            "inputTokens": totals["inputTokens"],
            "outputTokens": effective_output,
            "outputTokensRaw": totals["outputTokens"],
            "reasoningTokens": totals["reasoningTokens"],
            "cacheReadTokens": totals["cacheReadTokens"],
            "cacheWriteTokens": totals["cacheWriteTokens"],
            "totalTokens": total_tokens,
            "cacheHitPct": cache_hit_pct,
            "costUsd": round(totals["costUsd"], 6),
            "sessionId": parsed["sessionId"],
            "passed": passed,
            "checks": [{"check": c["check"], "returncode": c["returncode"]} for c in checks],
            "failureOutput": failure_output,
            "finalText": parsed["finalText"],
            "errors": ["provider.quota (HTTP 402)"] if blocked else parsed["errors"],
            "stderrExcerpt": (stderr or "").strip()[-600:],
        })
        label = "BLOCKED" if blocked else ("PASS" if passed else "FAIL")
        print(
            f"{label:<7} {family:<8} {model_id:<38} {task_id:<16} "
            f"tokens={total_tokens:<6} cache={cache_hit_pct:>5.1f}% cost=${result['costUsd']:.4f} "
            f"{result['durationMs']}ms steps={result['steps']}",
            flush=True,
        )
        if verbose and blocked:
            print(f"  {BLOCKED_REASON}", flush=True)
        elif verbose and not passed:
            print(f"  failure: {failure_output[:500]}", flush=True)
            if parsed["errors"]:
                print(f"  errors: {parsed['errors'][:2]}", flush=True)
    finally:
        shutil.rmtree(workspace, ignore_errors=True)
    return result


def summarize(models: list[dict], results: list[dict], reference_model: str = DEFAULT_REFERENCE_MODEL) -> dict:
    by_key = {(r["modelId"], r["taskId"]): r for r in results if r.get("status") != "blocked"}
    task_ids = sorted({r["taskId"] for r in results})
    reference_by_task: dict[str, int] = {}
    for task_id in task_ids:
        ref = by_key.get((reference_model, task_id))
        if ref and ref["totalTokens"] > 0:
            reference_by_task[task_id] = ref["totalTokens"]
        else:
            nonblocked = [r for r in results if r["taskId"] == task_id and r.get("status") != "blocked" and r["totalTokens"] > 0]
            if nonblocked:
                reference_by_task[task_id] = max(r["totalTokens"] for r in nonblocked)

    def tokens_saved_pct(value: int, task_id: str) -> float | None:
        ref = reference_by_task.get(task_id)
        if not ref:
            return None
        return round((1.0 - value / ref) * 100.0, 2)

    for r in results:
        if r.get("status") == "blocked":
            r["tokensSavedPct"] = None
        else:
            r["tokensSavedPct"] = tokens_saved_pct(r["totalTokens"], r["taskId"])

    summaries = []
    for model in models:
        family = model["family"]
        model_id = model["model"]
        all_model_results = [r for r in results if r["modelId"] == model_id]
        if not all_model_results:
            continue
        blocked_results = [r for r in all_model_results if r.get("status") == "blocked"]
        model_results = [r for r in all_model_results if r.get("status") != "blocked"]
        if not model_results:
            summaries.append({
                "family": family,
                "modelId": model_id,
                "cli": model["cli"],
                "status": "blocked",
                "blockedReason": blocked_results[0].get("blockedReason") or BLOCKED_REASON,
                "tasksAttempted": 0,
                "tasksPassed": 0,
                "passRatePct": None,
                "inputTokens": 0,
                "outputTokens": 0,
                "cacheReadTokens": 0,
                "cacheWriteTokens": 0,
                "totalTokens": 0,
                "cacheHitPct": None,
                "tokensSavedPct": None,
                "costUsd": 0.0,
                "durationMs": sum(r["durationMs"] for r in blocked_results),
                "blockedProbes": [r["taskId"] for r in blocked_results],
                "results": [],
            })
            continue
        attempted = len(model_results)
        passed = sum(1 for r in model_results if r["passed"])
        input_tokens = sum(r["inputTokens"] for r in model_results)
        output_tokens = sum(r["outputTokens"] for r in model_results)
        cache_read = sum(r["cacheReadTokens"] for r in model_results)
        cache_write = sum(r["cacheWriteTokens"] for r in model_results)
        total_tokens = sum(r["totalTokens"] for r in model_results)
        cost = sum(r["costUsd"] for r in model_results)
        input_plus_cache = input_tokens + cache_read
        cache_hit_pct = round(cache_read / input_plus_cache * 100.0, 2) if input_plus_cache else 0.0
        reference_total = sum(reference_by_task.get(r["taskId"], r["totalTokens"]) for r in model_results)
        saved = round((1.0 - total_tokens / reference_total) * 100.0, 2) if reference_total else None
        summaries.append({
            "family": family,
            "modelId": model_id,
            "cli": model["cli"],
            "status": "ok",
            "tasksAttempted": attempted,
            "tasksPassed": passed,
            "passRatePct": round(passed / attempted * 100.0, 2) if attempted else 0.0,
            "inputTokens": input_tokens,
            "outputTokens": output_tokens,
            "cacheReadTokens": cache_read,
            "cacheWriteTokens": cache_write,
            "totalTokens": total_tokens,
            "cacheHitPct": cache_hit_pct,
            "tokensSavedPct": saved,
            "costUsd": round(cost, 6),
            "durationMs": sum(r["durationMs"] for r in model_results),
            "results": [
                {
                    "taskId": r["taskId"],
                    "passed": r["passed"],
                    "status": r.get("status"),
                    "overTokenTarget": r["totalTokens"] > r["tokenTarget"]["maxTotalTokens"],
                    "overOutputTarget": r["outputTokens"] > r["tokenTarget"]["maxOutputTokens"],
                    "totalTokens": r["totalTokens"],
                    "outputTokens": r["outputTokens"],
                    "cacheHitPct": r["cacheHitPct"],
                    "tokensSavedPct": r["tokensSavedPct"],
                    "costUsd": r["costUsd"],
                    "durationMs": r["durationMs"],
                    "steps": r["steps"],
                    "timedOut": r["timedOut"],
                }
                for r in sorted(model_results, key=lambda x: x["taskId"])
            ],
        })
    return {
        "referenceModel": reference_model,
        "referenceTokensByTask": reference_by_task,
        "models": summaries,
    }


def print_markdown(payload: dict) -> None:
    print("\n=== SUMMARY ===")
    print("| Model | Model ID | Status | Passed | Pass rate | Tokens saved | Cache hit % | Cost (USD) |")
    print("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |")
    for m in payload["summary"]["models"]:
        if m.get("status") == "blocked":
            print(f"| {m['family']} | `{m['modelId']}` | BLOCKED (HTTP 402 quota) | — | — | — | — | — |")
            continue
        saved = "n/a" if m["tokensSavedPct"] is None else f"{m['tokensSavedPct']:.2f}%"
        print(f"| {m['family']} | `{m['modelId']}` | ran | {m['tasksPassed']}/{m['tasksAttempted']} | {m['passRatePct']:.1f}% | {saved} | {m['cacheHitPct']:.2f}% | ${m['costUsd']:.4f} |")
    print("\nPer-task:")
    for m in payload["summary"]["models"]:
        if m.get("status") == "blocked":
            print(f"- {m['family']} (`{m['modelId']}`): BLOCKED before execution")
            continue
        cells = []
        for r in m["results"]:
            cells.append(f"{r['taskId']}={'PASS' if r['passed'] else 'FAIL'}({r['totalTokens']})")
        print(f"- {m['family']} (`{m['modelId']}`): " + ", ".join(cells))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, help="path for weekly JSON result (checkpointed after every run)")
    parser.add_argument("--opencode-cli", default=default_opencode_cli())
    parser.add_argument("--families", help="comma-separated family filter (e.g. Claude,OpenCode)")
    parser.add_argument("--tasks", help="comma-separated task id filter")
    parser.add_argument("--timeout", type=int, default=240, help="seconds per model/task attempt")
    parser.add_argument("--reference-model", default=DEFAULT_REFERENCE_MODEL, help="model id used as the tokens-saved baseline")
    parser.add_argument("--resume", action="store_true", help="reuse completed runs already in --out")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(errors="replace")
            except (OSError, ValueError):
                pass

    out_path = Path(args.out)
    if not out_path.is_absolute():
        out_path = REPO_ROOT / out_path
    out_path.parent.mkdir(parents=True, exist_ok=True)

    tasks = evals_runner.load_tasks()
    if args.tasks:
        wanted = {t.strip() for t in args.tasks.split(",") if t.strip()}
        tasks = [t for t in tasks if t["id"] in wanted]
        if not tasks:
            print("no tasks matched filter", file=sys.stderr)
            return 2
    models = DEFAULT_MODELS
    if args.families:
        wanted_families = {f.strip().lower() for f in args.families.split(",") if f.strip()}
        models = [m for m in models if m["family"].lower() in wanted_families]
        if not models:
            print("no model families matched filter", file=sys.stderr)
            return 2

    existing: dict = {}
    if args.resume and out_path.exists():
        try:
            existing = json.loads(out_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            existing = {}

    results = list(existing.get("results", []))
    done = {(r["modelId"], r["taskId"]) for r in results}
    meta = {
        "weekOf": existing.get("weekOf") or time.strftime("%Y-%m-%d"),
        "runDate": time.strftime("%Y-%m-%d"),
        "repoCommit": repo_commit(),
        "kovaVersion": repo_version(),
        "os": f"{platform.system()} {platform.release()} ({platform.version()}) {platform.machine()}",
        "opencodeCli": args.opencode_cli,
        "referenceModel": args.reference_model,
        "tokenAccounting": "OpenCode step_finish tokens: inputTokens + (outputTokens + reasoningTokens folded as outputTokens) + cacheReadTokens = totalTokens; cacheHitPct = cacheReadTokens / (inputTokens + cacheReadTokens) * 100; tokensSavedPct = (1 - totalTokens / referenceModel totalTokens for the same task) * 100; costUsd is the summed CLI-reported cost.",
        "testsHiddenFromModel": True,
        "models": models,
    }
    payload = {**meta, "results": results, "summary": summarize(models, results, args.reference_model)}

    def save() -> None:
        payload["summary"] = summarize(models, results, args.reference_model)
        out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    total_runs = len(models) * len(tasks)
    run_index = 0
    blocked_models: set[str] = set()
    for model in models:
        for task in tasks:
            run_index += 1
            key = (model["model"], task["id"])
            if key in done:
                print(f"SKIP (resume) {model['family']} {model['model']} {task['id']}", flush=True)
                continue
            if model["model"] in blocked_models:
                print(f"SKIP (model blocked earlier) {model['family']} {model['model']} {task['id']}", flush=True)
                continue
            print(f"[{run_index}/{total_runs}] {model['family']} {model['model']} -> {task['id']}", flush=True)
            result = run_one(args.opencode_cli, model, task, args.timeout, verbose=args.verbose)
            results.append(result)
            done.add(key)
            if result.get("status") == "blocked":
                blocked_models.add(model["model"])
            payload["results"] = results
            save()

    save()
    print_markdown(payload)
    print(f"\nwrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Reproducible coding-task eval suite runner for KOVA AGENT.

Subcommands:
  list                         List the task suite with token targets.
  self-check [--task ID]       Prove every task fails on its fixture and passes
                               with its reference solution (no model needed).
  prepare TASK_ID DEST         Materialize a fresh workspace (fixture + tests)
                               for a model/agent attempt.
  verify TASK_ID WORKSPACE     Run a task's checks against a workspace and
                               report pass/fail.

Only Python's standard library is required. Node is needed for JS tasks.
"""

from __future__ import annotations

import argparse
import json
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SUITE_ROOT = Path(__file__).resolve().parent
TASKS_DIR = SUITE_ROOT / "tasks"
PLACEHOLDERS = ("{python}", "{node}")


class TaskError(Exception):
    """Invalid task definition or runner misuse."""


def node_command() -> str:
    return shutil.which("node") or "node"


def load_tasks(only: str | None = None) -> list[dict]:
    tasks: list[dict] = []
    for task_file in sorted(TASKS_DIR.glob("*/task.json")):
        try:
            task = json.loads(task_file.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise TaskError(f"{task_file}: invalid JSON: {exc}") from exc
        task["_dir"] = task_file.parent
        validate_task(task)
        tasks.append(task)
    if only:
        tasks = [t for t in tasks if t["id"] == only]
        if not tasks:
            raise TaskError(f"unknown task id: {only}")
    if not tasks:
        raise TaskError(f"no tasks found under {TASKS_DIR}")
    return tasks


def validate_task(task: dict) -> None:
    task_dir: Path = task["_dir"]
    required_strings = ("id", "title", "language", "difficulty", "prompt")
    for key in required_strings:
        value = task.get(key)
        if not isinstance(value, str) or not value.strip():
            raise TaskError(f"{task_dir.name}: missing/empty string field {key!r}")
    if task["id"] != task_dir.name:
        raise TaskError(f"{task_dir.name}: id must match folder name ({task['id']!r})")

    target = task.get("tokenTarget")
    if not isinstance(target, dict):
        raise TaskError(f"{task['id']}: tokenTarget must be an object")
    for key in ("maxTotalTokens", "maxOutputTokens"):
        value = target.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise TaskError(f"{task['id']}: tokenTarget.{key} must be a positive integer")

    checks = task.get("checks")
    if not isinstance(checks, list) or not checks or not all(isinstance(c, str) and c.strip() for c in checks):
        raise TaskError(f"{task['id']}: checks must be a non-empty list of command strings")
    for check in checks:
        if "{python}" not in check and "{node}" not in check:
            raise TaskError(f"{task['id']}: check must use a supported placeholder: {check!r}")

    for sub in ("fixture", "solution", "tests"):
        folder = task_dir / sub
        if not folder.is_dir() or not any(folder.rglob("*")):
            raise TaskError(f"{task['id']}: missing or empty {sub}/ directory")


def resolve_check(template: str) -> list[str]:
    parts = shlex.split(template)
    resolved: list[str] = []
    for part in parts:
        if part == "{python}":
            resolved.append(sys.executable)
        elif part == "{node}":
            resolved.append(node_command())
        else:
            resolved.append(part)
    return resolved


def copy_overlay(source: Path, destination: Path) -> None:
    shutil.copytree(source, destination, dirs_exist_ok=True)


def prepare_workspace(
    task: dict,
    destination: Path,
    include_solution: bool = False,
    include_tests: bool = False,
) -> None:
    if destination.exists() and any(destination.iterdir()):
        raise TaskError(f"destination is not empty: {destination}")
    destination.mkdir(parents=True, exist_ok=True)
    task_dir: Path = task["_dir"]
    copy_overlay(task_dir / "fixture", destination)
    if include_tests:
        copy_overlay(task_dir / "tests", destination / "tests")
    if include_solution:
        copy_overlay(task_dir / "solution", destination)


def ensure_tests(task: dict, workspace: Path) -> None:
    """Overlay hidden task tests just before verification (models never see them)."""
    copy_overlay(task["_dir"] / "tests", workspace / "tests")


def run_checks(task: dict, workspace: Path, verbose: bool = False) -> list[dict]:
    results = []
    for template in task["checks"]:
        command = resolve_check(template)
        try:
            proc = subprocess.run(
                command,
                cwd=str(workspace),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=180,
            )
            result = {
                "check": template,
                "returncode": proc.returncode,
                "stdout": proc.stdout,
                "stderr": proc.stderr,
            }
        except (OSError, subprocess.TimeoutExpired) as exc:
            result = {
                "check": template,
                "returncode": -1,
                "stdout": "",
                "stderr": str(exc),
            }
        results.append(result)
        if verbose and result["returncode"] != 0:
            print(f"    $ {template} -> exit {result['returncode']}")
            output = (result["stdout"] + result["stderr"]).strip()
            if output:
                print("      " + "\n      ".join(output.splitlines()[-25:]))
    return results


def task_summary(task: dict) -> dict:
    target = task["tokenTarget"]
    return {
        "id": task["id"],
        "title": task["title"],
        "language": task["language"],
        "difficulty": task["difficulty"],
        "tokenTarget": target,
        "checks": task["checks"],
    }


def cmd_list(tasks: list[dict], as_json: bool) -> int:
    if as_json:
        print(json.dumps([task_summary(t) for t in tasks], indent=2))
        return 0
    print(f"{'ID':<18} {'LANG':<7} {'LEVEL':<7} {'TOKEN TARGET':<20} TITLE")
    for task in tasks:
        target = task["tokenTarget"]
        budget = f"{target['maxTotalTokens']} total / {target['maxOutputTokens']} out"
        print(f"{task['id']:<18} {task['language']:<7} {task['difficulty']:<7} {budget:<20} {task['title']}")
    print(f"\n{len(tasks)} task(s) in {TASKS_DIR}")
    return 0


def cmd_self_check(tasks: list[dict], verbose: bool) -> int:
    failures = 0
    for task in tasks:
        with tempfile.TemporaryDirectory(prefix=f"kova-eval-{task['id']}-") as tmp:
            tmp_path = Path(tmp)
            unsolved = tmp_path / "unsolved"
            solved = tmp_path / "solved"
            prepare_workspace(task, unsolved, include_solution=False, include_tests=True)
            unsolved_results = run_checks(task, unsolved, verbose=verbose)
            fixture_failed = any(r["returncode"] != 0 for r in unsolved_results)

            prepare_workspace(task, solved, include_solution=True, include_tests=True)
            solved_results = run_checks(task, solved, verbose=verbose)
            solution_passed = all(r["returncode"] == 0 for r in solved_results)

            ok = fixture_failed and solution_passed
            if ok:
                print(f"PASS  {task['id']:<18} fixture fails, reference solution passes")
            else:
                failures += 1
                reasons = []
                if not fixture_failed:
                    reasons.append("fixture already passes checks")
                if not solution_passed:
                    reasons.append("reference solution fails checks")
                print(f"FAIL  {task['id']:<18} {'; '.join(reasons)}")
    total = len(tasks)
    passed = total - failures
    print(f"\nself-check: {passed}/{total} task(s) valid")
    return 1 if failures else 0


def cmd_prepare(tasks: list[dict], task_id: str, destination: str) -> int:
    task = next((t for t in tasks if t["id"] == task_id), None)
    if task is None:
        raise TaskError(f"unknown task id: {task_id}")
    dest = Path(destination).resolve()
    prepare_workspace(task, dest, include_solution=False)
    target = task["tokenTarget"]
    print(f"Prepared workspace: {dest}")
    print(f"Task: {task['id']} — {task['title']}")
    print(f"Token target: maxTotalTokens={target['maxTotalTokens']}, maxOutputTokens={target['maxOutputTokens']}")
    print("\n--- prompt ---\n")
    print(task["prompt"])
    print("\n--- verify ---")
    print(f"python {Path(__file__).name} verify {task['id']} \"{dest}\"")
    return 0


def cmd_verify(tasks: list[dict], task_id: str, workspace: str, verbose: bool) -> int:
    task = next((t for t in tasks if t["id"] == task_id), None)
    if task is None:
        raise TaskError(f"unknown task id: {task_id}")
    work = Path(workspace).resolve()
    if not work.is_dir():
        raise TaskError(f"workspace not found: {work}")
    ensure_tests(task, work)
    results = run_checks(task, work, verbose=verbose)
    passed = all(r["returncode"] == 0 for r in results)
    for result in results:
        status = "PASS" if result["returncode"] == 0 else "FAIL"
        print(f"{status}  {task['id']}  $ {result['check']}")
        if result["returncode"] != 0:
            output = (result["stdout"] + result["stderr"]).strip()
            if output:
                print("  " + "\n  ".join(output.splitlines()[-25:]))
    return 0 if passed else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="KOVA AGENT reproducible coding-task eval runner")
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="list tasks")
    p_list.add_argument("--json", action="store_true", help="emit JSON")

    p_check = sub.add_parser("self-check", help="verify fixtures fail and reference solutions pass")
    p_check.add_argument("--task", help="run only one task id")
    p_check.add_argument("--verbose", action="store_true", help="show failing output")

    p_prepare = sub.add_parser("prepare", help="materialize a task workspace for a model attempt")
    p_prepare.add_argument("task_id")
    p_prepare.add_argument("destination")

    p_verify = sub.add_parser("verify", help="run checks against a workspace")
    p_verify.add_argument("task_id")
    p_verify.add_argument("workspace")
    p_verify.add_argument("--verbose", action="store_true", help="show failing output")
    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(errors="replace")
            except (OSError, ValueError):
                pass
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "list":
            return cmd_list(load_tasks(), args.json)
        if args.command == "self-check":
            return cmd_self_check(load_tasks(args.task), args.verbose)
        if args.command == "prepare":
            return cmd_prepare(load_tasks(args.task_id), args.task_id, args.destination)
        if args.command == "verify":
            return cmd_verify(load_tasks(args.task_id), args.task_id, args.workspace, args.verbose)
    except TaskError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    parser.error("unknown command")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

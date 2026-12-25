#!/usr/bin/env python3
"""Generate heavy-but-safe stress seed data for Issue #114 (Saif step 1).

Creates realistic bulk fixtures in a TARGET directory (never the live app
DBs) so other teammates can benchmark query/render latency against them:
  - relay messages (JSONL, shaped like relay.db rows)
  - reflections (200 entries in the reflections.json wrapper shape)
  - eval-history runs (100 runs in the eval-history.json wrapper shape)
  - audit JSONL entries (500 lines)

No secrets are generated or read. Use the output to seed a throwaway hive /
benchmark harness, or adapt the counts for a local timing run:

  python automations/seed-stress-data.py --out /tmp/kova-stress-seed
  python automations/seed-stress-data.py --messages 500 --reflections 200 --evals 100 --audit 500 --out ./seed-out
"""

from __future__ import annotations

import argparse
import json
import random
import time
from pathlib import Path

WORDS = ["scheduler", "relay", "checkpoint", "governor", "refname", "E0425", "CORS", "workspace", "lease", "handoff", "eval", "budget", "breaker", "session", "token", "cache", "index", "window", "socket", "pipeline"]
REASONS = ["timeout", "stale async state", "missing retry", "long output", "race on switch", "cap exceeded", "invalid payload", "slow query"]


def sentence(rng: random.Random, n: int = 8) -> str:
    return " ".join(rng.choice(WORDS) for _ in range(n))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, help="output directory to create seed files in")
    parser.add_argument("--messages", type=int, default=500)
    parser.add_argument("--reflections", type=int, default=200)
    parser.add_argument("--evals", type=int, default=100)
    parser.add_argument("--audit", type=int, default=500)
    parser.add_argument("--seed", type=int, default=111)
    args = parser.parse_args()

    rng = random.Random(args.seed)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    now_ms = int(time.time() * 1000)

    # Relay messages (one workspace/room, chronological).
    relay_path = out / "relay-messages.jsonl"
    with relay_path.open("w", encoding="utf-8") as fh:
        for i in range(args.messages):
            fh.write(json.dumps({
                "id": f"stress-{i}",
                "workspaceId": "stress-ws",
                "roomId": "stress-room",
                "sender": f"agent-{i % 10}",
                "body": f"stress message {i}: {sentence(rng, 12)} reason={rng.choice(REASONS)}",
                "sentAt": now_ms + i * 1000,
            }) + "\n")

    # Reflections (wrapper shape consumed by governor.rs; cap in app is 200).
    reflections = {
        "reflections": [
            {
                "id": f"stress-ref-{i}",
                "taskId": f"stress-task-{i % 20}",
                "agentId": f"agent-{i % 10}",
                "domain": rng.choice(["scheduler", "relay", "governor", "evals", "checkpoint"]),
                "outcome": rng.choice(["fixed", "learned", "pass"]),
                "lesson": f"{sentence(rng, 14)} ({rng.choice(REASONS)})",
                "createdAt": now_ms + i * 1000,
            }
            for i in range(args.reflections)
        ]
    }
    (out / "reflections.json").write_text(json.dumps(reflections, indent=2) + "\n", encoding="utf-8")

    # Eval history (wrapper shape consumed by evals.rs; app keeps last 50, seed carries more for import-size tests).
    runs = []
    for i in range(args.evals):
        passed = rng.choice([2, 3, 3, 3])
        runs.append({
            "id": f"eval-stress-{i}",
            "label": f"stress-{i}",
            "repoCwd": str(out),
            "ranAt": now_ms + i * 1000,
            "passed": passed,
            "total": 3,
            "passRatePct": round(passed / 3 * 100.0, 2),
            "durationMs": rng.randint(50, 900),
            "repoMapBytes": rng.randint(4000, 12288),
            "trimSavedPct": round(rng.uniform(40.0, 95.0), 2),
            "cases": [
                {"name": "repo_map", "ok": passed >= 1, "durationMs": rng.randint(10, 200), "detail": f"{rng.randint(50, 400)} files"},
                {"name": "trim_output", "ok": passed >= 2, "durationMs": rng.randint(1, 20), "detail": "saved 80.0%"},
                {"name": "symbol_search", "ok": passed >= 3, "durationMs": rng.randint(50, 400), "detail": f"{rng.randint(0, 30)} hit(s)"},
            ],
        })
    (out / "eval-history.json").write_text(json.dumps({"runs": runs}, indent=2) + "\n", encoding="utf-8")

    # Audit JSONL lines.
    audit_path = out / "audit.jsonl"
    with audit_path.open("w", encoding="utf-8") as fh:
        for i in range(args.audit):
            fh.write(json.dumps({
                "ts": now_ms + i * 1000,
                "category": rng.choice(["governor", "relay", "harness", "evals"]),
                "action": rng.choice(["lease_claimed", "breaker_tripped", "task_finished", "usage_ingested"]),
                "actor": f"agent-{i % 10}",
                "detail": sentence(rng, 10),
            }) + "\n")

    summary = {
        "seed": args.seed,
        "counts": {"messages": args.messages, "reflections": args.reflections, "evals": args.evals, "audit": args.audit},
        "files": ["relay-messages.jsonl", "reflections.json", "eval-history.json", "audit.jsonl"],
        "note": "Seed fixtures only — no secrets. Import into a throwaway hive/DB copies; the app caps reflections at 200 and persists only the last 50 eval runs.",
    }
    (out / "seed-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    print(f"wrote seed data to {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

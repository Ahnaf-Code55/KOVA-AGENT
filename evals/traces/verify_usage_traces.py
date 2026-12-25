#!/usr/bin/env python3
"""Offline deterministic verifier for Issue #101 usage loop trace fixtures.

Mirrors `parse_usage_jsonl_line`, `sanitize_label`, and `RunawayDetector` from
`src-tauri/src/usage.rs` using zero third-party dependencies.

Usage:
  python3 evals/traces/verify_usage_traces.py
"""

from __future__ import annotations

import json
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

TRACES_DIR = Path(__file__).resolve().parent
NORMAL_TRACE = TRACES_DIR / "normal_session.jsonl"
RUNAWAY_TRACE = TRACES_DIR / "runaway_loop.jsonl"

# Exact constants from src-tauri/src/usage.rs (lines 426-432).
WARN_IDENTICAL_RUN = 3
TRIPPED_IDENTICAL_RUN = 6
WARN_TOKENS_PER_MIN = 100_000
TRIPPED_TOKENS_PER_MIN = 250_000
RATE_MIN_SPAN_MS = 1_000

REDACT_PREFIXES = (
    "sk-",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "xoxb-",
    "xoxp-",
    "xoxa-",
)
KEY_VALUE_KEYS = (
    "password=",
    "passwd=",
    "token=",
    "api_key=",
    "apikey=",
    "secret=",
    "authorization=",
)


def _is_ascii_alnum(ch: str) -> bool:
    return ch.isascii() and ch.isalnum()


def _is_ascii_upper_or_digit(ch: str) -> bool:
    return ch.isascii() and (ch.isdigit() or ("A" <= ch <= "Z"))


def _is_ascii_control(ch: str) -> bool:
    code = ord(ch)
    return code < 0x20 or code == 0x7F


def redact_sensitive_text(value: str) -> str:
    out: list[str] = []
    i = 0
    n = len(value)
    while i < n:
        rest = value[i:]
        lower = rest.lower()
        prefix_len: int | None = None
        for prefix in REDACT_PREFIXES:
            if lower.startswith(prefix):
                prefix_len = len(prefix)
                break
        if (
            prefix_len is None
            and n - i >= 20
            and value[i : i + 4].lower() == "akia"
            and all(_is_ascii_upper_or_digit(c) for c in value[i + 4 : i + 20])
        ):
            prefix_len = 4
        if prefix_len is not None:
            out.append("[redacted]")
            i += prefix_len
            while i < n and (_is_ascii_alnum(value[i]) or value[i] in "_-."):
                i += 1
            continue
        if lower.startswith("bearer "):
            out.append("Bearer [redacted]")
            i += 7
            while i < n and not (value[i].isascii() and value[i].isspace()):
                i += 1
            continue
        matched_kv = next((k for k in KEY_VALUE_KEYS if lower.startswith(k)), None)
        if matched_kv is not None:
            out.append(matched_kv)
            out.append("[redacted]")
            i += len(matched_kv)
            while (
                i < n
                and not (value[i].isascii() and value[i].isspace())
                and value[i] not in ",;&"
            ):
                i += 1
            continue
        ch = value[i]
        out.append(" " if _is_ascii_control(ch) else ch)
        i += 1
    return "".join(out)


def sanitize_label(raw: str, max_chars: int = 96) -> str:
    bounded = "".join(c for c in raw.strip() if not _is_ascii_control(c))[: max_chars * 2]
    return redact_sensitive_text(bounded)[:max_chars].strip()


def _pointer(obj: Any, *keys: str) -> Any:
    cur = obj
    for key in keys:
        if not isinstance(cur, dict) or key not in cur:
            return None
        cur = cur[key]
    return cur


def _as_nonneg_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def parse_usage_jsonl_line(
    line: str, model_hint: str = "unknown"
) -> tuple[str, int, int, int, float, int, bool] | None:
    try:
        v = json.loads(line)
    except json.JSONDecodeError:
        return None
    if not isinstance(v, dict):
        return None

    usage = v.get("usage")
    if usage is None:
        usage = _pointer(v, "message", "usage")
    if usage is None:
        usage = _pointer(v, "response", "usage")
    if not isinstance(usage, dict):
        return None

    input_tokens = _as_nonneg_int(usage.get("input_tokens"))
    if input_tokens is None:
        input_tokens = _as_nonneg_int(usage.get("prompt_tokens")) or 0

    output_tokens = _as_nonneg_int(usage.get("output_tokens"))
    if output_tokens is None:
        output_tokens = _as_nonneg_int(usage.get("completion_tokens")) or 0

    cache_read = _as_nonneg_int(usage.get("cache_read_input_tokens"))
    if cache_read is None:
        cache_read = _as_nonneg_int(usage.get("cached_tokens"))
    if cache_read is None:
        cache_read = _as_nonneg_int(_pointer(usage, "prompt_tokens_details", "cached_tokens")) or 0

    if input_tokens == 0 and output_tokens == 0 and cache_read == 0:
        return None

    raw_model = v.get("model")
    if not isinstance(raw_model, str) or not raw_model.strip():
        raw_model = _pointer(v, "message", "model")
    if not isinstance(raw_model, str) or not raw_model.strip():
        raw_model = _pointer(v, "response", "model")
    if not isinstance(raw_model, str) or not raw_model.strip():
        raw_model = model_hint

    model = sanitize_label(raw_model, 96) or sanitize_label(model_hint, 96) or "unknown"

    raw_cost = v.get("cost_usd")
    if raw_cost is None:
        raw_cost = v.get("costUSD")
    if raw_cost is None:
        raw_cost = usage.get("cost_usd")
    if isinstance(raw_cost, bool) or not isinstance(raw_cost, (int, float)):
        cost = 0.0
    else:
        cost = float(raw_cost) if math.isfinite(raw_cost) and raw_cost >= 0.0 else 0.0

    explicit_ts = v.get("timestamp_ms")
    if explicit_ts is None:
        explicit_ts = v.get("ts")
    has_explicit_ts = not isinstance(explicit_ts, bool) and isinstance(explicit_ts, int)
    if not has_explicit_ts:
        return None

    return (model, input_tokens, output_tokens, cache_read, cost, int(explicit_ts), True)


@dataclass(frozen=True)
class UsageAlert:
    turn: int | None
    severity: str
    agent_id: str
    reason: str
    tokens_per_min: int = 0


class RunawayDetector:
    """Exact port of `RunawayDetector` in `src-tauri/src/usage.rs`."""

    def __init__(self) -> None:
        self.last_sig: str | None = None
        self.run: int = 0
        self.identical_warned: bool = False
        self.identical_tripped: bool = False
        self.min_ts: int | None = None
        self.max_ts: int = 0
        self.total_tokens: int = 0

    def observe(self, agent_id: str, sig: str, ts: int, tokens: int, turn: int) -> list[UsageAlert]:
        alerts: list[UsageAlert] = []
        self.min_ts = ts if self.min_ts is None else min(self.min_ts, ts)
        self.max_ts = max(self.max_ts, ts)
        self.total_tokens += tokens

        if self.last_sig == sig:
            self.run += 1
        else:
            self.run = 1
            self.last_sig = sig
            self.identical_warned = False
            self.identical_tripped = False

        if self.run == WARN_IDENTICAL_RUN and not self.identical_warned:
            self.identical_warned = True
            alerts.append(UsageAlert(turn=turn, severity="warn", agent_id=agent_id, reason="repeated_identical_calls"))
        if self.run == TRIPPED_IDENTICAL_RUN and not self.identical_tripped:
            self.identical_tripped = True
            alerts.append(UsageAlert(turn=turn, severity="tripped", agent_id=agent_id, reason="repeated_identical_calls"))

        return alerts

    def finish(self, agent_id: str) -> UsageAlert | None:
        if self.min_ts is None:
            return None
        span = max(self.max_ts - self.min_ts, 1)
        if span < RATE_MIN_SPAN_MS:
            return None
        tpm = (self.total_tokens * 60_000) // span
        if tpm >= TRIPPED_TOKENS_PER_MIN:
            return UsageAlert(
                turn=None,
                severity="tripped",
                agent_id=agent_id,
                reason="tokens_per_min_spike",
                tokens_per_min=tpm,
            )
        if tpm >= WARN_TOKENS_PER_MIN:
            return UsageAlert(
                turn=None,
                severity="warn",
                agent_id=agent_id,
                reason="tokens_per_min_spike",
                tokens_per_min=tpm,
            )
        return None


@dataclass(frozen=True)
class TraceResult:
    name: str
    turns: int
    total_tokens: int
    span_ms: int
    tokens_per_min: int
    alerts: list[UsageAlert]
    passed: bool
    note: str


def run_trace(path: Path, expected_turns: int, expected_alerts: list[tuple[str, str, int | None]]) -> TraceResult:
    detector = RunawayDetector()
    alerts: list[UsageAlert] = []
    turns = 0
    agent_id = "eval-agent"

    with path.open("r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line:
                continue
            parsed = parse_usage_jsonl_line(line)
            if parsed is None:
                raise ValueError(f"{path.name}: failed to parse usage line {turns + 1}")
            turns += 1
            model, input_tokens, output_tokens, cache_read, _cost, ts, _explicit = parsed
            tokens = input_tokens + output_tokens + cache_read
            sig = f"{model}|{input_tokens}|{output_tokens}|{cache_read}"
            alerts.extend(detector.observe(agent_id, sig, ts, tokens, turn=turns))

    rate_alert = detector.finish(agent_id)
    if rate_alert is not None:
        alerts.append(rate_alert)

    span_ms = (detector.max_ts - detector.min_ts) if detector.min_ts is not None else 0
    tpm = (detector.total_tokens * 60_000) // max(span_ms, 1) if span_ms >= RATE_MIN_SPAN_MS else 0
    actual_sig = [(a.severity, a.reason, a.turn) for a in alerts]
    passed = turns == expected_turns and actual_sig == expected_alerts

    if passed:
        note = "exact match"
    else:
        note = f"expected turns={expected_turns} alerts={expected_alerts}, got turns={turns} alerts={actual_sig}"

    return TraceResult(
        name=path.name,
        turns=turns,
        total_tokens=detector.total_tokens,
        span_ms=span_ms,
        tokens_per_min=tpm,
        alerts=alerts,
        passed=passed,
        note=note,
    )


def format_alerts(alerts: list[UsageAlert]) -> str:
    if not alerts:
        return "none (0 alerts)"
    return ", ".join(
        f"`{a.severity}`@{f'turn {a.turn}' if a.turn is not None else 'batch'} ({a.reason})"
        for a in alerts
    )


def main() -> int:
    results = [
        run_trace(NORMAL_TRACE, expected_turns=10, expected_alerts=[]),
        run_trace(
            RUNAWAY_TRACE,
            expected_turns=7,
            expected_alerts=[
                ("warn", "repeated_identical_calls", WARN_IDENTICAL_RUN),
                ("tripped", "repeated_identical_calls", TRIPPED_IDENTICAL_RUN),
            ],
        ),
    ]

    print("# Issue #101 Usage Loop Trace Verification")
    print()
    print(
        f"Thresholds (`src-tauri/src/usage.rs`): `WARN_IDENTICAL_RUN={WARN_IDENTICAL_RUN}`, "
        f"`TRIPPED_IDENTICAL_RUN={TRIPPED_IDENTICAL_RUN}`, "
        f"`WARN_TOKENS_PER_MIN={WARN_TOKENS_PER_MIN:,}`, "
        f"`TRIPPED_TOKENS_PER_MIN={TRIPPED_TOKENS_PER_MIN:,}`, "
        f"`RATE_MIN_SPAN_MS={RATE_MIN_SPAN_MS}`."
    )
    print()
    print("| Trace | Turns | Total Tokens | Span (s) | Rate (tok/min) | Alerts | Status |")
    print("| --- | ---: | ---: | ---: | ---: | --- | --- |")
    for r in results:
        status = "PASS" if r.passed else f"FAIL ({r.note})"
        print(
            f"| `{r.name}` | {r.turns} | {r.total_tokens:,} | {r.span_ms / 1000:.1f} | "
            f"{r.tokens_per_min:,} | {format_alerts(r.alerts)} | {status} |"
        )

    all_passed = all(r.passed for r in results)
    print()
    print(
        f"Result: {'PASS' if all_passed else 'FAIL'} "
        f"({sum(1 for r in results if r.passed)}/{len(results)} traces matched expected alerts)."
    )
    return 0 if all_passed else 1


if __name__ == "__main__":
    sys.exit(main())

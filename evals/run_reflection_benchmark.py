#!/usr/bin/env python3
"""Offline deterministic BM25 reflection retrieval benchmark (Issue #104).

Mirrors `bm25_score_reflection` and `filter_reflections` in
`src-tauri/src/governor.rs` (`k1=1.5, b=0.75`) using zero third-party
dependencies.

NOTE: This script benchmarks deterministic **BM25 retrieval recall** (top-1
lesson lookup against a distractor-heavy reflection corpus) versus an empty
no-reflection baseline. It does NOT invoke or benchmark paid LLM generation.

Usage:
  python3 evals/run_reflection_benchmark.py
"""

from __future__ import annotations

import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CASES_PATH = ROOT / "reflection_cases.json"

# Exact tokenizer separator from src-tauri/src/governor.rs:
# split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9_-]+")
BM25_K1 = 1.5
BM25_B = 0.75


def tokenize(text: str) -> list[str]:
    return [tok for tok in TOKEN_SPLIT_RE.split(text) if len(tok) >= 2]


def unique_query_tokens(query: str) -> list[str]:
    uniq: list[str] = []
    for tok in tokenize(query):
        if tok not in uniq:
            uniq.append(tok)
    return uniq


def bm25_score_reflection(
    doc_text: str,
    full_query: str,
    query_tokens: list[str],
    idf_map: dict[str, float],
    avg_dl: float,
) -> float:
    if not query_tokens:
        return 1.0
    words = tokenize(doc_text)
    dl = float(max(len(words), 1))

    score = 2.5 if full_query in doc_text else 0.0
    for tok in query_tokens:
        tf = float(sum(1 for w in words if w == tok))
        if tf > 0.0:
            idf = idf_map.get(tok, 1.0)
            denom = tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / max(avg_dl, 1.0)))
            score += idf * ((tf * (BM25_K1 + 1.0)) / denom)
        elif tok in doc_text:
            # Partial substring fallback for hyphenated identifiers.
            score += idf_map.get(tok, 1.0) * 0.4
    return score


def filter_reflections(
    entries: list[dict],
    query: str | None,
    domain: str | None,
    limit: int = 1,
) -> list[tuple[float, dict]]:
    q = query.strip().lower() if query and query.strip() else None
    d = domain.strip().lower() if domain and domain.strip() else None
    tokens = unique_query_tokens(q) if q is not None else []

    domain_filtered = [
        (idx, r)
        for idx, r in enumerate(entries)
        if d is None or str(r.get("domain", "")).lower() == d
    ]
    clamped_limit = max(1, min(limit, 50))

    if q is None:
        return [(1.0, r) for _, r in reversed(domain_filtered)][:clamped_limit]

    docs = [
        f"{r.get('lesson', '')} {r.get('domain', '')} {r.get('outcome', '')}".lower()
        for _, r in domain_filtered
    ]
    n_docs = float(max(len(docs), 1))
    avg_dl = sum(float(len(tokenize(doc))) for doc in docs) / n_docs

    idf_map: dict[str, float] = {}
    for tok in tokens:
        # Matches governor.rs line 364: substring df check on lowercased doc text.
        df = float(sum(1 for doc in docs if tok in doc))
        idf = math.log((n_docs - df + 0.5) / (df + 0.5) + 1.0)
        idf_map[tok] = max(idf, 0.1)

    scored: list[tuple[float, int, dict]] = []
    for (idx, r), doc in zip(domain_filtered, docs):
        s = bm25_score_reflection(doc, q, tokens, idf_map, avg_dl)
        if s > 0.0:
            scored.append((s, idx, r))

    # Highest BM25 score first; break ties by newest entry (higher index).
    scored.sort(key=lambda item: (-item[0], -item[1]))
    return [(s, r) for s, _, r in scored[:clamped_limit]]


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    domain: str
    expected_id: str
    baseline_id: str | None
    bm25_top1_id: str | None
    bm25_score: float
    runner_up_score: float
    bm25_hit: bool


def evaluate_cases(data: dict) -> list[CaseResult]:
    cases = data.get("cases", [])
    results: list[CaseResult] = []
    for case in cases:
        case_id = case["id"]
        domain = case["domain"]
        query = case["query"]
        expected_id = case["expectedLessonId"]
        reflections = case["reflections"]

        # No-reflection baseline: empty corpus -> retrieves nothing.
        baseline_hits = filter_reflections([], query, domain, limit=1)
        baseline_id = baseline_hits[0][1]["id"] if baseline_hits else None

        # BM25 reflection lookup (top-2 fetched solely to report score margin).
        ranked = filter_reflections(reflections, query, domain, limit=2)
        top1_score, top1_id = (ranked[0][0], ranked[0][1]["id"]) if ranked else (0.0, None)
        runner_up_score = ranked[1][0] if len(ranked) > 1 else 0.0

        results.append(
            CaseResult(
                case_id=case_id,
                domain=domain,
                expected_id=expected_id,
                baseline_id=baseline_id,
                bm25_top1_id=top1_id,
                bm25_score=top1_score,
                runner_up_score=runner_up_score,
                bm25_hit=(top1_id == expected_id),
            )
        )
    return results


def main() -> int:
    data = json.loads(CASES_PATH.read_text(encoding="utf-8"))
    results = evaluate_cases(data)
    total = len(results)
    baseline_hits = sum(1 for r in results if r.baseline_id == r.expected_id)
    bm25_hits = sum(1 for r in results if r.bm25_hit)

    print("# Issue #104 Reflection Retrieval Benchmark (BM25 k1=1.5, b=0.75)")
    print()
    print(
        "> Scope note: This offline benchmark measures deterministic **BM25 top-1 retrieval recall** "
        "(matching `src-tauri/src/governor.rs:bm25_score_reflection`), **not** paid LLM generation "
        "or end-to-end agent pass rate."
    )
    print()
    print("| Case | Domain | Expected | Baseline Top-1 | BM25 Top-1 | Top-1 Score | Runner-Up | Delta | Hit |")
    print("| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |")
    for r in results:
        delta = r.bm25_score - r.runner_up_score
        print(
            f"| `{r.case_id}` | `{r.domain}` | `{r.expected_id}` | "
            f"{f'`{r.baseline_id}`' if r.baseline_id else 'none'} | "
            f"{f'`{r.bm25_top1_id}`' if r.bm25_top1_id else 'none'} | "
            f"{r.bm25_score:.3f} | {r.runner_up_score:.3f} | +{delta:.3f} | "
            f"{'PASS' if r.bm25_hit else 'FAIL'} |"
        )

    print()
    print(f"- No-reflection baseline recall@1: **{baseline_hits}/{total}** ({100.0 * baseline_hits / max(total, 1):.1f}%)")
    print(f"- BM25 reflection recall@1: **{bm25_hits}/{total}** ({100.0 * bm25_hits / max(total, 1):.1f}%)")
    return 0 if (total == 10 and baseline_hits == 0 and bm25_hits == total) else 1


if __name__ == "__main__":
    sys.exit(main())

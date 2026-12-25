#!/usr/bin/env node
/**
 * Automated launch-readiness gate runner for KOVA AGENT (#103).
 * Runs local automated checks honestly without fabricating macOS results or
 * human teammate `GO` sign-offs.
 */
import { spawnSync } from 'node:child_process';

const checks = [
  ['Release link consistency', 'npm', ['run', 'check:links']],
  ['Evals self-check (6/6)', 'python3', ['evals/run_evals.py', 'self-check']],
  ['Usage loop trace parity (2/2)', 'python3', ['evals/traces/verify_usage_traces.py']],
  ['BM25 reflection benchmark (10/10)', 'python3', ['evals/run_reflection_benchmark.py']],
  ['Frontend security guards', 'node', ['--test', 'frontend-upgrade/test/security.test.mjs']],
];

let failed = 0;
for (const [label, cmd, args] of checks) {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  const ok = res.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) {
    console.error((res.stderr || res.stdout || '').trim().slice(0, 600));
  }
}

console.log(`\nSummary: ${checks.length - failed}/${checks.length} automated checks passed.`);
console.log('Manual gates still required before tagging v1.0: zero P0/P1 bugs, macOS host check, and 4 teammate GO comments.');
process.exit(failed === 0 ? 0 : 1);

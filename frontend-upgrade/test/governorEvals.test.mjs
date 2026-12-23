import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes,
  formatDelta,
  isAgentBreaker,
  isBudgetCheckResult,
  isCliStatus,
  isContextBenchmark,
  isEvalComparison,
  isEvalRun,
  isReflectionEntry,
  parseBudgetConfig,
} from '../src/governorEvals.ts';

test('governor guards validate breaker, reflection, cli, and budget shapes', () => {
  assert.equal(isAgentBreaker({
    agentId: 'kova-lead',
    state: 'half_open',
    consecutiveFailures: 2,
    maxFailures: 3,
    openedAtMs: 1000,
    cooldownMs: 30000,
    updatedAtMs: 2000,
  }), true);
  assert.equal(isAgentBreaker({ agentId: 'a', state: 'unknown' }), false);

  assert.equal(isReflectionEntry({
    id: 'r1',
    taskId: 't1',
    agentId: 'a1',
    domain: 'rust',
    outcome: 'win',
    lesson: 'check exit code',
    createdAt: 1000,
  }), true);
  assert.equal(isReflectionEntry({ id: 'r1' }), false);

  assert.equal(isCliStatus({ name: 'cargo', available: true }), true);
  assert.equal(isCliStatus({ name: 'cargo', available: 'yes' }), false);

  assert.deepEqual(parseBudgetConfig({ maxTurns: 10, maxMinutes: 15, maxCostUsd: 2.5 }), {
    maxTurns: 10,
    maxMinutes: 15,
    maxCostUsd: 2.5,
  });
  assert.deepEqual(parseBudgetConfig(null), { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 });

  assert.equal(isBudgetCheckResult({
    allowed: true,
    status: 'ok',
    remainingTurns: 20,
    remainingMinutes: 15,
    remainingCostUsd: 3,
    reason: 'within budget',
  }), true);
});

test('eval guards and formatters handle valid payloads and deltas', () => {
  assert.equal(isEvalRun({
    id: 'e1',
    label: 'base',
    repoCwd: '/repo',
    ranAt: 1000,
    passed: 4,
    total: 4,
    passRatePct: 100,
    durationMs: 120,
    repoMapBytes: 2048,
    trimSavedPct: 42.5,
    cases: [],
  }), true);
  assert.equal(isEvalRun({ id: 'e1' }), false);

  assert.equal(isEvalComparison({
    baseId: 'e1',
    candidateId: 'e2',
    passRateDeltaPct: 5,
    durationDeltaMs: -12,
    repoMapBytesDelta: 0,
    trimSavedDeltaPct: 2.3,
  }), true);

  assert.equal(isContextBenchmark({
    repoCwd: '/repo',
    filesScanned: 50,
    repoMapBytes: 4096,
    firstCallMs: 80,
    cachedCallMs: 2,
    secondCallWasCached: true,
    trimSavedPct: 35,
  }), true);

  assert.equal(formatDelta(5.5, '%'), '+5.5%');
  assert.equal(formatDelta(-12, ' ms', 0), '-12 ms');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
});

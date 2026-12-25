import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRequestGate,
  contrastivePayload,
  isContrastiveDecision,
  formatBytes,
  formatDelta,
  isAgentBreaker,
  isBudgetCheckResult,
  isCliStatus,
  isContextBenchmark,
  isEvalCaseResult,
  isEvalComparison,
  isEvalRun,
  isReflectionEntry,
  isRetryHandoffPlanResult,
  isScheduledMission,
  isWorkerJob,
  parseBudgetConfig,
  parseJobListResult,
  parseRetryHandoffPlanResult,
  parseRouterVaultNames,
  parseScheduledMissionList,
  parseWorkerJob,
} from '../src/governorEvals.ts';

test('router offers only configured vault names supported by route references', () => {
  assert.deepEqual(parseRouterVaultNames([
    { name: 'chutes_api_key', present: true }, { name: 'chutes_api_key', present: true },
    { name: 'unused_key', present: false }, { name: 'a'.repeat(65), present: true },
    { name: 'bad name', present: true }, { name: 'gemini_api_key', present: true },
  ]), ['chutes_api_key', 'gemini_api_key']);
  assert.throws(() => parseRouterVaultNames([{ name: 'key' }]));
  assert.throws(() => parseRouterVaultNames(null));
});

const validCase = { name: 'repo_map', ok: true, durationMs: 12, detail: '12 files, 2048 bytes' };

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
  const run = {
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
    cases: [validCase],
  };
  assert.equal(isEvalRun(run), true);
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

test('eval cases use the backend ok field and bad case payloads reject the run', () => {
  // Rust evals.rs serializes EvalCaseResult as { name, ok, durationMs, detail }.
  assert.equal(isEvalCaseResult(validCase), true);
  assert.equal(isEvalCaseResult({ name: 'trim_output', passed: true, detail: 'old shape' }), false);
  assert.equal(isEvalCaseResult({ name: 'trim_output', ok: true }), false);

  const run = {
    id: 'e1',
    label: 'base',
    repoCwd: '/repo',
    ranAt: 1000,
    passed: 1,
    total: 1,
    passRatePct: 100,
    durationMs: 120,
    repoMapBytes: 2048,
    trimSavedPct: 42.5,
    cases: [validCase],
  };
  assert.equal(isEvalRun({ ...run, cases: [{ name: 'x', passed: true, detail: 'old' }] }), false);
  assert.equal(isEvalRun({ ...run, cases: [{ ...validCase, ok: 'yes' }] }), false);
  assert.equal(isEvalRun({ ...run, cases: undefined }), false);
});

test('request gate lets only the latest async response update state', () => {
  const gate = createRequestGate();
  const first = gate.next();
  const second = gate.next();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);

  // Simulate two overlapping searches: the older delayed response arrives last.
  const applied = [];
  applied.push(gate.isCurrent(first) ? 'slow' : null);
  applied.push(gate.isCurrent(second) ? 'fast' : null);
  assert.deepEqual(applied, [null, 'fast']);

  gate.invalidate();
  assert.equal(gate.isCurrent(second), false);
  const third = gate.next();
  assert.equal(gate.isCurrent(second), false);
  assert.equal(gate.isCurrent(third), true);
});

test('invalidate cancels in-flight requests so selection changes cannot apply stale results', () => {
  const gate = createRequestGate();
  const pending = gate.next();
  assert.equal(gate.isCurrent(pending), true);
  // User changes Base/Candidate while evals_compare is still pending.
  gate.invalidate();
  assert.equal(gate.isCurrent(pending), false);
  // The delayed response then resolves; the component ignores it.
  assert.equal(gate.isCurrent(pending) ? 'applied' : 'ignored', 'ignored');
});

test('refresh gate drops a delayed initial load after save, and cancels on unmount', () => {
  const gate = createRequestGate();
  const initial = gate.next();
  // Save finishes and starts a newer refresh before the initial load arrives.
  const afterSave = gate.next();
  let visible = ['existing-secret', 'my-token'];
  if (gate.isCurrent(initial)) visible = ['existing-secret'];
  assert.deepEqual(visible, ['existing-secret', 'my-token']);
  assert.equal(gate.isCurrent(afterSave), true);

  // Unmount invalidates the pending post-save refresh too.
  gate.invalidate();
  assert.equal(gate.isCurrent(afterSave), false);
  let appliedAfterUnmount = false;
  if (gate.isCurrent(afterSave)) appliedAfterUnmount = true;
  assert.equal(appliedAfterUnmount, false);
});

test('context benchmark accepts optional outline cache timing fields', () => {
  const base = {
    repoCwd: '/repo',
    filesScanned: 12,
    repoMapBytes: 2048,
    firstCallMs: 40,
    cachedCallMs: 5,
    secondCallWasCached: true,
    trimSavedPct: 38.2,
  };
  // Legacy backend shape (no outline fields) remains valid.
  assert.equal(isContextBenchmark(base), true);
  // Wave 3 backend shape with outline cold/warm timings.
  assert.equal(isContextBenchmark({
    ...base,
    outlineFirstCallMs: 120,
    outlineCachedCallMs: 8,
    outlineSecondCallWasCached: true,
    outlineBytes: 512,
    outlineSavedPct: 41.7,
  }), true);
  // Partial outline payload is still valid: fields are optional.
  assert.equal(isContextBenchmark({ ...base, outlineFirstCallMs: 90 }), true);
  // Wrongly typed outline fields reject the whole benchmark.
  assert.equal(isContextBenchmark({ ...base, outlineFirstCallMs: '90' }), false);
  assert.equal(isContextBenchmark({ ...base, outlineSecondCallWasCached: 'yes' }), false);
  assert.equal(isContextBenchmark({ ...base, outlineSavedPct: null }), false);
});

test('retry handoff plan result validates with and without the handoff packet', () => {
  const basePlan = {
    shouldRetry: true,
    attempt: 1,
    maxAttempts: 3,
    reason: 'budget allows another attempt',
    reflections: [],
    route: null,
  };
  assert.equal(isRetryHandoffPlanResult(basePlan), true);
  const withHandoff = {
    ...basePlan,
    handoffPacket: {
      attempt: 2,
      maxAttempts: 3,
      recommendedModel: 'kova-local',
      reflectionLessons: ['Reuse the trimmed repo map on retry.'],
      diagnostics: 'No subprocess was spawned.',
      summary: 'Retry with kova-local and 2 reflections.',
    },
  };
  assert.equal(isRetryHandoffPlanResult(withHandoff), true);

  // parseRetryHandoffPlanResult returns the value untouched when valid.
  assert.deepEqual(parseRetryHandoffPlanResult(withHandoff), withHandoff);

  // Malformed handoff packets reject the plan.
  assert.equal(isRetryHandoffPlanResult({
    ...basePlan,
    handoffPacket: { attempt: '2', maxAttempts: 3, recommendedModel: null, reflectionLessons: [], diagnostics: '', summary: '' },
  }), false);
  assert.equal(isRetryHandoffPlanResult({
    ...basePlan,
    handoffPacket: { attempt: 2, maxAttempts: 3, recommendedModel: null, reflectionLessons: [42], diagnostics: '', summary: '' },
  }), false);

  // Core fields must stay well-formed.
  assert.equal(isRetryHandoffPlanResult({ ...basePlan, shouldRetry: 'yes' }), false);
  assert.equal(isRetryHandoffPlanResult({ ...basePlan, attempt: -1 }), false);
  assert.equal(isRetryHandoffPlanResult(null), false);

  assert.throws(() => parseRetryHandoffPlanResult({ ...basePlan, maxAttempts: '3' }), /Malformed/);
});

test('scheduled missions validate individually and as a list', () => {
  const mission = {
    id: 'sched-1',
    title: 'Weekly eval sweep',
    dueAtMs: 1735100000000,
    status: 'pending',
    agentId: null,
    workspaceId: 'ws-main',
  };
  assert.equal(isScheduledMission(mission), true);
  assert.equal(isScheduledMission({ ...mission, status: 'running' }), true);
  assert.equal(isScheduledMission({ ...mission, agentId: 'kova-lead' }), true);
  assert.equal(isScheduledMission({ ...mission, status: 'unknown' }), false);
  assert.equal(isScheduledMission({ ...mission, dueAtMs: -5 }), false);
  assert.equal(isScheduledMission({ ...mission, workspaceId: 7 }), false);
  assert.equal(isScheduledMission('nope'), false);

  assert.deepEqual(parseScheduledMissionList([mission]), [mission]);
  assert.deepEqual(parseScheduledMissionList([]), []);
  assert.throws(() => parseScheduledMissionList({ ...mission }), /Malformed/);
  assert.throws(() => parseScheduledMissionList([mission, { ...mission, id: undefined }]), /Malformed/);
});

test('contrastive payload requires distinct known runs and explicit finite costs', () => {
  const runs = ['base', 'a', 'b'].map(id => ({
    id, label: id, passRatePct: 80, durationMs: 100,
  }));
  const costs = { base: '0.2', a: '0', b: '0.15' };
  const payload = contrastivePayload(runs, 'base', ['a', 'b'], costs);
  assert.deepEqual(payload.baseline, { id: 'base', passRatePct: 80, durationMs: 100, costUsd: 0.2, note: 'base' });
  assert.deepEqual(payload.candidates.map(p => p.costUsd), [0, 0.15]);
  for (const invalid of ['', ' ', '-1', 'Infinity', 'NaN']) {
    assert.equal(contrastivePayload(runs, 'base', ['a'], { ...costs, a: invalid }), null);
  }
  assert.equal(contrastivePayload(runs, 'base', [], costs), null);
  assert.equal(contrastivePayload(runs, 'base', ['base'], costs), null);
  assert.equal(contrastivePayload(runs, 'base', ['a', 'a'], costs), null);
  assert.equal(contrastivePayload(runs, 'base', ['missing'], costs), null);
  assert.equal(contrastivePayload([{ ...runs[0], passRatePct: NaN }, runs[1]], 'base', ['a'], costs), null);
});

test('contrastive decisions must identify a submitted winner or explicitly keep baseline', () => {
  const decision = { winnerId: 'a', improved: true, passRateDeltaPct: 5, costDeltaUsd: -0.1, reason: 'better' };
  assert.equal(isContrastiveDecision(decision, ['a']), true);
  assert.equal(isContrastiveDecision(decision, ['b']), false);
  assert.equal(isContrastiveDecision({ ...decision, costDeltaUsd: Infinity }, ['a']), false);
  assert.equal(isContrastiveDecision({ ...decision, improved: false }, ['a']), false);
  assert.equal(isContrastiveDecision({ ...decision, improved: false, winnerId: null }, ['a']), true);
});

test('job guards validate worker job payloads and parse job list results', () => {
  const validJob = {
    id: 7,
    workspaceId: 'company',
    title: 'Process inbound events',
    prompt: 'Handle the webhook payload',
    status: 'queued',
    priority: 10,
    attempts: 0,
    maxRetries: 2,
    assignedAgent: 'kova-worker',
    routedModel: 'chutes-fast',
    lastError: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
  assert.equal(isWorkerJob(validJob), true);

  assert.equal(isWorkerJob({ ...validJob, status: 'paused' }), false);
  assert.equal(isWorkerJob({ ...validJob, id: '7' }), false);
  assert.equal(isWorkerJob({ ...validJob, priority: 'high' }), false);
  assert.equal(isWorkerJob({ ...validJob, assignedAgent: 42 }), false);
  assert.equal(isWorkerJob({ ...validJob, createdAt: 'yesterday' }), false);

  const parsed = parseJobListResult([validJob, { ...validJob, id: 8, status: 'running' }]);
  assert.deepEqual(parsed, [
    { ...validJob },
    { ...validJob, id: 8, status: 'running' },
  ]);
  assert.throws(() => parseJobListResult([{ ...validJob, status: 'bad' }]), /Malformed job list/);

  const single = parseWorkerJob(validJob);
  assert.deepEqual(single, validJob);
  assert.throws(() => parseWorkerJob({ ...validJob, maxRetries: -1 }), /Malformed worker job/);
});

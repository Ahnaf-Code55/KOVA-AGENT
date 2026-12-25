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
  isRouterSelectResult,
  isRouteHealthStats,
  isRouteHealthStatsList,
  isWorkerJob,
  isWorkspaceBundle,
  isBundleImportSummary,
  parseBudgetConfig,
  parseBundleImportSummary,
  parseRouterVaultNames,
  parseWorkspaceBundle,
  parseJobListResult,
  parseRouteHealthStats,
  parseRouteHealthStatsList,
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

test('workspace bundle validators accept valid payloads', () => {
  const validBundle = {
    schemaVersion: 1,
    exportedAt: 1000,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [
      { id: 'r1', taskId: 't1', agentId: 'a1', domain: 'rust', outcome: 'win', lesson: 'check exit code', createdAt: 1000 },
    ],
    routerConfig: {
      version: 1,
      defaultTier: 'fast',
      autoEscalateAfterFailures: 2,
      routes: [
        { id: 'test-route', provider: 'chutes', model: 'test-model', tier: 'fast', inputCostPerM: 0.35, outputCostPerM: 1.4, enabled: true, priority: 10, maxContextTokens: 128000 },
      ],
    },
  };
  assert.equal(isWorkspaceBundle(validBundle), true);
  const parsed = parseWorkspaceBundle(validBundle);
  assert.deepEqual(parsed.schemaVersion, 1);
  assert.deepEqual(parsed.exportedAt, 1000);
  assert.deepEqual(parsed.budgets.maxTurns, 40);
  assert.deepEqual(parsed.reflections.length, 1);
  assert.deepEqual(parsed.routerConfig.routes.length, 1);
});

test('workspace bundle validators reject missing fields', () => {
  const missingSchema = {
    exportedAt: 1000,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [],
    routerConfig: { version: 1, defaultTier: 'fast', autoEscalateAfterFailures: 2, routes: [] },
  };
  assert.equal(isWorkspaceBundle(missingSchema), false);

  const missingExported = {
    schemaVersion: 1,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [],
    routerConfig: { version: 1, defaultTier: 'fast', autoEscalateAfterFailures: 2, routes: [] },
  };
  assert.equal(isWorkspaceBundle(missingExported), false);

  const missingRouter = {
    schemaVersion: 1,
    exportedAt: 1000,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [],
  };
  assert.equal(isWorkspaceBundle(missingRouter), false);
});

test('workspace bundle validators reject invalid router config', () => {
  const badTier = {
    schemaVersion: 1,
    exportedAt: 1000,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [],
    routerConfig: {
      version: 1,
      defaultTier: 'invalid-tier',
      autoEscalateAfterFailures: 2,
      routes: [{ id: 'r', provider: 'p', model: 'm', tier: 'fast', inputCostPerM: 0.35, outputCostPerM: 1.4, enabled: true, priority: 10, maxContextTokens: 128000 }],
    },
  };
  assert.equal(isWorkspaceBundle(badTier), false);

  const duplicateRoute = {
    schemaVersion: 1,
    exportedAt: 1000,
    budgets: { maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 },
    reflections: [],
    routerConfig: {
      version: 1,
      defaultTier: 'fast',
      autoEscalateAfterFailures: 2,
      routes: [
        { id: 'r1', provider: 'p1', model: 'm1', tier: 'fast', inputCostPerM: 0.35, outputCostPerM: 1.4, enabled: true, priority: 10, maxContextTokens: 128000 },
        { id: 'r1', provider: 'p2', model: 'm2', tier: 'fast', inputCostPerM: 0.35, outputCostPerM: 1.4, enabled: true, priority: 10, maxContextTokens: 128000 },
      ],
    },
  };
  assert.equal(isWorkspaceBundle(duplicateRoute), false);
});

test('bundle import summary validators accept valid payloads', () => {
  assert.equal(isBundleImportSummary({ dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 2 }), true);
  assert.equal(isBundleImportSummary({ dryRun: false, schemaVersion: 2, budgetsUpdated: false, reflectionsImported: 0, routesCount: 0 }), true);
  const parsed = parseBundleImportSummary({ dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 5, routesCount: 1 });
  assert.deepEqual(parsed, { dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 5, routesCount: 1 });
});

test('bundle import summary validators reject malformed payloads', () => {
  assert.equal(isBundleImportSummary({ dryRun: 'yes', schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 2 }), false);
  assert.equal(isBundleImportSummary({ dryRun: true }), false);
  assert.equal(isBundleImportSummary({ dryRun: true, schemaVersion: 'bad' }), false);
  assert.equal(isBundleImportSummary({ dryRun: true, schemaVersion: 1, budgetsUpdated: 'yes', reflectionsImported: 3, routesCount: 2 }), false);
  assert.equal(isBundleImportSummary({ dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 'bad', routesCount: 2 }), false);
  assert.equal(isBundleImportSummary({ dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 'bad' }), false);
});

test('route health stats validators accept valid payloads', () => {
  const validStats = {
    routeId: 'chutes-deepseek-v4.1-flash',
    calls: 10,
    errors: 2,
    errorRatePct: 20.0,
    emaLatencyMs: 450.5,
  };
  assert.equal(isRouteHealthStats(validStats), true);
  const parsed = parseRouteHealthStats(validStats);
  assert.deepEqual(parsed.routeId, 'chutes-deepseek-v4.1-flash');
  assert.deepEqual(parsed.calls, 10);
  assert.deepEqual(parsed.errors, 2);
  assert.deepEqual(parsed.errorRatePct, 20.0);
  assert.deepEqual(parsed.emaLatencyMs, 450.5);
});

test('route health stats validators reject malformed payloads', () => {
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: 1, errors: 1, errorRatePct: 0, emaLatencyMs: 0 }), true);
  assert.equal(isRouteHealthStats({ routeId: 123, calls: 1, errors: 1, errorRatePct: 0, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ calls: 1, errors: 1, errorRatePct: 0, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', errors: 1, errorRatePct: 0, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: -1, errors: 1, errorRatePct: 0, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: 1, errors: -1, errorRatePct: 0, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: 1, errors: 1, errorRatePct: -5, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: 1, errors: 1, errorRatePct: NaN, emaLatencyMs: 0 }), false);
  assert.equal(isRouteHealthStats({ routeId: 'r', calls: 1, errors: 1, errorRatePct: 0, emaLatencyMs: NaN }), false);
});

test('route health stats list validators accept and reject', () => {
  const validList = [
    { routeId: 'r1', calls: 5, errors: 1, errorRatePct: 20, emaLatencyMs: 100 },
    { routeId: 'r2', calls: 3, errors: 0, errorRatePct: 0, emaLatencyMs: 50 },
  ];
  assert.equal(isRouteHealthStatsList(validList), true);
  const parsed = parseRouteHealthStatsList(validList);
  assert.strictEqual(parsed.length, 2);
  assert.equal(parsed[0].routeId, 'r1');

  assert.equal(isRouteHealthStatsList([validList, {}]), false);
  assert.equal(isRouteHealthStatsList(null), false);
  assert.equal(isRouteHealthStatsList(undefined), false);
});

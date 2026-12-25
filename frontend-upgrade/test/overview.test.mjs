import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOverviewDate,
  formatOverviewTime,
  isUsageRecord,
  isUsageSummary,
  sortUsageRecords,
  usageBreakdown,
  usageRecordTokens,
} from '../src/overview.ts';

const record = {
  id: 'usage-1',
  workspaceId: 'company',
  agentId: 'atlas',
  model: 'gpt-test',
  taskId: 'task-1',
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 25,
  costUsd: 0.25,
  createdAt: 1000,
};

const bucket = {
  key: 'atlas',
  turns: 1,
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 25,
  costUsd: 0.25,
};

const summary = {
  workspaceId: 'company',
  turns: 1,
  inputTokens: 100,
  outputTokens: 50,
  cacheReadTokens: 25,
  totalTokens: 175,
  cacheHitPct: 12.5,
  totalCostUsd: 0.25,
  byAgent: [bucket],
  byModel: [bucket],
};

test('usage guards accept backend records and reject malformed values', () => {
  assert.equal(isUsageRecord(record), true);
  assert.equal(isUsageRecord({ ...record, workspaceId: '  ' }), false);
  assert.equal(isUsageRecord({ ...record, inputTokens: -1 }), false);
  assert.equal(isUsageRecord({ ...record, outputTokens: 1.5 }), false);
  assert.equal(isUsageRecord({ ...record, cacheReadTokens: Number.NaN }), false);
  assert.equal(isUsageRecord({ ...record, costUsd: -0.01 }), false);
  assert.equal(isUsageRecord({ ...record, createdAt: Number.POSITIVE_INFINITY }), false);
});

test('usage summary guards validate totals and buckets', () => {
  assert.equal(isUsageSummary(summary), true);
  assert.equal(isUsageSummary({ ...summary, workspaceId: '' }), false);
  assert.equal(isUsageSummary({ ...summary, turns: -1 }), false);
  assert.equal(isUsageSummary({ ...summary, cacheHitPct: -1 }), false);
  assert.equal(isUsageSummary({ ...summary, byAgent: [{ ...bucket, key: '' }] }), false);
  assert.equal(isUsageSummary({ ...summary, byModel: 'gpt-test' }), false);
  assert.equal(isUsageSummary({ ...summary, estimatedCacheSavingsUsd: 2.75 }), true);
  assert.equal(isUsageSummary({ ...summary, estimatedCacheSavingsUsd: -1 }), false);
});

test('usage ordering and token totals stay deterministic', () => {
  const newer = { ...record, id: 'usage-2', createdAt: 2000 };
  const older = { ...record, id: 'usage-1', createdAt: 1000 };
  assert.deepEqual(
    sortUsageRecords([older, newer]).map((item) => item.id),
    ['usage-2', 'usage-1'],
  );
  assert.equal(usageRecordTokens(record), 175);
  assert.equal(formatOverviewTime(Number.NaN), 'Unknown time');
  assert.equal(formatOverviewDate(Number.NaN), 'Today');
  assert.equal(formatOverviewDate(new Date(2025, 0, 28).getTime()), 'Tue, Jan 28, 2025');
});

test('usage breakdown sorts buckets and computes token share percentages', () => {
  const rows = usageBreakdown([
    { ...bucket, key: 'beta', turns: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 5, costUsd: 0.05 },
    { ...bucket, key: 'alpha', turns: 5, inputTokens: 60, outputTokens: 20, cacheReadTokens: 20, costUsd: 0.4 },
    { ...bucket, key: 'gamma', turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 },
  ]);
  assert.deepEqual(rows.map((row) => row.key), ['alpha', 'beta', 'gamma']);
  assert.deepEqual(rows.map((row) => row.tokens), [100, 20, 0]);
  assert.deepEqual(rows.map((row) => row.sharePct), [83.3, 16.7, 0]);
  assert.deepEqual(rows.map((row) => row.costUsd), [0.4, 0.05, 0]);
  assert.deepEqual(usageBreakdown([]), []);
  const turnOnly = usageBreakdown([
    { ...bucket, key: 'one', turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    { ...bucket, key: 'three', turns: 3, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  ]);
  assert.deepEqual(turnOnly.map((row) => row.key), ['three', 'one']);
  assert.deepEqual(turnOnly.map((row) => row.sharePct), [75, 25]);
});

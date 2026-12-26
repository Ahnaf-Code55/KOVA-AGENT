import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBackoffDelay } from '../src/hooks/useVisibilityPoll.ts';

test('computeBackoffDelay returns base delay when errorCount is zero or negative', () => {
  assert.equal(computeBackoffDelay(1000, 0, 16_000), 1000);
  assert.equal(computeBackoffDelay(3000, -2, 30_000), 3000);
  assert.equal(computeBackoffDelay(1500, Number.NaN, 15_000), 1500);
});

test('computeBackoffDelay doubles per error and caps at maxMs', () => {
  assert.equal(computeBackoffDelay(1000, 1, 16_000), 2000);
  assert.equal(computeBackoffDelay(1000, 2, 16_000), 4000);
  assert.equal(computeBackoffDelay(1000, 3, 16_000), 8000);
  assert.equal(computeBackoffDelay(1000, 4, 16_000), 16_000);
  assert.equal(computeBackoffDelay(1000, 10, 16_000), 16_000);
  assert.equal(computeBackoffDelay(1000, 100, 16_000), 16_000);
});

test('computeBackoffDelay handles invalid baseMs, maxMs below baseMs, and default cap', () => {
  assert.equal(computeBackoffDelay(0, 0, 5000), 1000);
  assert.equal(computeBackoffDelay(10_000, 2, 2000), 10_000);
  assert.equal(computeBackoffDelay(1000, 20), 60_000);
});

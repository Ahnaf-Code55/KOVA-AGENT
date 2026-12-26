import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDriftAt,
  createInitialDrift,
  findStackTarget,
  stackDepthOf,
} from '../src/components/snowToyLogic.ts';

test('snow toy drift initializes tapered mounds and clears cleanly under pointer', () => {
  const drift = createInitialDrift(20);
  assert.equal(drift.length, 20);
  assert.ok(drift[10] > drift[0]);
  const removed = clearDriftAt(drift, 0.5, 0.1, 2);
  assert.ok(removed > 0);
});

test('snowballs stack up to snowman depth and compute parent depth safely', () => {
  const base = { id: 1, x: 100, y: 100, r: 16, vy: 0, parentId: null };
  const mid = { id: 2, x: 100, y: 74, r: 12, vy: 0, parentId: 1 };
  const head = { id: 3, x: 102, y: 52, r: 9, vy: 0, parentId: null };
  const all = [base, mid, head];

  assert.equal(stackDepthOf(base, all), 1);
  assert.equal(stackDepthOf(mid, all), 2);
  const target = findStackTarget(head, all, 116);
  assert.equal(target?.id, 2);
});

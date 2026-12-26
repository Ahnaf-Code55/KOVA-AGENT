import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearDriftAt,
  createInitialDrift,
  findStackTarget,
  stackBounds,
  stackDepthOf,
  stackFits,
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

test('a realistic max stack plus hat stays inside a 116px canvas', () => {
  // Radii taper upward so the tallest realistic snowman fits: 20/16/12/9.
  const base = { id: 1, x: 300, y: 96, r: 20, vy: 0, parentId: null };
  const b2 = { id: 2, x: 300, y: 96 - 20 - 16 * 0.72, r: 16, vy: 0, parentId: 1 };
  const b3 = { id: 3, x: 300, y: b2.y - 16 - 12 * 0.72, r: 12, vy: 0, parentId: 2 };
  const head = { id: 4, x: 300, y: b3.y - 12 - 9 * 0.72, r: 9, vy: 0, parentId: 3 };
  const all = [base, b2, b3, head];

  const bounds = stackBounds(1, all, 600, 116);
  assert.ok(bounds.minY >= 0, `stack top must stay in canvas, minY=${bounds.minY}`);
  assert.ok(bounds.maxY <= 116, `stack bottom must stay in canvas, maxY=${bounds.maxY}`);
  assert.ok(bounds.minX >= 0 && bounds.maxX <= 600);
  assert.equal(stackDepthOf(head, all), 4);
  assert.equal(stackFits(1, all, 600, 116), true);
});

test('an oversized uniform stack is rejected rather than drawn overflowing', () => {
  // Four r=20 balls cannot fit in 116px even before the hat — must be refused.
  const base = { id: 1, x: 300, y: 96, r: 20, vy: 0, parentId: null };
  const b2 = { id: 2, x: 300, y: 96 - 20 - 20 * 0.72, r: 20, vy: 0, parentId: 1 };
  const b3 = { id: 3, x: 300, y: b2.y - 20 - 20 * 0.72, r: 20, vy: 0, parentId: 2 };
  const head = { id: 4, x: 300, y: b3.y - 20 - 20 * 0.72, r: 20, vy: 0, parentId: 3 };
  const all = [base, b2, b3, head];

  assert.equal(stackFits(1, all, 600, 116), false);
  const dragged = { id: 9, x: 300, y: b3.y - 20 - 20 * 0.72, r: 20, vy: 0, parentId: null };
  assert.equal(findStackTarget(dragged, all, 116, 600), null);
});

test('stackFits rejects a stack that would overflow the top or sides', () => {
  // Head near the top edge with a tall hat -> must not fit.
  const base = { id: 1, x: 300, y: 110, r: 20, vy: 0, parentId: null };
  const head = { id: 2, x: 300, y: 20, r: 20, vy: 0, parentId: 1 };
  assert.equal(stackFits(1, [base, head], 600, 116), false);

  // Ball near the left edge with wide twig arms -> must not fit horizontally.
  const edge = { id: 3, x: 20, y: 100, r: 20, vy: 0, parentId: null };
  assert.equal(stackFits(3, [edge], 600, 116), false);
});

test('findStackTarget refuses a target whose stack would overflow', () => {
  const base = { id: 1, x: 300, y: 108, r: 20, vy: 0, parentId: null };
  const dragged = { id: 9, x: 300, y: 60, r: 20, vy: 0, parentId: null };
  // Landing on base at y=108 would put the hat above the canvas.
  assert.equal(findStackTarget(dragged, [base], 116, 600), null);
});

test('stack target checks the snapped position and the entire stack', () => {
  const base = { id: 1, x: 300, y: 96, r: 20, vy: 0, parentId: null };
  const middle = { id: 2, x: 300, y: 64.48, r: 16, vy: 0, parentId: 1 };
  const top = { id: 3, x: 300, y: 39.84, r: 12, vy: 0, parentId: 2 };
  const dragged = { id: 4, x: 310, y: 30, r: 9, vy: 0, parentId: null };
  assert.equal(findStackTarget(dragged, [base, middle, top, dragged], 116, 600)?.id, 3);
});

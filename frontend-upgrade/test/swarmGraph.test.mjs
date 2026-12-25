import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSwarmZoom,
  detectSeqGaps,
  layoutSwarmDag,
  normalizeSwarmEvent,
  sanitizeSwarmLabel,
} from '../src/swarmGraph.ts';

test('clampSwarmZoom bounds zoom levels cleanly', () => {
  assert.equal(clampSwarmZoom(0.1), 0.75);
  assert.equal(clampSwarmZoom(1.25), 1.25);
  assert.equal(clampSwarmZoom(5), 1.5);
  assert.equal(clampSwarmZoom(Number.NaN), 1);
});

test('out-of-order replay sorts deterministically by seq', () => {
  const events = [
    normalizeSwarmEvent({ id: 5, seq: 5, ts: 5000, kind: 'task_finished', actor: 'kova-lead', payload: {} }),
    normalizeSwarmEvent({ id: 2, seq: 2, ts: 2000, kind: 'task_started', actor: 'kova-lead', payload: {} }),
  ].filter(Boolean);
  const layout = layoutSwarmDag(events, 'all');
  assert.deepEqual(layout.nodes.map(n => n.seq), [2, 5]);
  assert.deepEqual(layout.gaps, [{ afterSeq: 2, beforeSeq: 5, missingCount: 2 }]);
});

test('sanitizeSwarmLabel strips angle brackets and control chars and bounds length', () => {
  assert.equal(sanitizeSwarmLabel('<script>alert(1)</script>\x07ok', 16), 'scriptalert(1)/s');
  assert.equal(sanitizeSwarmLabel('  kova-lead  '), 'kova-lead');
});

test('50+ event replay trace detects sequence gap, breaker trip, and lays out DAG deterministically', () => {
  const rawTrace = [];
  for (let i = 1; i <= 55; i += 1) {
    if (i === 23) continue; // deliberate missing seq gap
    rawTrace.push({
      id: i,
      seq: i,
      ts: 1735000000000 + i * 1000,
      kind: i === 40 ? 'breaker_tripped' : i === 1 ? 'task_started' : i % 5 === 0 ? 'handoff_write' : i % 3 === 0 ? 'lease_claimed' : 'task_finished',
      actor: i % 2 === 0 ? 'worker-a' : 'kova-lead',
      parentId: i > 1 && i % 2 === 0 ? 'kova-lead' : null,
      payload: { taskId: `t-${i}` },
    });
  }
  const normalized = rawTrace.map(normalizeSwarmEvent).filter(Boolean);
  assert.equal(normalized.length, 54);
  const gaps = detectSeqGaps(normalized);
  assert.deepEqual(gaps, [{ afterSeq: 22, beforeSeq: 24, missingCount: 1 }]);

  const layout = layoutSwarmDag(normalized, 'all');
  assert.equal(layout.nodes.length, 54);
  assert.ok(layout.edges.length > 10);
  const breakerOnly = layoutSwarmDag(normalized, 'breaker');
  assert.equal(breakerOnly.nodes.length, 1);
  assert.equal(breakerOnly.nodes[0].seq, 40);
  assert.equal(breakerOnly.nodes[0].severity, 'critical');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSeqGaps,
  layoutSwarmDag,
  normalizeSwarmEvent,
  sanitizeSwarmLabel,
} from '../src/swarmGraph.ts';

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

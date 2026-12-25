import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFlamegraphSegments, detectRunawayAlerts } from '../src/costFlamegraph.ts';

test('normal coding session triggers zero runaway alerts and builds normalized shares', () => {
  const normal = [
    { agentId: 'kova-lead', model: 'deepseek-flash', inputTokens: 1200, outputTokens: 300, costUsd: 0.002, createdAt: 10_000 },
    { agentId: 'kova-lead', model: 'deepseek-flash', inputTokens: 1800, outputTokens: 420, costUsd: 0.003, createdAt: 40_000 },
    { agentId: 'worker-b', model: 'sonnet', inputTokens: 900, outputTokens: 200, costUsd: 0.005, createdAt: 70_000 },
  ];
  assert.deepEqual(detectRunawayAlerts(normal), []);

  const segs = buildFlamegraphSegments([
    { key: 'kova-lead', turns: 2, inputTokens: 3000, outputTokens: 720, costUsd: 0.005 },
    { key: 'worker-b', turns: 1, inputTokens: 900, outputTokens: 200, costUsd: 0.005 },
  ]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].sharePct, 50);
});

test('runaway identical loop triggers warn at 3 and tripped at 6', () => {
  const loop = Array.from({ length: 6 }, (_, i) => ({
    agentId: 'stuck-agent',
    model: 'flash',
    inputTokens: 500,
    outputTokens: 100,
    costUsd: 0.001,
    createdAt: 1_000 + i * 500,
  }));
  const alerts = detectRunawayAlerts(loop);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].severity, 'warn');
  assert.equal(alerts[1].severity, 'tripped');
});

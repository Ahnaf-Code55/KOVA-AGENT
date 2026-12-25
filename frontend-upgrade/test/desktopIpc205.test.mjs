import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bundleImportPayload,
  isBundleImportSummary,
  isRouteHealthStats,
  isScheduledMission,
  parseRouteHealthStats,
  parseScheduledMission,
  schedulerDuePayload,
  schedulerTogglePayload,
  schedulerUpsertPayload,
} from '../src/desktopIpc.ts';

// Issue #205 regression coverage: the exact camelCase IPC payloads the
// desktop integrations (#184 bundles/router health, #192 scheduler) send,
// plus validators for the merged backend response shapes.

test('bundle import payload uses camelCase bundleJson/dryRun keys', () => {
  assert.deepEqual(bundleImportPayload('{"a":1}', true), { bundleJson: '{"a":1}', dryRun: true });
  assert.deepEqual(Object.keys(bundleImportPayload('x', false)).sort(), ['bundleJson', 'dryRun']);
});

test('scheduler payloads use the exact command argument names', () => {
  assert.deepEqual(
    schedulerUpsertPayload({ id: 'm1', name: 'M', prompt: 'P', expression: 'daily at 09:00' }),
    { id: 'm1', name: 'M', prompt: 'P', expression: 'daily at 09:00' },
  );
  assert.deepEqual(
    schedulerUpsertPayload({ id: 'm1', name: 'M', prompt: 'P', expression: 'every 15m', target: 'job_queue' }),
    { id: 'm1', name: 'M', prompt: 'P', expression: 'every 15m', target: 'job_queue' },
  );
  assert.deepEqual(schedulerTogglePayload('m1', true), { id: 'm1', paused: true });
  assert.deepEqual(schedulerDuePayload(1735000000000), { nowMs: 1735000000000, advance: false });
  assert.deepEqual(schedulerDuePayload(1735000000000, true), { nowMs: 1735000000000, advance: true });
});

test('router health stats validator matches the Rust shape', () => {
  const good = { routeId: 'fast', calls: 12, errors: 1, errorRatePct: 8.3, emaLatencyMs: 42.5 };
  assert.equal(isRouteHealthStats(good), true);
  const snakeOnly = { ...good, route_id: 'fast' };
  delete snakeOnly.routeId;
  assert.equal(isRouteHealthStats(snakeOnly), false);
  assert.equal(isRouteHealthStats({ ...good, calls: '12' }), false);
  assert.deepEqual(parseRouteHealthStats([good, { nope: true }]), [good]);
  assert.throws(() => parseRouteHealthStats({ routeId: 'fast' }), /Malformed router health/);
});

test('scheduled mission validator matches the Rust shape', () => {
  const mission = {
    id: 'morning-brief',
    name: 'Morning brief',
    prompt: 'Summarize relay',
    schedule: {
      raw: 'weekdays at 08:30',
      kind: 'weekdays',
      intervalSecs: null,
      hour: 8,
      minute: 30,
      weekday: null,
      summary: 'Weekdays at 08:30 UTC',
    },
    target: 'notification',
    paused: false,
    nextRunMs: 1735038600000,
    updatedAt: 1735000000000,
  };
  assert.equal(isScheduledMission(mission), true);
  assert.equal(parseScheduledMission(mission), mission);
  const snakeMission = { ...mission, next_run_ms: 1 };
  delete snakeMission.nextRunMs;
  assert.equal(isScheduledMission(snakeMission), false);
  assert.throws(() => parseScheduledMission(null), /Malformed scheduled mission/);
});

test('bundle import summary validator matches the Rust shape', () => {
  assert.equal(isBundleImportSummary({
    dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 5,
  }), true);
  assert.equal(isBundleImportSummary({
    dry_run: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 5,
  }), false);
});

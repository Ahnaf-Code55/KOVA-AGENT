import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bundleImportPayload,
  isBundleImportSummary,
  isRouteHealthStats,
  parseRouteHealthStats,
} from '../src/desktopIpc.ts';

// Issue #205 regression coverage: the exact camelCase IPC payloads the
// desktop integrations (#184 bundles/router health, #192 scheduler) send,
// plus validators for the merged backend response shapes.

test('bundle import payload uses camelCase bundleJson/dryRun keys', () => {
  assert.deepEqual(bundleImportPayload('{"a":1}', true), { bundleJson: '{"a":1}', dryRun: true });
  assert.deepEqual(Object.keys(bundleImportPayload('x', false)).sort(), ['bundleJson', 'dryRun']);
});

test('bundle import summary validator matches the Rust shape', () => {
  assert.equal(isBundleImportSummary({
    dryRun: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 5,
  }), true);
  assert.equal(isBundleImportSummary({
    dry_run: true, schemaVersion: 1, budgetsUpdated: true, reflectionsImported: 3, routesCount: 5,
  }), false);
});

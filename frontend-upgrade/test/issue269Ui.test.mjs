import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatExtensionPairing,
  parseExtensionBridgeStatus,
} from '../src/extensionPairing.ts';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('extension pairing status parser only accepts a boolean connected flag', () => {
  assert.deepEqual(parseExtensionBridgeStatus({ connected: true, lastPollMs: 123 }), { connected: true, lastPollMs: 123 });
  assert.deepEqual(parseExtensionBridgeStatus({ connected: false, lastPollMs: null }), { connected: false, lastPollMs: null });
  assert.deepEqual(parseExtensionBridgeStatus({ connected: false, lastPollMs: -5 }), { connected: false, lastPollMs: null });
  assert.throws(() => parseExtensionBridgeStatus(null), /malformed/i);
  assert.throws(() => parseExtensionBridgeStatus({ connected: 'yes' }), /malformed/i);
});

test('extension pairing payload carries daemon URL and memory-only token', () => {
  const pairing = formatExtensionPairing('http://127.0.0.1:48129///', '  abc123  ');
  assert.deepEqual(JSON.parse(pairing), { daemonUrl: 'http://127.0.0.1:48129', token: 'abc123' });
  assert.throws(() => formatExtensionPairing('http://127.0.0.1:48129', '   '), /pairing/i);
});

test('Settings Daemon exposes Copy extension pairing and companion status without rendering the token', () => {
  const src = read('../src/screens/settings/SettingsServicesPanels.tsx');
  assert.match(src, /Copy extension pairing/);
  assert.match(src, /Companion connected/);
  assert.match(src, /Not connected/);
  assert.match(src, /extension_bridge_status/);
  assert.match(src, /formatExtensionPairing/);
  assert.doesNotMatch(src, /daemonToken\.slice/);
  assert.doesNotMatch(src, /\{daemonToken\}/);
  assert.doesNotMatch(src, /localStorage\.setItem\([^)]*token/i);
});

test('Settings General offers Run setup wizard and wires the callback', () => {
  const src = read('../src/screens/Settings.tsx');
  assert.match(src, /Run setup wizard/);
  assert.match(src, /onRunSetupWizard/);
  assert.match(src, /onClick=\{onRunSetupWizard\}/);
});

test('RelayChat resets peer digest and trust when workspace or room changes', () => {
  const src = read('../src/screens/RelayChat.tsx');
  assert.match(src, /useEffect\(\(\) => \{\s*setPeerDigest\(''\);\s*setPeerTrust\('unverified'\);\s*setPairingOpen\(false\);\s*\}, \[workspaceId, selectedRoom\]\);/);
});

test('Governor router polish: message outside error alert, router-only retry, no Refreshing. typo', () => {
  const src = read('../src/screens/Governor.tsx');
  const routerAlert = src.match(/\{routerError && <div className="ops-alert" role="alert">[\s\S]*?<\/div>\}/)?.[0] ?? '';
  assert.ok(routerAlert.includes('Retry router'), 'router failures keep the Retry router action');
  assert.ok(!routerAlert.includes('routerMessage'), 'routerMessage stays outside the routerError alert');
  assert.match(src, /\{routerMessage && <p className="ops-success" role="status">\{routerMessage\}<\/p>\}/);
  assert.doesNotMatch(src, /'Refreshing\.'/);
  assert.match(src, /invoke<unknown>\('router_config_write', \{ config \}\)/);
  assert.match(src, /invoke<unknown>\('scheduler_list'\)/);
  // Routines load on mount with the live desktop data.
  assert.match(src, /useEffect\(\(\) => \{\s*if \(!available\) return;\s*void loadRoutines\(\);\s*\}, \[available\]\);/);
  // Other router tools keep their own error surfaces instead of the router alert.
  for (const state of ['selectError', 'estimateError', 'cardError', 'retryPlanError']) {
    assert.match(src, new RegExp(`set${state[0].toUpperCase()}${state.slice(1)}\\(''\\)`));
  }
});

test('PromptBar measures a vertical bound for upward menus so they never clip off-screen', () => {
  const src = read('../src/components/PromptBar.tsx');
  assert.match(src, /root\.style\.setProperty\('--pb-bounds'/);
  assert.match(src, /root\.style\.removeProperty\('--pb-bounds'\)/);
});

test('Governor saves the full backend RouterConfig with its RouteConfig[] routes array', () => {
  const src = read('../src/screens/Governor.tsx');
  assert.match(src, /const config: RouterConfig = \{\s*\.\.\.routerConfig,\s*routes: editedRoutes\.map\(route => \(\{ \.\.\.route \}\)\),\s*\};/);
  assert.match(src, /routerConfig\.routes\.map\(route =>/);
  assert.doesNotMatch(src, /Object\.entries\(routerConfig\.routes\)/);
  assert.doesNotMatch(src, /Object\.entries\(editedRoutes\)/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SSE_HEALTH_URL,
  WIZARD_DONE_KEY,
  WIZARD_STEPS,
  canGoBack,
  clampWizardStep,
  classifySseHealthResponse,
  hasCompletedWizard,
  isLastWizardStep,
  markWizardCompleted,
  nextWizardStep,
  parseCliStatusResponse,
  parseHarnessHomeResponse,
  parseSseHealthResponse,
  prevWizardStep,
  resetWizardCompletion,
  wizardProgressPct,
} from '../src/firstRunWizardLogic.ts';

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    values,
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

test('completion-flag helpers use safe storage and handle unavailable storage', () => {
  const storage = memoryStorage();
  assert.equal(WIZARD_DONE_KEY, 'kova-first-run-wizard-done');
  assert.equal(hasCompletedWizard(storage), false);

  assert.equal(markWizardCompleted(storage), true);
  assert.equal(storage.values.get(WIZARD_DONE_KEY), 'true');
  assert.equal(hasCompletedWizard(storage), true);

  assert.equal(resetWizardCompletion(storage), true);
  assert.equal(storage.values.get(WIZARD_DONE_KEY), 'false');
  assert.equal(hasCompletedWizard(storage), false);

  // Unexpected values do not falsely mark completion.
  assert.equal(hasCompletedWizard(memoryStorage({ [WIZARD_DONE_KEY]: 'yes' })), false);

  // Throwing and missing storage degrade cleanly.
  const broken = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
  };
  assert.equal(hasCompletedWizard(broken), false);
  assert.equal(markWizardCompleted(broken), false);
  assert.equal(resetWizardCompletion(broken), false);
  assert.equal(hasCompletedWizard(null), false);
});

test('parseCliStatusResponse validates, sanitizes, deduplicates, and summarizes entries', () => {
  const malformed = parseCliStatusResponse({ name: 'git', available: true });
  assert.deepEqual(malformed, {
    valid: false,
    items: [],
    availableCount: 0,
    missingCount: 0,
    totalCount: 0,
  });

  const parsed = parseCliStatusResponse([
    { name: 'claude', available: true },
    { name: 'claude', available: false }, // duplicate ignored
    { name: 'codex', available: false },
    { name: ' <git>\u0007 ', available: true },
    { name: '', available: true }, // empty ignored
    { name: 'node', available: 'yes' }, // bad type ignored
    null,
  ]);

  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.items, [
    { name: 'claude', available: true },
    { name: 'codex', available: false },
    { name: 'git', available: true },
  ]);
  assert.equal(parsed.availableCount, 2);
  assert.equal(parsed.missingCount, 1);
  assert.equal(parsed.totalCount, 3);
});

test('parseHarnessHomeResponse validates ok, path, and created fields', () => {
  assert.deepEqual(
    parseHarnessHomeResponse({ ok: true, path: '/home/dev/.kova', created: true }),
    { ok: true, path: '/home/dev/.kova', created: true },
  );
  assert.equal(parseHarnessHomeResponse({ ok: false, path: '/home/dev/.kova', created: false }), null);
  assert.equal(parseHarnessHomeResponse({ ok: true, path: '   ', created: true }), null);
  assert.equal(parseHarnessHomeResponse({ ok: true, path: '/home/dev/.kova' }), null);
  assert.equal(parseHarnessHomeResponse(null), null);
});

test('parseSseHealthResponse and classifySseHealthResponse handle ready, offline, and malformed states', () => {
  assert.equal(SSE_HEALTH_URL, 'http://127.0.0.1:48125/health');

  const valid = parseSseHealthResponse({
    ok: true,
    running: true,
    port: 48125,
    subscribers: 2,
    buffered: 5,
    droppedEvents: 0,
  });
  assert.deepEqual(valid, {
    ok: true,
    running: true,
    port: 48125,
    subscribers: 2,
    buffered: 5,
    droppedEvents: 0,
  });

  // Optional counters default to 0 when omitted.
  assert.deepEqual(parseSseHealthResponse({ ok: true, running: true, port: 48125 }), {
    ok: true,
    running: true,
    port: 48125,
    subscribers: 0,
    buffered: 0,
    droppedEvents: 0,
  });

  assert.equal(parseSseHealthResponse({ ok: true, running: true, port: 0 }), null);
  assert.equal(parseSseHealthResponse({ ok: true, running: true, port: 70000 }), null);
  assert.equal(parseSseHealthResponse({ ok: true, running: true, port: 48125, subscribers: -1 }), null);
  assert.equal(parseSseHealthResponse('ok'), null);

  const ready = classifySseHealthResponse(true, 200, valid);
  assert.equal(ready.state, 'ready');
  assert.match(ready.message, /48125/);
  assert.match(ready.detail, /2 subscribers/);

  const stopped = classifySseHealthResponse(true, 200, { ok: true, running: false, port: 48125 });
  assert.equal(stopped.state, 'offline');
  assert.match(stopped.detail, /Live dashboard/);

  const httpDown = classifySseHealthResponse(false, 503, null);
  assert.equal(httpDown.state, 'offline');
  assert.match(httpDown.message, /503/);

  const badBody = classifySseHealthResponse(true, 200, { hello: 'world' });
  assert.equal(badBody.state, 'error');
});

test('step progression helpers cover bounds and progress percentages', () => {
  assert.equal(WIZARD_STEPS.length, 3);
  assert.deepEqual(WIZARD_STEPS.map((s) => s.id), ['clis', 'home', 'sse']);

  assert.equal(clampWizardStep(-4), 0);
  assert.equal(clampWizardStep(Number.NaN), 0);
  assert.equal(clampWizardStep(1.9), 1);
  assert.equal(clampWizardStep(9), 2);

  assert.equal(canGoBack(0), false);
  assert.equal(canGoBack(1), true);
  assert.equal(canGoBack(2), true);

  assert.equal(isLastWizardStep(0), false);
  assert.equal(isLastWizardStep(1), false);
  assert.equal(isLastWizardStep(2), true);

  assert.equal(nextWizardStep(0), 1);
  assert.equal(nextWizardStep(1), 2);
  assert.equal(nextWizardStep(2), 2);

  assert.equal(prevWizardStep(2), 1);
  assert.equal(prevWizardStep(1), 0);
  assert.equal(prevWizardStep(0), 0);

  assert.equal(wizardProgressPct(0), 33);
  assert.equal(wizardProgressPct(1), 67);
  assert.equal(wizardProgressPct(2), 100);
});

test('wizard component and styles enforce accessibility, tokens, safe storage, and no API key prompts', () => {
  const tsx = readFileSync(new URL('../src/FirstRunWizard.tsx', import.meta.url), 'utf8');
  const logic = readFileSync(new URL('../src/firstRunWizardLogic.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/firstRunWizard.css', import.meta.url), 'utf8');

  for (const source of [tsx, logic]) {
    assert.doesNotMatch(source, /\blocalStorage\b/);
    assert.doesNotMatch(source, /api\s*key/i);
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML\b|\beval\s*\(/);
  }
  assert.match(tsx, /role="dialog"/);
  assert.match(tsx, /aria-modal="true"/);
  assert.match(tsx, /event\.key === 'Escape'/);
  assert.match(tsx, /event\.key !== 'Tab'/);
  assert.match(tsx, /invoke<unknown>\('harness_cli_status'\)/);
  assert.match(tsx, /invoke<unknown>\('ensure_harness_home'\)/);
  assert.match(tsx, /Skip setup/);
  assert.match(tsx, /Retry step/);

  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  for (const token of ['--surface', '--line', '--text', '--accent', '--bg', '--muted']) {
    assert.match(css, new RegExp(`var\\(${token}`), `missing ${token}`);
  }
});

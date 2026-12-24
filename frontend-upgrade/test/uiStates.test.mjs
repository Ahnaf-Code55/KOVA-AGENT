import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skeletonKeys } from '../src/uiStateHelpers.ts';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('skeletonKeys clamps counts and returns deterministic indices', () => {
  assert.deepEqual(skeletonKeys(0), [0]);
  assert.deepEqual(skeletonKeys(-5), [0]);
  assert.deepEqual(skeletonKeys(Number.NaN), [0]);
  assert.deepEqual(skeletonKeys(2.9), [0, 1]);
  assert.deepEqual(skeletonKeys(4), [0, 1, 2, 3]);
  assert.equal(skeletonKeys(100).length, 12);
  assert.equal(skeletonKeys(Infinity).length, 1);
});

test('primitives expose accessible status roles and respect reduced motion in CSS', () => {
  const component = source('../src/UiStates.tsx');
  const css = source('../src/uiStates.css');

  assert.match(component, /export function LoadingSkeleton/);
  assert.match(component, /export function EmptyState/);
  assert.match(component, /role="status" aria-live="polite"/);
  assert.match(component, /aria-hidden="true"/);
  assert.match(component, /data-ui-state="loading"/);
  assert.match(component, /data-ui-state="empty"/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.ui-skeleton\s*\{[^}]*animation: none;/s);
  assert.match(css, /var\(--hover, #eceef2\)/);
  assert.match(css, /var\(--soft, #dce6f8\)/);
  assert.match(css, /\[data-theme=dark\]|--text\)|--line\)/);
});

test('Relay, Live, Governor and Evals adopt the reusable primitives', () => {
  for (const name of ['RelayChat', 'LiveDashboard', 'Governor', 'Evals']) {
    const screen = source(`../src/screens/${name}.tsx`);
    assert.match(screen, /from '\.\.\/UiStates'/, `${name} imports primitives`);
    assert.match(screen, /<LoadingSkeleton\b/, `${name} uses LoadingSkeleton`);
    assert.match(screen, /<EmptyState\b/, `${name} uses EmptyState`);
  }
});

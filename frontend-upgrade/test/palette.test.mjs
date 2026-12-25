import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PALETTE_GROUPS,
  buildDefaultPaletteEntries,
  clampPaletteIndex,
  filterPaletteEntries,
  groupPaletteEntries,
  resolvePaletteSelection,
} from '../src/commandPaletteActions.ts';
import { nextPaletteIndex } from '../src/paletteNavigation.ts';

const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
const declarations = block => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, key, value]) => [key, value]));
const light = declarations(css.split(':root {')[1].split('\n}')[0]);
const dark = { ...light, ...declarations(css.split('[data-theme="dark"] {')[1].split('\n}')[0]) };
function resolve(tokens, key) {
  const value = tokens[key];
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? resolve(tokens, ref[1]) : value;
}
function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map(channel => {
    const n = parseInt(channel, 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('KOVA palette and readable text pairs hold in both themes', () => {
  assert.deepEqual(['50','100','200','300','400','500','600'].map(n => light['--blue-' + n]),
    ['#edf2fb','#e2eafc','#d7e3fc','#ccdbfd','#c1d3fe','#b6ccfe','#abc4ff']);
  for (const tokens of [light, dark]) {
    for (const surface of ['--bg', '--surface', '--soft', '--shell-active']) {
      assert.ok(contrast(resolve(tokens, '--focus'), resolve(tokens, surface)) >= 3, 'focus ring on ' + surface);
    }
    for (const [ink, surface] of [['--text','--bg'], ['--muted','--surface'], ['--accent-ink','--accent'], ['--shell-muted','--sidebar'], ['--shell-mark','--shell-active']]) {
      assert.ok(contrast(resolve(tokens, ink), resolve(tokens, surface)) >= 4.5, ink + ' on ' + surface);
    }
  }
});

test('buildDefaultPaletteEntries groups Navigate, Actions, and Theme with required quick actions', () => {
  const entries = buildDefaultPaletteEntries(['KOVA Agent', 'Relay chat', 'Governor', 'Relay chat', '  ']);
  const groups = groupPaletteEntries(entries);
  assert.deepEqual(groups.map(section => section.group), [...PALETTE_GROUPS]);

  const navLabels = groups.find(section => section.group === 'Navigate')?.items.map(item => item.label);
  assert.deepEqual(navLabels, ['KOVA Agent', 'Relay chat', 'Governor']);

  const actionIds = entries.filter(item => item.group === 'Actions').map(item => item.id);
  assert.deepEqual(actionIds, [
    'relay-start',
    'relay-stop',
    'view-refresh',
    'eval-run-context',
    'checkpoint-save',
    'shortcuts-open',
  ]);
  const themeIds = entries.filter(item => item.group === 'Theme').map(item => item.id);
  assert.deepEqual(themeIds, ['theme-toggle']);

  const stopRelay = entries.find(item => item.id === 'relay-stop');
  assert.equal(stopRelay?.destructive, true);

  const fallbackEntries = buildDefaultPaletteEntries(['KOVA Agent']);
  assert.ok(fallbackEntries.some(item => item.id === 'jump-relay-chat' && item.section === 'Relay chat' && item.group === 'Navigate'));
  assert.ok(fallbackEntries.some(item => item.id === 'jump-governor' && item.section === 'Governor' && item.group === 'Navigate'));
});

test('filterPaletteEntries matches labels, groups, descriptions, and multi-word keywords', () => {
  const entries = buildDefaultPaletteEntries(['KOVA Agent', 'Relay chat', 'Governor']);
  assert.equal(filterPaletteEntries(entries, '   ').length, entries.length);

  assert.deepEqual(filterPaletteEntries(entries, 'stop relay').map(item => item.id), ['relay-stop']);
  assert.deepEqual(filterPaletteEntries(entries, 'relay stop').map(item => item.id), ['relay-stop']);
  assert.deepEqual(filterPaletteEntries(entries, 'dark theme').map(item => item.id), ['theme-toggle']);
  assert.deepEqual(filterPaletteEntries(entries, 'context eval').map(item => item.id), ['eval-run-context']);
  assert.ok(filterPaletteEntries(entries, 'jump to relay').some(item => item.section === 'Relay chat'));
  assert.ok(filterPaletteEntries(entries, 'jump to governor').some(item => item.section === 'Governor'));
  assert.deepEqual(filterPaletteEntries(entries, 'no-such-command-xyz'), []);
});

test('resolvePaletteSelection guards destructive actions until confirmed', () => {
  const entries = buildDefaultPaletteEntries(['KOVA Agent']);
  const startRelay = entries.find(item => item.id === 'relay-start');
  const stopRelay = entries.find(item => item.id === 'relay-stop');

  assert.deepEqual(resolvePaletteSelection(undefined, null), { status: 'noop' });
  assert.equal(resolvePaletteSelection(startRelay, null).status, 'execute');
  assert.equal(resolvePaletteSelection(stopRelay, null).status, 'confirm');
  assert.equal(resolvePaletteSelection(stopRelay, 'other-action').status, 'confirm');
  assert.equal(resolvePaletteSelection(stopRelay, 'relay-stop').status, 'execute');
});

test('clampPaletteIndex and nextPaletteIndex keep keyboard selection within bounds', () => {
  assert.equal(clampPaletteIndex(0, 0), 0);
  assert.equal(clampPaletteIndex(4, 0), 0);
  assert.equal(clampPaletteIndex(-3, 5), 0);
  assert.equal(clampPaletteIndex(2, 5), 2);
  assert.equal(clampPaletteIndex(99, 5), 4);
  assert.equal(clampPaletteIndex(Number.NaN, 5), 0);

  assert.equal(nextPaletteIndex(clampPaletteIndex(99, 4), 1, 4), 0);
  assert.equal(nextPaletteIndex(clampPaletteIndex(-2, 4), -1, 4), 3);
  assert.equal(nextPaletteIndex(clampPaletteIndex(1, 0), 1, 0), 0);
});

test('CommandPalette component keeps grouped listbox, confirmation dialog, and optional props', () => {
  const component = readFileSync(new URL('../src/CommandPalette.tsx', import.meta.url), 'utf8');
  const paletteCss = readFileSync(new URL('../src/palette.css', import.meta.url), 'utf8');
  assert.match(component, /onAction\?: \(actionId: string\) => void/);
  assert.match(component, /statusMessage\?: string/);
  assert.match(component, /role="group"/);
  assert.match(component, /role="alertdialog"/);
  assert.match(component, /aria-activedescendant=/);
  assert.match(paletteCss, /\.palette-group-label/);
  assert.match(paletteCss, /\.palette-confirm/);
  assert.match(paletteCss, /\[data-theme="dark"\] \.palette-confirm-submit/);
});

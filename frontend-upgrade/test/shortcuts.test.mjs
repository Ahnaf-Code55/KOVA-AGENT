import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isEditableTarget, isShortcutsHelpTrigger } from '../src/shortcuts.ts';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

const target = (tagName, extra = {}) => ({ tagName, ...extra });

test('isEditableTarget ignores non-editable elements and detects input, textarea, select and contenteditable', () => {
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget(undefined), false);
  assert.equal(isEditableTarget(target('BUTTON')), false);
  assert.equal(isEditableTarget(target('DIV')), false);
  assert.equal(isEditableTarget(target('INPUT')), true);
  assert.equal(isEditableTarget(target('textarea')), true);
  assert.equal(isEditableTarget(target('SELECT')), true);
  assert.equal(isEditableTarget(target('DIV', { isContentEditable: true })), true);
  assert.equal(isEditableTarget(target('DIV', { closest: () => ({}) })), true);
  assert.equal(isEditableTarget(target('DIV', { closest: () => null })), false);
});

test('shortcut guard triggers on ? outside inputs and Cmd/Ctrl+/ anywhere', () => {
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('BODY') }), true);
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('BUTTON') }), true);
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('INPUT') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('TEXTAREA') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('SELECT') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '?', target: target('DIV', { isContentEditable: true }) }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '?', shiftKey: true, target: target('BODY') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '?', isComposing: true, target: target('BODY') }), false);

  assert.equal(isShortcutsHelpTrigger({ key: '/', metaKey: true, target: target('INPUT') }), true);
  assert.equal(isShortcutsHelpTrigger({ key: '/', ctrlKey: true, target: target('TEXTAREA') }), true);
  assert.equal(isShortcutsHelpTrigger({ key: '/', ctrlKey: true, shiftKey: true, target: target('BODY') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: '/', target: target('BODY') }), false);
  assert.equal(isShortcutsHelpTrigger({ key: 'k', metaKey: true, target: target('BODY') }), false);
});

test('overlay traps focus, restores focus, closes on Escape/backdrop and respects reduced motion', () => {
  const component = source('../src/ShortcutsHelp.tsx');
  const css = source('../src/shortcuts.css');
  const main = source('../src/main.tsx');

  assert.match(component, /role="dialog" aria-modal="true"/);
  assert.match(component, /event\.key === 'Escape'/);
  assert.match(component, /event\.key !== 'Tab'/);
  assert.match(component, /previousFocus\.current\?\.focus\(\)/);
  assert.match(component, /event\.target === event\.currentTarget/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /animation: none;/);
  assert.match(main, /isShortcutsHelpTrigger\(e\)/);
  assert.match(main, /<ShortcutsHelp/);
});

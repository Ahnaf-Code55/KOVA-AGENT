import test from 'node:test';
import assert from 'node:assert/strict';
import { NAV_GROUPS, navItemFor, sections } from '../src/navigation.ts';

const EXPECTED = [
  'Overview',
  'Workspaces',
  'AI Team',
  'Tasks',
  'Meetings',
  'People',
  'Relay chat',
  'Live dashboard',
  'Governor',
  'Evals',
  'Diagnostics',
  'Checkpoints',
  'Vault',
  'Workspace settings',
];

test('navigation metadata covers every app section once', () => {
  assert.deepEqual([...sections].sort(), [...EXPECTED].sort());
  assert.equal(new Set(sections).size, sections.length);
  assert.ok(NAV_GROUPS.every((group) => group.items.length > 0));
  assert.ok(NAV_GROUPS.every((group) => group.items.every((item) => item.icon && item.hint)));
});

test('navigation lookup returns section icons and hints', () => {
  assert.equal(navItemFor('AI Team')?.icon, 'sparkle');
  assert.equal(navItemFor('Tasks')?.icon, 'check-square');
  assert.equal(navItemFor('unknown'), undefined);
});

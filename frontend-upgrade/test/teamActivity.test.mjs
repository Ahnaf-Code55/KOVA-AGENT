import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatControlLevelLabel,
  formatPresenceLabel,
  mergeTeamDisplayMembers,
  parseTeamActivity,
  parseTeamMembers,
  parseTeamPresence,
  slugMemberId,
} from '../src/teamActivityLogic.ts';

test('team activity parsers enforce workspace scoping and reject invalid rows', () => {
  const members = parseTeamMembers([
    { workspaceId: 'company', id: 'rahat', displayName: 'Rahat', controlLevel: 'task-requests', pinnedAt: 10 },
    { workspaceId: 'personal', id: 'other', displayName: 'Other', controlLevel: 'observer', pinnedAt: 20 },
    { workspaceId: 'company', id: '../bad', displayName: 'Bad', controlLevel: 'observer', pinnedAt: 30 },
    { workspaceId: 'company', id: 'bad-role', displayName: 'Role', controlLevel: 'superadmin', pinnedAt: 40 },
  ], 'company');
  assert.equal(members.length, 1);
  assert.equal(members[0].id, 'rahat');

  const activity = parseTeamActivity([
    { id: 1, workspaceId: 'company', action: 'member_added', actor: 'ahnaf', subjectId: 'rahat', summary: 'Added Rahat', createdAt: 100 },
    { id: 2, workspaceId: 'company', action: 'member_updated', actor: 'ahnaf', subjectId: 'rahat', summary: 'Updated Rahat', createdAt: 200 },
    { id: 3, workspaceId: 'personal', action: 'member_added', actor: 'owner', subjectId: 'other', summary: 'Leak', createdAt: 300 },
  ], 'company');
  assert.deepEqual(activity.map(a => a.id), [2, 1]);

  assert.throws(() => parseTeamMembers({ bad: true }, 'company'));
  assert.throws(() => parseTeamActivity('nope', 'company'));
  assert.throws(() => parseTeamPresence(null, 'company'));
});

test('mergeTeamDisplayMembers keeps unknown presence neutral and ignores static agent online flags', () => {
  const members = parseTeamMembers([
    { workspaceId: 'company', id: 'trahman', displayName: 'TRahman', controlLevel: 'manage-members', pinnedAt: 10 },
  ], 'company');
  const agents = [{ id: 'atlas', name: 'Atlas', online: true }];
  const presence = parseTeamPresence([
    { workspaceId: 'company', memberId: 'trahman', kind: 'person', state: 'unknown', source: 'no_heartbeat_source', observedAtMs: null },
    { workspaceId: 'company', memberId: 'atlas', kind: 'agent', state: 'unknown', source: 'config_flag_only', observedAtMs: null },
    { workspaceId: 'personal', memberId: 'trahman', kind: 'person', state: 'live', source: 'heartbeat', observedAtMs: 500 },
  ], 'company');

  const merged = mergeTeamDisplayMembers(members, agents, presence);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].online, false);
  assert.equal(merged[0].presenceState, 'unknown');
  assert.equal(merged[1].online, false);
  assert.equal(merged[1].presenceState, 'unknown');
  assert.equal(formatPresenceLabel('unknown'), 'Status unknown');
  assert.equal(formatPresenceLabel('live'), 'Live');
  assert.equal(formatPresenceLabel('offline'), 'Offline');
  assert.equal(formatControlLevelLabel('manage-members'), 'Manage members');
  assert.equal(slugMemberId('  Tanjidur Rahman! '), 'tanjidur-rahman');
});

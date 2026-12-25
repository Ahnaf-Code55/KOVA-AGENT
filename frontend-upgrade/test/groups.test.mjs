import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSharedGroup, parseGroups } from '../src/groups.ts';

const group = { id: 'group-one', name: 'Design', members: [{ id: 'a', name: 'Ada', kind: 'person' }, { id: 'b', name: 'Luna', kind: 'agent' }], messages: [] };

test('group storage rejects malformed records and invalid members', () => {
  assert.deepEqual(parseGroups('{'), []);
  assert.deepEqual(parseGroups(JSON.stringify([group, { ...group, id: '../bad' }, { ...group, members: [{ id: 'b', name: 'Luna', kind: 'unknown' }] }])), [group]);
});

test('shared group data must belong to the active workspace and use a valid room', () => {
  const record = { ...group, workspaceId: 'company', roomId: 'room-one', members: [{ id: 'a', kind: 'person' }] };
  assert.deepEqual(parseSharedGroup(record, 'company', group.members), {
    ...group, roomId: 'room-one', members: [group.members[0]],
  });
  assert.throws(() => parseSharedGroup(record, 'personal', group.members));
  assert.throws(() => parseSharedGroup({ ...record, roomId: '../invalid' }, 'company', group.members));
  assert.throws(() => parseSharedGroup({ ...record, members: [{ id: 'a', kind: 'other' }] }, 'company', []));
});

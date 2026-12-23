import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkspaceSnapshot } from '../src/workspace.ts';

const company = { id: 'company', name: 'Company', kind: 'company', hiveDir: '/hive', createdAt: 1 };
const personal = { id: 'personal', name: 'Personal', kind: 'personal', hiveDir: '', createdAt: 2 };
const snapshot = { activeId: 'company', active: company, workspaces: [company, personal] };

test('workspace snapshots validate shape and resolve the active workspace', () => {
  const parsed = parseWorkspaceSnapshot(snapshot);
  assert.equal(parsed.snapshot.activeId, 'company');
  assert.equal(parsed.selected.id, 'company');
  assert.deepEqual(parsed.snapshot.workspaces.map((item) => item.id), ['company', 'personal']);
  assert.deepEqual(Object.keys(parsed.selected).sort(), ['id', 'kind', 'name']);
});

test('malformed workspace snapshots reject with a stable error', () => {
  const malformed = /malformed workspace snapshot/;
  assert.throws(() => parseWorkspaceSnapshot(null), malformed);
  assert.throws(() => parseWorkspaceSnapshot([]), malformed);
  assert.throws(() => parseWorkspaceSnapshot({}), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ activeId: 'company', workspaces: null }), malformed);
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [company, { ...personal, kind: 'shared' }] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [{ ...company, id: 'bad id' }] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [company, { ...company, name: 'Duplicate' }] }),
    malformed,
  );
});

test('snapshots whose active workspace is missing report it distinctly', () => {
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'ghost', workspaces: [company, personal] }),
    /active workspace is missing/,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [] }),
    /active workspace is missing/,
  );
});

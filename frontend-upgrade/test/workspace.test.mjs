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
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [company, personal] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', active: personal, workspaces: [company, personal] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'bad id', active: { ...company, id: 'bad id' }, workspaces: [{ ...company, id: 'bad id' }] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', active: { ...company, name: '   ' }, workspaces: [{ ...company, name: '   ' }] }),
    malformed,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', active: { ...company, name: 'x'.repeat(65) }, workspaces: [{ ...company, name: 'x'.repeat(65) }] }),
    malformed,
  );
  const tooMany = Array.from({ length: 33 }, (_, index) => ({
    id: `ws-${index}`,
    name: `Workspace ${index}`,
    kind: 'company',
  }));
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'ws-0', active: tooMany[0], workspaces: tooMany }),
    malformed,
  );
  // 64 code points (including non-BMP) are allowed.
  const maxName = '😀'.repeat(64);
  assert.doesNotThrow(() => parseWorkspaceSnapshot({
    activeId: 'company',
    active: { ...company, name: maxName },
    workspaces: [{ ...company, name: maxName }],
  }));
});

test('workspace snapshot shape edge cases reject malformed entries and enforce bounds', () => {
  const malformed = /malformed workspace snapshot/;
  const base = { activeId: 'company', active: { ...company }, workspaces: [{ ...company }, { ...personal }] };
  assert.throws(() => parseWorkspaceSnapshot({ activeId: 'company', workspaces: [{ ...company }] }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, active: null }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, active: [] }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, activeId: 42 }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, activeId: 'company', workspaces: 'company' }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, workspaces: [null] }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, workspaces: [[]] }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, workspaces: [{ ...company, kind: 42 }] }), malformed);
  assert.throws(() => parseWorkspaceSnapshot({ ...base, workspaces: [{ ...company, name: 42 }] }), malformed);

  const maxWorkspaces = Array.from({ length: 32 }, (_, index) => ({
    id: `ws-${index}`,
    name: `Workspace ${index}`,
    kind: 'company',
  }));
  assert.doesNotThrow(() => parseWorkspaceSnapshot({
    activeId: 'ws-0',
    active: maxWorkspaces[0],
    workspaces: maxWorkspaces,
  }));

  const maxEmojiName = '😀'.repeat(64);
  assert.doesNotThrow(() => parseWorkspaceSnapshot({
    activeId: 'company',
    active: { ...company, name: maxEmojiName },
    workspaces: [{ ...company, name: maxEmojiName }],
  }));
  assert.throws(() => parseWorkspaceSnapshot({
    activeId: 'company',
    active: { ...company, name: `${maxEmojiName}😀` },
    workspaces: [{ ...company, name: `${maxEmojiName}😀` }],
  }), malformed);
});

test('snapshots whose active workspace is missing report it distinctly', () => {
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'ghost', active: { ...company, id: 'ghost' }, workspaces: [company, personal] }),
    /active workspace is missing/,
  );
  assert.throws(
    () => parseWorkspaceSnapshot({ activeId: 'company', active: company, workspaces: [] }),
    /active workspace is missing/,
  );
});

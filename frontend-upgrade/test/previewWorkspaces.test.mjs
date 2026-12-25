import test from 'node:test';
import assert from 'node:assert/strict';
import { previewWorkspaceInvoke } from '../src/previewWorkspaces.ts';

test('preview workspaces can be created and switched without accepting invalid IDs', async () => {
  const initial = await previewWorkspaceInvoke('workspace_list');
  assert.equal(initial.active.id, initial.activeId);
  await assert.rejects(previewWorkspaceInvoke('workspace_create', { id: '../bad', name: 'Bad', kind: 'personal' }));
  const created = await previewWorkspaceInvoke('workspace_create', { id: 'studio', name: ' Studio ', kind: 'company' });
  assert.equal(created.active.name, 'Studio');
  await assert.rejects(previewWorkspaceInvoke('workspace_create', { id: 'studio', name: 'Duplicate', kind: 'company' }));
  await assert.rejects(previewWorkspaceInvoke('workspace_switch', { id: 'missing' }));
  const switched = await previewWorkspaceInvoke('workspace_switch', { id: initial.activeId });
  assert.equal(switched.active.id, initial.activeId);
  assert.equal(switched.workspaces.length, initial.workspaces.length + 1);
});

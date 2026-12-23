import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceController } from '../src/workspaceController.ts';

const company = { id: 'company', name: 'Company', kind: 'company' };
const personal = { id: 'personal', name: 'Personal', kind: 'personal' };
const lab = { id: 'lab', name: 'Lab', kind: 'personal' };
const workspaces = [company, personal, lab];

function snapshot(activeId) {
  const active = workspaces.find((workspace) => workspace.id === activeId);
  return { activeId, active: { ...active }, workspaces: workspaces.map((workspace) => ({ ...workspace })) };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('malformed initial workspace_list shows the error state and Retry recovers', async () => {
  const first = deferred();
  const responses = [first.promise, Promise.resolve(snapshot('company'))];
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async () => responses.shift(),
    onChange: (workspace) => changes.push(workspace.id),
  });

  const initial = controller.loadList();
  first.resolve({});
  await initial;
  assert.equal(controller.getState().snapshot, null);
  assert.match(controller.getState().error, /malformed workspace snapshot/);
  assert.deepEqual(changes, []);

  const retry = controller.loadList();
  assert.equal(controller.getState().error, '');
  await retry;
  assert.equal(controller.getState().snapshot?.activeId, 'company');
  assert.equal(controller.getState().error, '');
  assert.deepEqual(changes, ['company']);
});

test('delayed initial workspace_list cannot overwrite a created workspace', async () => {
  const listDeferred = deferred();
  const calls = [];
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'workspace_list') return listDeferred.promise;
      if (command === 'workspace_create') return snapshot('lab');
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  const initialLoad = controller.loadList();
  controller.toggleCreating();
  controller.setField('id', 'lab');
  controller.setField('name', 'Lab');
  controller.setField('kind', 'personal');
  assert.equal(controller.getState().creating, true);

  const created = controller.change('workspace_create', { id: 'lab', name: 'Lab', kind: 'personal' });
  await created;
  assert.equal(controller.getState().snapshot?.activeId, 'lab');
  assert.equal(controller.getState().creating, false);
  assert.equal(controller.getState().id, '');
  assert.equal(controller.getState().name, '');
  assert.deepEqual(changes, ['lab']);
  assert.equal(calls.filter((call) => call.command === 'workspace_list').length, 1);

  // The older list request resolves late with the pre-create snapshot.
  listDeferred.resolve(snapshot('company'));
  await initialLoad;
  await flush();
  assert.equal(controller.getState().snapshot?.activeId, 'lab');
  assert.deepEqual(changes, ['lab']);
  assert.equal(controller.getState().error, '');
});

test('delayed list response cannot overwrite a successful workspace switch', async () => {
  const refresh = deferred();
  let listCalls = 0;
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command) => {
      if (command === 'workspace_list') {
        listCalls += 1;
        return listCalls === 1 ? snapshot('company') : refresh.promise;
      }
      if (command === 'workspace_switch') return snapshot('personal');
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  await controller.loadList();
  assert.equal(controller.getState().snapshot?.activeId, 'company');

  const pendingList = controller.loadList();
  await controller.change('workspace_switch', { id: 'personal' });
  assert.equal(controller.getState().snapshot?.activeId, 'personal');

  refresh.resolve(snapshot('company'));
  await pendingList;
  await flush();
  assert.equal(controller.getState().snapshot?.activeId, 'personal');
  assert.deepEqual(changes, ['company', 'personal']);
});

test('overlapping change calls are ignored while the first is pending', async () => {
  const pendingSwitch = deferred();
  const invoked = [];
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command, args) => {
      invoked.push({ command, args });
      if (command === 'workspace_list') return snapshot('company');
      if (command === 'workspace_switch') return pendingSwitch.promise;
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  await controller.loadList();
  const first = controller.change('workspace_switch', { id: 'personal' });
  const second = controller.change('workspace_switch', { id: 'company' });
  assert.equal(controller.getState().busy, true);
  assert.equal(invoked.filter((call) => call.command === 'workspace_switch').length, 1);

  pendingSwitch.resolve(snapshot('personal'));
  await Promise.all([first, second]);
  assert.equal(controller.getState().busy, false);
  assert.equal(controller.getState().snapshot?.activeId, 'personal');
  assert.equal(invoked.filter((call) => call.command === 'workspace_switch').length, 1);
  assert.deepEqual(changes, ['company', 'personal']);
});

test('post-unmount responses are ignored after cancelPending', async () => {
  const pendingSwitch = deferred();
  const pendingList = deferred();
  let listCalls = 0;
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command) => {
      if (command === 'workspace_list') {
        listCalls += 1;
        return listCalls === 1 ? snapshot('company') : pendingList.promise;
      }
      if (command === 'workspace_switch') return pendingSwitch.promise;
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  await controller.loadList();
  const lateList = controller.loadList();
  const lateSwitch = controller.change('workspace_switch', { id: 'personal' });
  assert.equal(controller.getState().busy, true);

  controller.cancelPending();
  assert.equal(controller.getState().busy, false);

  pendingSwitch.resolve(snapshot('personal'));
  pendingList.resolve(snapshot('lab'));
  await Promise.all([lateSwitch, lateList]);
  await flush();

  assert.equal(controller.getState().snapshot?.activeId, 'company');
  assert.equal(controller.getState().error, '');
  assert.deepEqual(changes, ['company']);
});

test('failed create preserves the previous snapshot and the add-workspace form', async () => {
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command) => {
      if (command === 'workspace_list') return snapshot('company');
      if (command === 'workspace_create') throw new Error('workspace already exists: lab');
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  await controller.loadList();
  controller.toggleCreating();
  controller.setField('id', 'lab');
  controller.setField('name', 'Lab');
  controller.setField('kind', 'company');
  await controller.change('workspace_create', { id: 'lab', name: 'Lab', kind: 'company' });

  const state = controller.getState();
  assert.equal(state.snapshot?.activeId, 'company');
  assert.match(state.error, /workspace already exists: lab/);
  assert.equal(state.busy, false);
  assert.equal(state.creating, true);
  assert.equal(state.id, 'lab');
  assert.equal(state.name, 'Lab');
  assert.equal(state.kind, 'company');
  assert.deepEqual(changes, ['company']);
});

test('failed switch preserves the previous snapshot and clears busy', async () => {
  const changes = [];
  const controller = createWorkspaceController({
    invoke: async (command) => {
      if (command === 'workspace_list') return snapshot('company');
      if (command === 'workspace_switch') throw new Error('simulated switch failure');
      throw new Error('unexpected command ' + command);
    },
    onChange: (workspace) => changes.push(workspace.id),
  });

  await controller.loadList();
  await controller.change('workspace_switch', { id: 'personal' });
  const state = controller.getState();
  assert.equal(state.snapshot?.activeId, 'company');
  assert.match(state.error, /simulated switch failure/);
  assert.equal(state.busy, false);
  assert.deepEqual(changes, ['company']);
});

test('malformed change responses preserve state and surface an error', async () => {
  const controller = createWorkspaceController({
    invoke: async (command) => {
      if (command === 'workspace_list') return snapshot('company');
      if (command === 'workspace_switch') return { activeId: 'personal', active: { ...personal }, workspaces: [company] };
      throw new Error('unexpected command ' + command);
    },
    onChange: () => {},
  });
  await controller.loadList();
  await controller.change('workspace_switch', { id: 'personal' });
  assert.equal(controller.getState().snapshot?.activeId, 'company');
  assert.match(controller.getState().error, /active workspace is missing/);
  assert.equal(controller.getState().busy, false);
});

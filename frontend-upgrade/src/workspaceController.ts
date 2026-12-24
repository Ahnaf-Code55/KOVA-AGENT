import { createRequestGate } from './governorEvals.ts';
import { parseWorkspaceSnapshot } from './workspace.ts';
import type { WorkspaceRecord, WorkspaceSnapshot } from './workspace';

export type WorkspaceCommand = 'workspace_switch' | 'workspace_create';
export type WorkspaceInvoker = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export type WorkspaceControllerState = {
  snapshot: WorkspaceSnapshot | null;
  error: string;
  busy: boolean;
  creating: boolean;
  id: string;
  name: string;
  kind: WorkspaceRecord['kind'];
};

export type WorkspaceController = {
  getState(): WorkspaceControllerState;
  subscribe(listener: () => void): () => void;
  loadList(): Promise<void>;
  change(command: WorkspaceCommand, args?: Record<string, unknown>): Promise<void>;
  toggleCreating(): void;
  setField(field: 'id' | 'name' | 'kind', value: string): void;
  cancelPending(): void;
};

type WorkspaceControllerDeps = {
  invoke: WorkspaceInvoker;
  onChange: (workspace: WorkspaceRecord) => void;
};

/**
 * Controller for WorkspaceSwitcher: owns the list/change request gates, busy
 * guard, form state, and snapshot validation so they can be exercised without
 * a DOM harness.
 */
export function createWorkspaceController({ invoke, onChange }: WorkspaceControllerDeps): WorkspaceController {
  let state: WorkspaceControllerState = {
    snapshot: null,
    error: '',
    busy: false,
    creating: false,
    id: '',
    name: '',
    kind: 'personal',
  };
  const listeners = new Set<() => void>();
  const listGate = createRequestGate();
  const changeGate = createRequestGate();
  let busy = false;

  function update(patch: Partial<WorkspaceControllerState>) {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  async function loadList(): Promise<void> {
    const token = listGate.next();
    update({ error: '' });
    try {
      const result = await invoke('workspace_list');
      if (!listGate.isCurrent(token)) return;
      const parsed = parseWorkspaceSnapshot(result);
      update({ snapshot: parsed.snapshot, error: '' });
      onChange(parsed.selected);
    } catch (reason) {
      if (listGate.isCurrent(token)) update({ error: String(reason) });
    }
  }

  async function change(command: WorkspaceCommand, args: Record<string, unknown> = {}): Promise<void> {
    if (busy) return;
    busy = true;
    update({ busy: true, error: '' });
    const token = changeGate.next();
    try {
      const result = await invoke(command, args);
      if (!changeGate.isCurrent(token)) return;
      // Any list request that started before a successful mutation is stale.
      listGate.invalidate();
      const parsed = parseWorkspaceSnapshot(result);
      update({
        snapshot: parsed.snapshot,
        error: '',
        creating: false,
        id: '',
        name: '',
      });
      onChange(parsed.selected);
    } catch (reason) {
      if (changeGate.isCurrent(token)) update({ error: String(reason) });
    } finally {
      if (changeGate.isCurrent(token)) {
        busy = false;
        update({ busy: false });
      }
    }
  }

  function toggleCreating() {
    if (state.busy) return;
    update({ creating: !state.creating });
  }

  function setField(field: 'id' | 'name' | 'kind', value: string) {
    if (field === 'kind') {
      update({ kind: value === 'company' ? 'company' : 'personal' });
    } else {
      update({ [field]: value } as Partial<WorkspaceControllerState>);
    }
  }

  function cancelPending() {
    listGate.invalidate();
    changeGate.invalidate();
    busy = false;
    update({ busy: false });
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadList,
    change,
    toggleCreating,
    setField,
    cancelPending,
  };
}

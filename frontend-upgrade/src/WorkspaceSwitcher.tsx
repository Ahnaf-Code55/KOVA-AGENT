import { useEffect, useRef, useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createWorkspaceController } from './workspaceController';
import { previewWorkspaceInvoke } from './previewWorkspaces';
import type { WorkspaceRecord } from './workspace';
import './workspace-rail.css';

/** The rail and desktop use the same workspace controller and confirmed selection. */
export default function WorkspaceSwitcher({ onChange }: { onChange: (workspace: WorkspaceRecord) => void }) {
  const available = isTauri();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const controllerRef = useRef<ReturnType<typeof createWorkspaceController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createWorkspaceController({
      invoke: (command, args) => available ? invoke<unknown>(command, args) : previewWorkspaceInvoke(command, args),
      onChange: workspace => onChangeRef.current(workspace),
    });
  }
  const controller = controllerRef.current;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void controller.loadList();
    return () => { controller.cancelPending(); };
  }, [controller]);

  function closeCreate() {
    controller.toggleCreating();
    addButton.current?.focus();
  }

  return <div className="workspace-rail">
    <div className="workspace-rail-list" aria-label="Workspaces">
      {state.snapshot?.workspaces.map(workspace => <button key={workspace.id} type="button"
        className="workspace-shortcut" title={workspace.name} aria-label={`Switch to ${workspace.name} workspace`}
        aria-pressed={state.snapshot?.activeId === workspace.id} disabled={state.busy}
        onClick={() => void controller.change('workspace_switch', { id: workspace.id })}>
        <span aria-hidden="true">{workspace.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</span>
      </button>)}

    </div>
      <button ref={addButton} type="button" className="workspace-add" title="Create workspace" aria-label="Create workspace"
        aria-expanded={state.creating} aria-controls="workspace-create-panel" disabled={state.busy || !state.snapshot}
        onClick={() => state.creating ? closeCreate() : controller.toggleCreating()}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      </button>
    {state.creating && <div className="workspace-create-panel" id="workspace-create-panel" role="dialog" aria-label="Create workspace"
      onKeyDown={event => { if (event.key === 'Escape' && !state.busy) { event.stopPropagation(); closeCreate(); } }}>
      <h2>Create workspace</h2>
      <form onSubmit={event => {
        event.preventDefault();
        void controller.change('workspace_create', { id: 'ws-' + crypto.randomUUID(), name: state.name.trim(), kind: state.kind });
      }}>
        <label>Name <input autoFocus value={state.name} onChange={event => controller.setField('name', event.target.value)} required maxLength={64}/></label>
        <label>Type <select value={state.kind} onChange={event => controller.setField('kind', event.target.value)}>
          <option value="personal">Personal</option><option value="company">Company</option>
        </select></label>
        <div className="workspace-create-actions">
          <button type="button" disabled={state.busy} onClick={closeCreate}>Cancel</button>
          <button type="submit" disabled={state.busy || !state.name.trim()}>{state.busy ? 'Creating…' : 'Create'}</button>
        </div>
      </form>
      {state.error && <p role="alert">{state.error}</p>}
    </div>}
    {!state.creating && state.error && <div className="workspace-create-panel" role="alert">
      <p>{state.error}</p><button type="button" onClick={() => void controller.loadList()}>Retry</button>
    </div>}
  </div>;
}

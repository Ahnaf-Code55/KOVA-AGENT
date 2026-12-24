import { useEffect, useRef, useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createWorkspaceController } from './workspaceController';
import type { WorkspaceRecord } from './workspace';

/** Changes are reported only after the backend confirms the active workspace. */
export default function WorkspaceSwitcher({ onChange }: { onChange: (workspace: WorkspaceRecord) => void }) {
  const available = isTauri();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const controllerRef = useRef<ReturnType<typeof createWorkspaceController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createWorkspaceController({
      invoke: (command, args) => invoke<unknown>(command, args),
      onChange: (workspace) => onChangeRef.current(workspace),
    });
  }
  const controller = controllerRef.current;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    if (!available) return;
    void controller.loadList();
    return () => { controller.cancelPending(); };
  }, [available, controller]);

  if (!available) return <p>Workspace connection is available in the Tauri app.</p>;
  return <section><h2>Switch workspace</h2><div className="settings-form">
    <label>Workspace workspace <select value={state.snapshot?.activeId ?? ''} disabled={!state.snapshot || state.busy}
      onChange={event => void controller.change('workspace_switch', { id: event.target.value })}>
      {!state.snapshot && <option value="">{state.error ? 'Unavailable' : 'Loading…'}</option>}
      {state.snapshot?.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.kind})</option>)}
    </select></label>
    <button type="button" disabled={state.busy} aria-expanded={state.creating} aria-controls="create-workspace" onClick={() => controller.toggleCreating()}>{state.creating ? 'Cancel' : 'Add workspace'}</button>
    </div>
    {state.creating && <form id="create-workspace" className="settings-form" onSubmit={event => { event.preventDefault(); void controller.change('workspace_create', { id: state.id, name: state.name, kind: state.kind }); }}>
      <label>Workspace ID <input value={state.id} onChange={event => controller.setField('id', event.target.value)} required pattern="[A-Za-z0-9_-]+" maxLength={64} /></label>
      <label>Name <input value={state.name} onChange={event => controller.setField('name', event.target.value)} required maxLength={64} /></label>
      <label>Type <select value={state.kind} onChange={event => controller.setField('kind', event.target.value)}><option value="personal">Personal</option><option value="company">Company</option></select></label>
      <button className="settings-primary" disabled={state.busy} type="submit">Create workspace</button>
    </form>}
    {state.busy && <p role="status">Updating workspace…</p>}
    {state.error && <p role="alert">Workspace operation failed. {state.error}</p>}
    {!state.snapshot && state.error && <button type="button" onClick={() => void controller.loadList()}>Retry</button>}
  </section>;
}

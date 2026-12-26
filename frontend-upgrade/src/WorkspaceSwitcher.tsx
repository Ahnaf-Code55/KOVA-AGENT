import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createWorkspaceController } from './workspaceController';
import { previewWorkspaceInvoke } from './previewWorkspaces';
import type { WorkspaceRecord } from './workspace';
import './workspace-rail.css';

function initialsFor(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'W';
}

/** Familiar full-name workspace dropdown (Linear / Slack / Claude style) sharing the same controller. */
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
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void controller.loadList();
    return () => { controller.cancelPending(); };
  }, [controller]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  function closeCreate() {
    controller.toggleCreating();
    triggerRef.current?.focus();
  }

  const workspaces = state.snapshot?.workspaces ?? [];
  const active = workspaces.find(w => w.id === state.snapshot?.activeId) ?? workspaces[0] ?? null;

  return <div className="ws-switcher" ref={rootRef}>
    <button
      ref={triggerRef}
      type="button"
      className="ws-trigger"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label={active ? `Workspace: ${active.name}. Click to switch.` : 'Workspaces'}
      disabled={state.busy || !state.snapshot}
      onClick={() => setMenuOpen(v => !v)}
    >
      <span className="ws-badge" aria-hidden="true">{active ? initialsFor(active.name) : 'W'}</span>
      <span className="ws-trigger-name">{active ? active.name : 'Workspace'}</span>
      <svg className="ws-chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m7 9 5-5 5 5M7 15l5 5 5-5" />
      </svg>
    </button>

    {menuOpen && (
      <div className="ws-menu" role="menu" aria-label="Switch workspace">
        <div className="ws-menu-label">Workspaces</div>
        {workspaces.map(workspace => {
          const isCurrent = state.snapshot?.activeId === workspace.id;
          return (
            <button
              key={workspace.id}
              type="button"
              role="menuitemradio"
              aria-checked={isCurrent}
              className="ws-menu-item"
              disabled={state.busy}
              onClick={() => {
                setMenuOpen(false);
                if (!isCurrent) void controller.change('workspace_switch', { id: workspace.id });
              }}
            >
              <span className="ws-badge" aria-hidden="true">{initialsFor(workspace.name)}</span>
              <span className="ws-menu-text">
                <span className="ws-menu-name">{workspace.name}</span>
                {workspace.name.trim().toLowerCase() !== workspace.kind.toLowerCase() && (
                  <span className="ws-menu-kind">{workspace.kind === 'company' ? 'Company' : 'Personal'}</span>
                )}
              </span>
              {isCurrent && (
                <svg className="ws-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 12.5 4.2 4.2L19 7" />
                </svg>
              )}
            </button>
          );
        })}
        <div className="ws-menu-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="ws-menu-item ws-menu-add"
          disabled={state.busy || !state.snapshot}
          onClick={() => {
            setMenuOpen(false);
            if (!state.creating) controller.toggleCreating();
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New workspace</span>
        </button>
      </div>
    )}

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

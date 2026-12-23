import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from './governorEvals';
import { parseWorkspaceSnapshot } from './workspace';
import type { WorkspaceRecord, WorkspaceSnapshot } from './workspace';

/** Changes are reported only after the backend confirms the active workspace. */
export default function WorkspaceSwitcher({ onChange }: { onChange: (workspace: WorkspaceRecord) => void }) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<WorkspaceRecord['kind']>('personal');
  const available = isTauri();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const listGate = useRef(createRequestGate());
  const changeGate = useRef(createRequestGate());
  const busyRef = useRef(false);

  useEffect(() => {
    if (!available) return;
    const gate = listGate.current;
    const token = gate.next();
    setError('');
    invoke<unknown>('workspace_list').then(result => {
      if (!gate.isCurrent(token)) return;
      const parsed = parseWorkspaceSnapshot(result);
      setSnapshot(parsed.snapshot);
      onChangeRef.current(parsed.selected);
    }).catch(reason => {
      if (gate.isCurrent(token)) setError(String(reason));
    });
    return () => { gate.invalidate(); };
  }, [available, revision]);

  useEffect(() => () => { changeGate.current.invalidate(); }, []);

  async function change(command: 'workspace_switch' | 'workspace_create', args: Record<string, string>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    const gate = changeGate.current;
    const token = gate.next();
    try {
      const result = await invoke<unknown>(command, args);
      if (!gate.isCurrent(token)) return;
      listGate.current.invalidate();
      const parsed = parseWorkspaceSnapshot(result);
      setError('');
      setSnapshot(parsed.snapshot);
      onChangeRef.current(parsed.selected);
      setCreating(false);
      setId('');
      setName('');
    } catch (reason) {
      if (gate.isCurrent(token)) setError(String(reason));
    } finally {
      if (gate.isCurrent(token)) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  if (!available) return <p>Workspace connection is available in the Tauri app.</p>;
  return <section><h2>Switch workspace</h2><div className="settings-form">
    <label>Workspace workspace <select value={snapshot?.activeId ?? ''} disabled={!snapshot || busy}
      onChange={event => void change('workspace_switch', { id: event.target.value })}>
      {!snapshot && <option value="">{error ? 'Unavailable' : 'Loading…'}</option>}
      {snapshot?.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.kind})</option>)}
    </select></label>
    <button type="button" disabled={busy} aria-expanded={creating} aria-controls="create-workspace" onClick={() => setCreating(value => !value)}>{creating ? 'Cancel' : 'Add workspace'}</button>
    </div>
    {creating && <form id="create-workspace" className="settings-form" onSubmit={event => { event.preventDefault(); void change('workspace_create', { id, name, kind }); }}>
      <label>Workspace ID <input value={id} onChange={event => setId(event.target.value)} required pattern="[A-Za-z0-9_-]+" maxLength={64} /></label>
      <label>Name <input value={name} onChange={event => setName(event.target.value)} required maxLength={64} /></label>
      <label>Type <select value={kind} onChange={event => setKind(event.target.value as WorkspaceRecord['kind'])}><option value="personal">Personal</option><option value="company">Company</option></select></label>
      <button className="settings-primary" disabled={busy} type="submit">Create workspace</button>
    </form>}
    {busy && <p role="status">Updating workspace…</p>}
    {error && <p role="alert">Workspace operation failed. {error}</p>}
    {!snapshot && error && <button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button>}
  </section>;
}

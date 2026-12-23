import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

type Workspace = { id: string; name: string; kind: 'company' | 'personal' };
type Snapshot = { activeId: string; workspaces: Workspace[] };

/** Changes are reported only after the backend confirms the active workspace. */
export default function WorkspaceSwitcher({ onChange }: { onChange: (workspace: Workspace) => void }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Workspace['kind']>('personal');
  const available = isTauri();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!available) return;
    let active = true;
    setError('');
    invoke<Snapshot>('workspace_list').then(result => {
      if (active) {
        setSnapshot(result);
        const selected = result.workspaces.find(workspace => workspace.id === result.activeId);
        if (selected) onChangeRef.current(selected);
        else setError('The active workspace is missing from the backend response.');
      }
    }, reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [available, revision]);

  async function change(command: 'workspace_switch' | 'workspace_create', args: Record<string, string>) {
    setBusy(true);
    setError('');
    try {
      const result = await invoke<Snapshot>(command, args);
      const selected = result.workspaces.find(workspace => workspace.id === result.activeId);
      if (!selected) throw new Error('The active workspace is missing from the backend response.');
      setSnapshot(result);
      onChange(selected);
      setCreating(false);
      setId('');
      setName('');
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!available) return <p>Workspace connection is available in the Tauri app.</p>;
  return <div>
    <label>Active workspace <select value={snapshot?.activeId ?? ''} disabled={!snapshot || busy}
      onChange={event => void change('workspace_switch', { id: event.target.value })}>
      {!snapshot && <option value="">{error ? 'Unavailable' : 'Loading…'}</option>}
      {snapshot?.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.kind})</option>)}
    </select></label>
    <button type="button" disabled={busy} onClick={() => setCreating(value => !value)}>{creating ? 'Cancel' : 'Add workspace'}</button>
    {creating && <form onSubmit={event => { event.preventDefault(); void change('workspace_create', { id, name, kind }); }}>
      <label>Workspace ID <input value={id} onChange={event => setId(event.target.value)} required pattern="[A-Za-z0-9_-]+" maxLength={64} /></label>
      <label>Name <input value={name} onChange={event => setName(event.target.value)} required maxLength={64} /></label>
      <label>Type <select value={kind} onChange={event => setKind(event.target.value as Workspace['kind'])}><option value="personal">Personal</option><option value="company">Company</option></select></label>
      <button disabled={busy} type="submit">Create workspace</button>
    </form>}
    {error && <p role="alert">Workspace operation failed. {error}</p>}
    {!snapshot && error && <button type="button" onClick={() => setRevision(value => value + 1)}>Retry</button>}
  </div>;
}

import { useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import './diagnostics.css';

type Checkpoint = { id: string; commit: string; label: string; createdAt: number };
export default function Checkpoints() {
  const [path, setPath] = useState('');
  const [loadedPath, setLoadedPath] = useState('');
  const [label, setLabel] = useState('');
  const [items, setItems] = useState<Checkpoint[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const available = isTauri();
  const repoCwd = path.trim();
  async function run(action: 'list' | 'save' | 'restore', id?: string) {
    if (!available || !repoCwd || busy) return;
    if (action === 'restore' && (!id || loadedPath !== repoCwd || !window.confirm(`Restore checkpoint ${id} in ${repoCwd}? This can overwrite tracked and untracked files, change the staging area, and discard current changes. Make a backup first.`))) return;
    setBusy(true);
    setMessage('');
    let completed = false;
    try {
      if (action === 'save') await invoke('checkpoint_save', { repoCwd, label: label.trim() || null });
      if (action === 'restore') await invoke('checkpoint_restore', { repoCwd, id });
      completed = action !== 'list';
      const result = await invoke<Checkpoint[]>('checkpoint_list', { repoCwd });
      setItems(result);
      setLoadedPath(repoCwd);
      setMessage(action === 'save' ? 'Checkpoint saved.' : action === 'restore' ? 'Checkpoint files applied. Review the working tree and staging area.' : 'Checkpoints loaded.');
    } catch (error) {
      if (action === 'list') {
        setItems([]);
        setLoadedPath('');
      }
      setMessage(completed ? `Operation completed, but the checkpoint list could not be refreshed: ${String(error)}` : `Checkpoint operation failed: ${String(error)}`);
    } finally { setBusy(false); }
  }
  return <main className="kova-diagnostics kova-settings">
    <header className="settings-heading"><div><h1>Checkpoints</h1><p>Save and restore tracked repository changes</p></div></header>
    <p className="settings-warning">Snapshots include tracked changes only. Restoring can overwrite tracked and untracked files and change the staging area. Descriptions and dates may reflect the underlying Git commit.</p>
    {!available && <p role="status">Available in the Tauri desktop app.</p>}
    <section><h2>Repository</h2><div className="settings-form"><label>Repository path <input value={path} onChange={e => { setPath(e.target.value); setLoadedPath(''); setItems([]); }} disabled={busy} /></label>{' '}
    <button type="button" disabled={!available || !repoCwd || busy} onClick={() => run('list')}>Load checkpoints</button>
    </div><div className="settings-form"><label>Checkpoint label <input value={label} onChange={e => setLabel(e.target.value)} maxLength={80} disabled={busy} /></label>{' '}
    <button className="settings-primary" type="button" disabled={!available || !repoCwd || busy} onClick={() => run('save')}>Save checkpoint</button></div></section>
    {message && <p role="status">{message}</p>}
    {loadedPath && <section><h2>Saved checkpoints</h2>{items.length ? <ul>{items.map(item => <li key={item.id} className="settings-row">
      <div><strong>{item.label || item.id}</strong><small>{item.id}</small><small>{new Date(item.createdAt).toLocaleString()}</small></div>
      <button type="button" disabled={busy} onClick={() => run('restore', item.id)}>Restore</button>
    </li>)}</ul> : <p className="settings-state">No checkpoints found. Save one to record tracked changes.</p>}</section>}
  </main>;
}

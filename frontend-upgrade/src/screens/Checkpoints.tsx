import { useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { CHECKPOINT_LIST_LIMIT, capList, parseCheckpointList } from '../stressLimits';
import './diagnostics.css';

type Checkpoint = { id: string; commit: string; label: string; createdAt: number };
export default function Checkpoints() {
  const [path, setPath] = useState('');
  const [loadedPath, setLoadedPath] = useState('');
  const [label, setLabel] = useState('');
  const [items, setItems] = useState<Checkpoint[]>([]);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const available = isTauri();
  const repoCwd = path.trim();
  async function run(action: 'list' | 'save' | 'restore', id?: string) {
    if (!available || !repoCwd || busy) return;
    setBusy(true);
    setMessage('');
    setFailed(false);
    let completed = false;
    try {
      if (action === 'save') await invoke('checkpoint_save', { repoCwd, label: label.trim() || null });
      if (action === 'restore') await invoke('checkpoint_restore', { repoCwd, id });
      completed = action !== 'list';
      const raw = await invoke<unknown>('checkpoint_list', { repoCwd });
      const bounded = capList(parseCheckpointList(raw), CHECKPOINT_LIST_LIMIT);
      setItems(bounded.items as Checkpoint[]);
      setTotal(bounded.total);
      setLoadedPath(repoCwd);
      setMessage(action === 'save' ? 'Checkpoint saved.' : action === 'restore' ? 'Checkpoint files applied. Review the working tree and staging area.' : 'Checkpoints loaded.');
    } catch (error) {
      setFailed(true);
      if (action === 'list') {
        setItems([]);
        setTotal(0);
        setLoadedPath('');
      }
      setMessage(completed ? `Operation completed, but the checkpoint list could not be refreshed: ${String(error)}` : `Checkpoint operation failed: ${String(error)}`);
    } finally { setBusy(false); }
  }
  function requestRestore(id: string) {
    if (busy) return;
    setConfirmId(id);
  }
  function cancelRestore() {
    if (busy) return;
    setConfirmId(null);
  }
  async function confirmRestore() {
    if (!confirmId) return;
    const id = confirmId;
    setConfirmId(null);
    await run('restore', id);
  }
  return <main className="kova-diagnostics kova-settings">
    <header className="settings-heading"><div><h1>Checkpoints</h1><p>Save and restore tracked repository changes</p></div></header>
    <p className="settings-warning">Snapshots include tracked changes only. Restoring resets the index to the snapshot, removes tracked files added since the snapshot, and aborts on untracked or ignored file collisions. HEAD is left intact. Review the working tree afterwards.</p>
    {!available && <p role="status">Available in the Tauri desktop app.</p>}
    <section><h2>Repository</h2><div className="settings-form"><label>Repository path <input value={path} onChange={e => { setPath(e.target.value); setLoadedPath(''); setItems([]); setTotal(0); }} disabled={busy} /></label>{' '}
    <button type="button" disabled={!available || !repoCwd || busy} onClick={() => run('list')}>Load checkpoints</button>
    </div><div className="settings-form"><label>Checkpoint label <input value={label} onChange={e => setLabel(e.target.value)} maxLength={80} disabled={busy} /></label>{' '}
    <button className="settings-primary" type="button" disabled={!available || !repoCwd || busy} onClick={() => run('save')}>Save checkpoint</button></div></section>
    {message && (failed ? <div role="alert">{message}{' '}
      <button type="button" disabled={busy || !repoCwd} onClick={() => void run('list')}>Retry checkpoint list</button>
    </div> : <p role="status">{message}</p>)}
    {loadedPath && <section><h2>Saved checkpoints</h2>{items.length ? <><ul>{items.map(item => <li key={item.id} className="settings-row">
      <div><strong>{item.label || item.id}</strong><small>{item.id}</small><small>{new Date(item.createdAt).toLocaleString()}</small></div>
      <button type="button" disabled={busy} onClick={() => requestRestore(item.id)}>Restore</button>
    </li>)}</ul>{total > items.length && <p className="settings-truncation" role="status">Showing the newest {items.length} of {total} checkpoints. Older snapshots remain in Git refs.</p>}</> : <p className="settings-state">No checkpoints found. Save one to record tracked changes.</p>}</section>}
    {confirmId && (
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="checkpoint-restore-title">
        <div className="settings-dialog-card">
          <h2 id="checkpoint-restore-title">Restore checkpoint?</h2>
          <p>Restore checkpoint {confirmId} in {repoCwd}. This resets the index to the snapshot, removes tracked files added since the snapshot, and aborts if untracked or ignored files would collide. HEAD is left intact. Review the working tree afterwards.</p>
          <div className="settings-form">
            <button type="button" disabled={busy} onClick={cancelRestore}>Cancel</button>
            <button className="settings-primary" type="button" disabled={busy} onClick={() => void confirmRestore()}>Restore</button>
          </div>
        </div>
      </div>
    )}
  </main>;
}

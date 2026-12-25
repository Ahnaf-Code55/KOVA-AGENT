import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';
import './diagnostics.css';
import './ops.css';
import './ops-v1.css';
import { Icon } from './work-icons';
import OpsPreviewGrid from './OpsPreviewGrid';

type Secret = { name: string; present: boolean; updatedAt: number };
type Backend = { backend: string; osKeychainAvailable: boolean; osKeychainBackend: string | null };
type Cache = { cacheDir: string; files: number; bytes: number };

export default function Vault() {
  const [secrets, setSecrets] = useState<Secret[] | null>(null);
  const [backend, setBackend] = useState<Backend | null>(null);
  const [cache, setCache] = useState<Cache | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const available = isTauri();
  const refreshGate = useRef(createRequestGate());

  async function refresh() {
    const gate = refreshGate.current;
    const token = gate.next();
    try {
      const [nextBackend, nextSecrets, nextCache] = await Promise.all([
        invoke<Backend>('secrets_backend_info'), invoke<Secret[]>('secrets_list'), invoke<Cache>('ox_cache_stats'),
      ]);
      if (!gate.isCurrent(token)) return;
      setBackend(nextBackend); setSecrets(nextSecrets); setCache(nextCache);
    } catch (reason) {
      if (gate.isCurrent(token)) throw reason;
    }
  }

  useEffect(() => {
    if (!available) return;
    let active = true;
    refresh().catch(() => {
      if (active) setError('Could not load vault and cache settings.');
    });
    return () => {
      active = false;
      refreshGate.current.invalidate();
    };
  }, [available]);

  async function run(action: () => Promise<unknown>) {
    if (!available || busy) return;
    setBusy(true); setError('');
    let completed = false;
    try { await action(); completed = true; await refresh(); }
    catch { setError(completed ? 'The operation completed, but settings could not be refreshed.' : 'The operation failed. Please check the desktop application and try again.'); }
    finally { setBusy(false); }
  }

  return <main className="kova-diagnostics kova-ops ops-v1">
    <header>
      <div>
        <span className="ops-eyebrow">Operations · Storage</span>
        <h1>Vault</h1>
        <p>Manage write-only saved credentials and inspect the local context cache.</p>
      </div>
      <button type="button" className="ops-btn" disabled={!available || busy} onClick={() => void run(async () => {})}>
        <Icon name="activity" size={15} />
        Refresh
      </button>
    </header>
    {!available ? <OpsPreviewGrid
      message="Open the Tauri desktop app to manage write-only secrets and the local context cache."
      capabilities={[
        { icon: 'shield', title: 'Write-only secret vault', description: 'Save and delete named credentials without ever returning secret values to the UI.', command: 'secrets_set' },
        { icon: 'database', title: 'OS keychain backend', description: 'Inspect whether storage uses the native OS keychain or permission-locked local file.', command: 'secrets_backend_info' },
        { icon: 'folder', title: 'Context cache stats', description: 'Track cached repo-map file count and total disk footprint for ox-ctx.', command: 'ox_cache_stats' },
        { icon: 'check-circle', title: 'Cache pruning', description: 'Clear cached context maps cleanly on demand with confirmation.', command: 'ox_cache_clear' },
      ]}
    /> : <>
      {error && <div className="ops-alert" role="alert"><span>{error}</span> <button type="button" className="ops-btn ops-btn--sm" disabled={busy} onClick={() => void run(async () => {})}>Refresh settings</button></div>}
      <section className="kova-ops-panel">
        <div className="kova-ops-head"><h2>Secret vault</h2>{backend && <span className="kova-ops-meta">{backend.backend}</span>}</div>
        {backend && <p className="kova-ops-meta">{backend.osKeychainAvailable ? `OS keychain: ${backend.osKeychainBackend}` : 'OS keychain unavailable. The file vault uses local file permissions.'}</p>}
        <p className="kova-ops-meta">Saved values cannot be viewed here. Setting an existing name replaces its value.</p>
        <form className="kova-ops-form" onSubmit={event => {
          event.preventDefault();
          if (!window.confirm(`Save secret ${name}? An existing value with this name will be replaced.`)) return;
          void run(async () => { await invoke('secrets_set', { name, value }); setValue(''); });
        }}>
          <div className="kova-ops-fields">
            <div className="kova-ops-field"><label>Secret name</label><input required disabled={busy} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></div>
            <div className="kova-ops-field"><label>Secret value</label><input required disabled={busy} type="password" value={value} onChange={event => setValue(event.target.value)} autoComplete="new-password" /></div>
          </div>
          <div className="kova-ops-row"><button className="kova-ops-primary" disabled={busy} type="submit">Save secret</button></div>
        </form>
        {secrets === null ? <p className="kova-ops-meta" role="status">{error ? 'Secret list unavailable.' : 'Loading secrets…'}</p> : secrets.length ? <ul className="kova-ops-list">{secrets.map(secret => <li key={secret.name} className="kova-ops-card-head"><strong>{secret.name}</strong> <button type="button" className="ops-btn ops-btn--sm" disabled={busy} onClick={() => { if (window.confirm(`Delete secret ${secret.name}?`)) void run(() => invoke('secrets_delete', { name: secret.name })); }}>Delete</button></li>)}</ul> : <p className="kova-ops-meta">No saved secrets</p>}
      </section>
      <section className="kova-ops-panel">
        <div className="kova-ops-head"><h2>Context cache</h2>{cache && <span className="kova-ops-meta">{cache.files} files · {cache.bytes} bytes</span>}</div>
        <div className="kova-ops-row"><button className="ops-btn" disabled={busy} type="button" onClick={() => { if (window.confirm('Clear the context cache?')) void run(() => invoke('ox_cache_clear')); }}>Clear cache</button></div>
      </section>
    </>}
  </main>;
}

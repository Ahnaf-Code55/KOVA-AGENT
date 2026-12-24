import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRequestGate } from '../governorEvals';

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

  return <main className="kova-diagnostics kova-settings">
    <header className="settings-heading"><div><h1>Vault</h1><p>Manage saved credentials and the local context cache</p></div></header>
    {!available ? <p role="status">Available in the Tauri desktop application.</p> : <>
      {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => void run(async () => {})}>Refresh settings</button></p>}
      <section><h2>Secret vault</h2>
        {backend && <p>Storage: {backend.backend}. {backend.osKeychainAvailable ? `OS keychain: ${backend.osKeychainBackend}` : 'OS keychain unavailable. The file vault uses local file permissions.'}</p>}
        <p>Saved values cannot be viewed here. Setting an existing name replaces its value.</p>
        <form className="settings-form" onSubmit={event => {
          event.preventDefault();
          if (!window.confirm(`Save secret ${name}? An existing value with this name will be replaced.`)) return;
          void run(async () => { await invoke('secrets_set', { name, value }); setValue(''); });
        }}>
          <label>Secret name <input required disabled={busy} value={name} onChange={event => setName(event.target.value)} autoComplete="off" /></label>
          <label>Secret value <input required disabled={busy} type="password" value={value} onChange={event => setValue(event.target.value)} autoComplete="new-password" /></label>
          <button className="settings-primary" disabled={busy} type="submit">Save secret</button>
        </form>
        {secrets === null ? <p className="settings-state" role="status">{error ? "Secret list unavailable." : "Loading secrets…"}</p> : secrets.length ? <ul>{secrets.map(secret => <li key={secret.name} className="settings-row"><strong>{secret.name}</strong> <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Delete secret ${secret.name}?`)) void run(() => invoke('secrets_delete', { name: secret.name })); }}>Delete</button></li>)}</ul> : <p className="settings-state">No saved secrets</p>}
      </section>
      <section><h2>Context cache</h2>{cache && <p>{cache.files} files, {cache.bytes} bytes</p>}
        <button disabled={busy} type="button" onClick={() => { if (window.confirm('Clear the context cache?')) void run(() => invoke('ox_cache_clear')); }}>Clear cache</button>
      </section>
    </>}
  </main>;
}

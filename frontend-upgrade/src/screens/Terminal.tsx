import { useEffect, useState, type FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  PTY_DEFAULT_COLS,
  PTY_DEFAULT_ROWS,
  appendPtyOutput,
  isPtySpawnResult,
  parsePtyArgs,
  parsePtyEnv,
  parsePtyExitPayload,
  parsePtySessionList,
  ptyDataEventName,
  ptyExitEventName,
  validatePtyCommand,
  validatePtyCwd,
  validatePtyDimension,
  validatePtyId,
} from '../terminalSessions';
import type { PtyExitPayload, PtySpawnOptions } from '../terminalSessions';
import './diagnostics.css';

export default function Terminal() {
  const available = isTauri();
  const [sessions, setSessions] = useState<string[]>([]);
  const [activeId, setActiveId] = useState('');
  const [outputs, setOutputs] = useState<Record<string, string>>({});
  const [exited, setExited] = useState<Record<string, PtyExitPayload>>({});
  const [id, setId] = useState('term-1');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [cwd, setCwd] = useState('');
  const [env, setEnv] = useState('');
  const [cols, setCols] = useState(String(PTY_DEFAULT_COLS));
  const [rows, setRows] = useState(String(PTY_DEFAULT_ROWS));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [listenerError, setListenerError] = useState('');

  const activeOutput = activeId ? outputs[activeId] ?? '' : '';
  const activeExit = activeId ? exited[activeId] : undefined;
  const sessionKey = sessions.join('\u0000');

  useEffect(() => {
    if (!available) return;
    let active = true;
    invoke<unknown>('pty_list').then(raw => {
      if (!active) return;
      const list = parsePtySessionList(raw);
      setSessions(list);
      setActiveId(current => current && list.includes(current) ? current : list[0] ?? '');
    }, reason => {
      if (active) setError(`Could not list PTY sessions: ${String(reason)}`);
    });
    return () => { active = false; };
  }, [available]);

  // One listener pair per listed session; output and exit are keyed by session id.
  useEffect(() => {
    if (!available || !sessionKey) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    setListenerError('');
    for (const sessionId of sessionKey.split('\u0000').filter(Boolean)) {
      listen<string>(ptyDataEventName(sessionId), event => {
        if (disposed || typeof event.payload !== 'string') return;
        setOutputs(previous => ({
          ...previous,
          [sessionId]: appendPtyOutput(previous[sessionId] ?? '', event.payload),
        }));
      }).then(stop => {
        if (disposed) stop();
        else unlisteners.push(stop);
      }).catch(reason => {
        if (!disposed) setListenerError(String(reason));
      });
      listen<unknown>(ptyExitEventName(sessionId), event => {
        if (disposed) return;
        const payload = parsePtyExitPayload(event.payload);
        if (!payload || payload.id !== sessionId) return;
        setExited(previous => ({ ...previous, [payload.id]: payload }));
        setSessions(previous => previous.filter(item => item !== payload.id));
      }).then(stop => {
        if (disposed) stop();
        else unlisteners.push(stop);
      }).catch(reason => {
        if (!disposed) setListenerError(String(reason));
      });
    }
    return () => {
      disposed = true;
      for (const stop of unlisteners) stop();
    };
  }, [available, sessionKey]);

  async function refreshSessions() {
    if (!available || busy) return;
    setError('');
    try {
      const list = parsePtySessionList(await invoke<unknown>('pty_list'));
      setSessions(list);
      setActiveId(current => current && list.includes(current) ? current : list[0] ?? '');
    } catch (reason) {
      setError(`Could not list PTY sessions: ${String(reason)}`);
    }
  }

  async function spawn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || busy) return;
    setFormError('');
    setNotice('');
    setError('');
    let opts: PtySpawnOptions;
    try {
      const cleanId = validatePtyId(id);
      const cleanCommand = validatePtyCommand(command);
      const cleanArgs = parsePtyArgs(args);
      const cleanCwd = validatePtyCwd(cwd);
      const cleanEnv = parsePtyEnv(env);
      const cleanCols = validatePtyDimension(cols, 'Columns');
      const cleanRows = validatePtyDimension(rows, 'Rows');
      opts = {
        id: cleanId,
        command: cleanCommand,
        args: cleanArgs,
        cwd: cleanCwd,
        env: cleanEnv,
        cols: cleanCols,
        rows: cleanRows,
      };
    } catch (reason) {
      setFormError(String(reason));
      return;
    }
    setBusy(true);
    try {
      const result = await invoke<unknown>('pty_spawn', { opts });
      if (!isPtySpawnResult(result) || !result.ok) {
        throw new Error('The backend returned a malformed PTY spawn result.');
      }
      setSessions(previous => [...new Set([...previous, result.id])].sort());
      setActiveId(result.id);
      setOutputs(previous => ({ ...previous, [result.id]: '' }));
      setExited(previous => {
        const next = { ...previous };
        delete next[result.id];
        return next;
      });
      setNotice(`Started PTY session ${result.id}.`);
    } catch (reason) {
      setError(`Could not start PTY session: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  async function sendInput(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !activeId || activeExit || busy) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await invoke('pty_write', { id: activeId, data: `${input}\n` });
      setInput('');
    } catch (reason) {
      setError(`Could not write to ${activeId}: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  async function resize() {
    if (!available || !activeId || busy) return;
    setError('');
    setNotice('');
    let cleanCols: number;
    let cleanRows: number;
    try {
      cleanCols = validatePtyDimension(cols, 'Columns');
      cleanRows = validatePtyDimension(rows, 'Rows');
    } catch (reason) {
      setFormError(String(reason));
      return;
    }
    setFormError('');
    setBusy(true);
    try {
      await invoke('pty_resize', { id: activeId, cols: cleanCols, rows: cleanRows });
      setNotice(`Resized ${activeId} to ${cleanCols}×${cleanRows}.`);
    } catch (reason) {
      setError(`Could not resize ${activeId}: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  async function kill() {
    if (!available || !activeId || busy) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const removed = await invoke<unknown>('pty_kill', { id: activeId });
      setSessions(previous => previous.filter(item => item !== activeId));
      setActiveId(current => current === activeId ? '' : current);
      setNotice(typeof removed === 'boolean' && removed
        ? `Stopped PTY session ${activeId}.`
        : `PTY session ${activeId} was no longer running.`);
    } catch (reason) {
      setError(`Could not stop ${activeId}: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  return <main className="kova-diagnostics kova-settings">
    <header className="settings-heading">
      <div><h1>Terminal</h1><p>Local shell sessions powered by portable-pty</p></div>
    </header>
    <p className="settings-state" role="note">Commands run on this computer with your OS permissions. Sessions stop automatically when the app exits.</p>
    {!available && (
      <section aria-label="Terminal preview" style={{ background: '#141414', borderColor: 'var(--line)', padding: 16 }}>
        <pre style={{ margin: 0, minHeight: 240, fontFamily: 'var(--font-mono)', fontSize: 12.5, lineHeight: 1.55, color: '#e6e6e3', background: 'transparent' }}>
          {'❯ Open the KOVA desktop app to attach your live local shell here.\n❯ For quick interactive testing in browser preview, use the right-side Terminal tab on Kova Work.'}
        </pre>
      </section>
    )}
    {available && <>
      {error && <p role="alert">{error}</p>}
      {formError && <p role="alert">{formError}</p>}
      {listenerError && <p role="alert">Live terminal events unavailable: {listenerError}</p>}
      {notice && <p role="status">{notice}</p>}

      <section>
        <h2>Start a session</h2>
        <form onSubmit={spawn} noValidate>
          <div className="settings-form">
            <label>Session ID <input value={id} maxLength={128} disabled={busy} onChange={e => setId(e.target.value)} placeholder="term-1" /></label>
            <label>Command <input value={command} maxLength={1024} disabled={busy} onChange={e => setCommand(e.target.value)} placeholder={navigator.userAgent.includes('Win') ? 'powershell.exe' : '/bin/sh'} /></label>
            <label>Arguments <input value={args} maxLength={2048} disabled={busy} onChange={e => setArgs(e.target.value)} placeholder="-l" /></label>
          </div>
          <div className="settings-form">
            <label>Working directory (optional) <input value={cwd} maxLength={1024} disabled={busy} onChange={e => setCwd(e.target.value)} placeholder="~/project" /></label>
            <label>Columns <input type="number" min={1} max={1000} value={cols} disabled={busy} onChange={e => setCols(e.target.value)} /></label>
            <label>Rows <input type="number" min={1} max={1000} value={rows} disabled={busy} onChange={e => setRows(e.target.value)} /></label>
          </div>
          <label>Environment (optional, KEY=VALUE lines) <textarea rows={2} value={env} maxLength={4096} disabled={busy} onChange={e => setEnv(e.target.value)} placeholder="KOVA_MODE=dev" /></label>
          <p className="settings-hint">Blocked for safety: PATH, HOME, SHELL, LD_*, DYLD_*, GIT_*, NODE_OPTIONS, PYTHON*, proxy variables and similar loader settings.</p>
          <button className="settings-primary" type="submit" disabled={busy || !id.trim() || !command.trim()}>{busy ? 'Working…' : 'Start PTY session'}</button>
        </form>
      </section>

      <section>
        <div className="settings-row"><h2>Active sessions</h2><button type="button" disabled={busy} onClick={() => void refreshSessions()}>Refresh sessions</button></div>
        {sessions.length ? <div className="settings-form" role="list" aria-label="PTY sessions">
          {sessions.map(sessionId => <button key={sessionId} type="button" role="listitem" aria-pressed={sessionId === activeId} onClick={() => { setActiveId(sessionId); setFormError(''); }}>{sessionId}</button>)}
        </div> : <p className="settings-state">No live PTY sessions. Start one above{activeId ? ` to replace “${activeId}”` : ''}.</p>}
      </section>

      <section>
        <div className="settings-row">
          <div><h2>{activeId ? `Session ${activeId}` : 'No session selected'}</h2>
            {activeExit ? <small>{`Process exited${activeExit.exitCode === null ? '' : ` with code ${activeExit.exitCode}`}.`}</small> : activeId ? <small>Connected to the local PTY backend.</small> : null}
          </div>
          <div className="settings-form">
            <button type="button" disabled={busy || !activeId || Boolean(activeExit)} onClick={() => void resize()}>Resize to {cols}×{rows}</button>
            <button type="button" disabled={busy || !activeId || Boolean(activeExit)} onClick={() => void kill()}>Stop session</button>
          </div>
        </div>
        <pre aria-label={`Terminal output for ${activeId || 'no session'}`} tabIndex={0}>{activeOutput || (activeId ? 'No output yet.' : 'Start a session to view output.')}</pre>
        <form className="settings-form" onSubmit={sendInput} noValidate>
          <label>Input <input aria-label="Terminal input" value={input} disabled={busy || !activeId || Boolean(activeExit)} onChange={e => setInput(e.target.value)} placeholder="Type a command and press Enter" autoComplete="off" spellCheck={false} /></label>
          <button type="submit" disabled={busy || !activeId || Boolean(activeExit)}>Send input</button>
        </form>
        {!activeId && exited && Object.keys(exited).length > 0 && <p className="settings-hint">Exited sessions: {Object.entries(exited).map(([sessionId, payload]) => `${sessionId} (${payload.exitCode === null ? 'signal' : payload.exitCode})`).join(', ')}</p>}
      </section>
    </>}
  </main>;
}

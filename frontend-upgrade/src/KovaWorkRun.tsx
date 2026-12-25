import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

type RunHandle = { runId: string; providerId: string; bin: string; repoCwd: string };
type RunPoll = {
  runId: string;
  chunk: string;
  nextOffset: number;
  done: boolean;
  exitCode: number | null;
  error: string | null;
};

type MessageTurn = {
  id: string;
  prompt: string;
  output: string;
  error: string;
  bin: string;
  status: 'running' | 'done' | 'error';
};

function ActionGlyph({ kind }: { kind: 'copy' | 'check' | 'fork' | 'revert' }) {
  const p = {
    width: 11,
    height: 11,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  if (kind === 'check') return <svg {...p}><path d="m5 12.5 4.2 4.2L19 7" /></svg>;
  if (kind === 'copy') {
    return (
      <svg {...p}>
        <rect x="9" y="9" width="11" height="11" rx="2.2" />
        <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
      </svg>
    );
  }
  if (kind === 'fork') {
    return (
      <svg {...p}>
        <circle cx="6" cy="5.5" r="2.2" />
        <circle cx="18" cy="5.5" r="2.2" />
        <circle cx="12" cy="18.5" r="2.2" />
        <path d="M6 7.7v2.1a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7.7M12 12.8v3.5" />
      </svg>
    );
  }
  return (
    <svg {...p}>
      <path d="M4 9h10a5 5 0 1 1 0 10H9" />
      <path d="m8 5-4 4 4 4" />
    </svg>
  );
}

function MessageActions({
  targetKey,
  copiedKey,
  onCopy,
  onFork,
  onRevert,
}: {
  targetKey: string;
  copiedKey: string | null;
  onCopy: () => void;
  onFork: () => void;
  onRevert: () => void;
}) {
  const copied = copiedKey === targetKey;
  return (
    <div className="kova-msg-actions" role="group" aria-label="Message actions">
      <button type="button" className="kova-msg-act" aria-label={copied ? 'Copied' : 'Copy'} title={copied ? 'Copied' : 'Copy'} onClick={onCopy}>
        <ActionGlyph kind={copied ? 'check' : 'copy'} />
      </button>
      <button type="button" className="kova-msg-act" aria-label="Fork from here" title="Fork into new session" onClick={onFork}>
        <ActionGlyph kind="fork" />
      </button>
      <button type="button" className="kova-msg-act" aria-label="Revert to here" title="Revert and edit prompt" onClick={onRevert}>
        <ActionGlyph kind="revert" />
      </button>
    </div>
  );
}

export default function KovaWorkRun({
  providerId,
  pendingPrompt,
  resetKey,
  onClearPending,
  onOpenSettings,
  onForkPrompt,
  onRevertPrompt,
}: {
  providerId: string;
  pendingPrompt: string;
  resetKey?: string | number;
  onClearPending: () => void;
  onOpenSettings: () => void;
  onForkPrompt: (prompt: string) => void;
  onRevertPrompt: (prompt: string) => void;
}) {
  const available = isTauri();
  const [repos, setRepos] = useState<string[]>([]);
  const [repoCwd, setRepoCwd] = useState('');
  const [activeRun, setActiveRun] = useState<RunHandle | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [turns, setTurns] = useState<MessageTurn[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setTurns([]);
    setActiveRun(null);
    setActiveTurnId(null);
  }, [resetKey]);

  useEffect(() => {
    if (!available) return;
    invoke<string[]>('harness_trusted_repos_list').then(list => {
      if (Array.isArray(list)) {
        setRepos(list);
        if (list.length > 0 && !repoCwd) setRepoCwd(list[0]);
      }
    }, () => {});
  }, [available, repoCwd]);

  useEffect(() => {
    if (!pendingPrompt.trim()) return;
    const prompt = pendingPrompt.trim();
    onClearPending();
    const id = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!available) {
      setTurns(prev => [...prev, {
        id,
        prompt,
        output: '',
        error: 'Open the Tauri desktop app to run your signed-in coding CLI.',
        bin: '',
        status: 'error',
      }]);
      return;
    }
    if (!repoCwd) {
      setTurns(prev => [...prev, {
        id,
        prompt,
        output: '',
        error: 'Add a trusted repository in Settings → Trusted repos first.',
        bin: '',
        status: 'error',
      }]);
      return;
    }
    setTurns(prev => [...prev, { id, prompt, output: '', error: '', bin: '', status: 'running' }]);
    setActiveTurnId(id);
    offsetRef.current = 0;
    invoke<RunHandle>('agent_run_start', { providerId, repoCwd, prompt }).then(
      handle => {
        setActiveRun(handle);
        setTurns(prev => prev.map(t => (t.id === id ? { ...t, bin: handle.bin } : t)));
      },
      reason => {
        setActiveTurnId(null);
        setTurns(prev => prev.map(t => (t.id === id ? { ...t, status: 'error', error: String(reason) } : t)));
      },
    );
  }, [pendingPrompt, onClearPending, available, providerId, repoCwd]);

  useEffect(() => {
    if (!available || !activeRun || !activeTurnId) return;
    let alive = true;
    const turnId = activeTurnId;
    const timer = window.setInterval(() => {
      invoke<RunPoll>('agent_run_poll', {
        runId: activeRun.runId,
        offset: offsetRef.current,
      }).then(res => {
        if (!alive) return;
        offsetRef.current = res.nextOffset;
        if (res.chunk) {
          setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, output: t.output + res.chunk } : t)));
          if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
        }
        if (res.done) {
          const nextError = res.error
            ? res.error
            : res.exitCode && res.exitCode !== 0
              ? `Exited with code ${res.exitCode}`
              : '';
          setTurns(prev => prev.map(t => (
            t.id === turnId
              ? { ...t, status: nextError ? 'error' : 'done', error: nextError }
              : t
          )));
          setActiveTurnId(null);
          window.clearInterval(timer);
        }
      }, reason => {
        if (!alive) return;
        setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, status: 'error', error: String(reason) } : t)));
        setActiveTurnId(null);
        window.clearInterval(timer);
      });
    }, 200);
    return () => { alive = false; window.clearInterval(timer); };
  }, [available, activeRun, activeTurnId]);

  async function cancelRun() {
    if (!available || !activeRun) return;
    try {
      await invoke<boolean>('agent_run_cancel', { runId: activeRun.runId });
    } catch {
      // Poll loop surfaces errors.
    }
  }

  function copyText(key: string, text: string) {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(cur => (cur === key ? null : cur)), 1200);
  }

  function revertTo(index: number) {
    const target = turns[index];
    if (!target) return;
    const revertingActive = activeTurnId !== null && turns.slice(index).some(t => t.id === activeTurnId);
    if (revertingActive) {
      void cancelRun();
      setActiveTurnId(null);
      setActiveRun(null);
    }
    setTurns(prev => prev.slice(0, index));
    onRevertPrompt(target.prompt);
  }

  const running = activeTurnId !== null;
  const lastTurn = turns[turns.length - 1];
  const showControls = available || running;
  if (!showControls && turns.length === 0) return null;

  return (
    <section className="kova-run" aria-label="Live agent output">
      {showControls && (
        <div className="kova-run-controls">
          {available && (repos.length > 0 ? (
            <select aria-label="Trusted repo" value={repoCwd} disabled={running} onChange={e => setRepoCwd(e.target.value)}>
              {repos.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          ) : (
            <button type="button" onClick={onOpenSettings}>Add trusted repo</button>
          ))}
          {running && (
            <button type="button" className="kova-run-stop" onClick={() => void cancelRun()}>Stop</button>
          )}
          {lastTurn && (
            <span className="kova-run-state" data-state={lastTurn.status}>
              {lastTurn.status === 'running' ? `Running ${lastTurn.bin || ''}…` : lastTurn.status === 'done' ? 'Done' : 'Error'}
            </span>
          )}
        </div>
      )}

      {turns.length > 0 && (
        <div className="kova-turns">
          {turns.map((turn, idx) => (
            <div key={turn.id} className="kova-turn">
              <div className="kova-msg kova-msg-user">
                <p className="kova-msg-bubble">{turn.prompt}</p>
                <MessageActions
                  targetKey={`${turn.id}-u`}
                  copiedKey={copiedKey}
                  onCopy={() => copyText(`${turn.id}-u`, turn.prompt)}
                  onFork={() => onForkPrompt(turn.prompt)}
                  onRevert={() => revertTo(idx)}
                />
              </div>

              {turn.error && <p className="kova-run-error" role="alert">{turn.error}</p>}

              {turn.output && (
                <div className="kova-msg kova-msg-ai">
                  <div className="kova-run-panel">
                    <pre ref={idx === turns.length - 1 ? logRef : undefined} className="kova-run-log">{turn.output}</pre>
                  </div>
                  <MessageActions
                    targetKey={`${turn.id}-a`}
                    copiedKey={copiedKey}
                    onCopy={() => copyText(`${turn.id}-a`, turn.output)}
                    onFork={() => onForkPrompt(turn.prompt)}
                    onRevert={() => revertTo(idx)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

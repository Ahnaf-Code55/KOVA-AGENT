import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { PREVIEW_PROVIDERS } from './providersCatalog';

type RunHandle = { runId: string; providerId: string; bin: string; repoCwd: string };
type RunPoll = {
  runId: string;
  chunk: string;
  nextOffset: number;
  done: boolean;
  exitCode: number | null;
  error: string | null;
};

type EngineToolOutcome = { call_id: string; name: string; ok: boolean; output: string };
type EngineUsage = { inputTokens: number; outputTokens: number; totalTokens: number };
type EngineHandle = { runId: string; sessionId: string };
type EnginePoll = {
  runId: string;
  sessionId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  turns: number;
  text: string;
  toolCalls: EngineToolOutcome[];
  usage: EngineUsage;
  error: string | null;
  done: boolean;
};

type MessageTurn = {
  id: string;
  mode: 'cli' | 'engine';
  prompt: string;
  output: string;
  error: string;
  bin: string;
  sessionId?: string;
  toolCalls?: EngineToolOutcome[];
  usage?: EngineUsage;
  chainStatus?: 'ok' | 'broken';
  status: 'running' | 'done' | 'error';
};

const ENGINE_PROVIDERS = PREVIEW_PROVIDERS.filter(
  p => p.authMethod === 'api_key' || p.authMethod === 'local',
);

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
  workspaceId,
  providerId,
  pendingPrompt,
  resetKey,
  onClearPending,
  onOpenSettings,
  onForkPrompt,
  onRevertPrompt,
}: {
  workspaceId?: string;
  providerId: string;
  pendingPrompt: string;
  resetKey?: string | number;
  onClearPending: () => void;
  onOpenSettings: () => void;
  onForkPrompt: (prompt: string) => void;
  onRevertPrompt: (prompt: string) => void;
}) {
  const available = isTauri();
  const [mode, setMode] = useState<'cli' | 'engine'>('cli');
  const [repos, setRepos] = useState<string[]>([]);
  const [repoCwd, setRepoCwd] = useState('');
  const [cliModel, setCliModel] = useState('');
  const [engineProviderId, setEngineProviderId] = useState('openrouter-api');
  const [engineModel, setEngineModel] = useState('anthropic/claude-sonnet-4');
  const [activeRun, setActiveRun] = useState<{ runId: string; mode: 'cli' | 'engine' } | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [turns, setTurns] = useState<MessageTurn[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const logRef = useRef<HTMLPreElement>(null);

  const selectedEngineProvider = ENGINE_PROVIDERS.find(p => p.id === engineProviderId);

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
        mode,
        prompt,
        output: '',
        error: 'Open the Tauri desktop app to run your signed-in coding CLI or Rust tool-calling engine.',
        bin: '',
        status: 'error',
      }]);
      return;
    }
    if (!repoCwd) {
      setTurns(prev => [...prev, {
        id,
        mode,
        prompt,
        output: '',
        error: 'Add a trusted repository in Settings → Trusted repos first.',
        bin: '',
        status: 'error',
      }]);
      return;
    }

    if (mode === 'engine') {
      const model = engineModel.trim() || selectedEngineProvider?.modelHint || '';
      if (!model) {
        setTurns(prev => [...prev, { id, mode, prompt, output: '', error: 'Enter a model ID first.', bin: '', status: 'error' }]);
        return;
      }
      setTurns(prev => [...prev, { id, mode, prompt, output: '', error: '', bin: `${engineProviderId} · ${model}`, status: 'running', toolCalls: [] }]);
      setActiveTurnId(id);
      invoke<EngineHandle>('engine_run_start', {
        workspaceId: workspaceId || 'company',
        provider: engineProviderId,
        model,
        repoCwd,
        prompt,
        secretName: selectedEngineProvider?.secretName ?? null,
      }).then(
        handle => {
          setActiveRun({ runId: handle.runId, mode: 'engine' });
          setTurns(prev => prev.map(t => (t.id === id ? { ...t, sessionId: handle.sessionId } : t)));
        },
        reason => {
          setActiveTurnId(null);
          setTurns(prev => prev.map(t => (t.id === id ? { ...t, status: 'error', error: String(reason) } : t)));
        },
      );
      return;
    }

    setTurns(prev => [...prev, { id, mode, prompt, output: '', error: '', bin: '', status: 'running' }]);
    setActiveTurnId(id);
    offsetRef.current = 0;
    invoke<RunHandle>('agent_run_start', {
      providerId,
      repoCwd,
      prompt,
      model: cliModel.trim() || null,
    }).then(
      handle => {
        setActiveRun({ runId: handle.runId, mode: 'cli' });
        setTurns(prev => prev.map(t => (t.id === id ? { ...t, bin: handle.bin } : t)));
      },
      reason => {
        setActiveTurnId(null);
        setTurns(prev => prev.map(t => (t.id === id ? { ...t, status: 'error', error: String(reason) } : t)));
      },
    );
  }, [pendingPrompt, onClearPending, available, mode, providerId, repoCwd, cliModel, engineProviderId, engineModel, selectedEngineProvider, workspaceId]);

  useEffect(() => {
    if (!available || !activeRun || !activeTurnId) return;
    let alive = true;
    const turnId = activeTurnId;
    const timer = window.setInterval(() => {
      if (activeRun.mode === 'engine') {
        invoke<EnginePoll>('engine_run_poll', { runId: activeRun.runId }).then(res => {
          if (!alive) return;
          setTurns(prev => prev.map(t => (
            t.id === turnId
              ? {
                ...t,
                output: res.text,
                toolCalls: res.toolCalls,
                usage: res.usage,
                sessionId: res.sessionId,
                status: res.done ? (res.status === 'completed' ? 'done' : 'error') : 'running',
                error: res.error ?? (res.status === 'cancelled' ? 'Cancelled' : ''),
              }
              : t
          )));
          if (res.done) {
            setActiveTurnId(null);
            window.clearInterval(timer);
          }
        }, reason => {
          if (!alive) return;
          setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, status: 'error', error: String(reason) } : t)));
          setActiveTurnId(null);
          window.clearInterval(timer);
        });
        return;
      }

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
    }, 220);
    return () => { alive = false; window.clearInterval(timer); };
  }, [available, activeRun, activeTurnId]);

  async function cancelRun() {
    if (!available || !activeRun) return;
    try {
      const cmd = activeRun.mode === 'engine' ? 'engine_run_cancel' : 'agent_run_cancel';
      await invoke(cmd, { runId: activeRun.runId });
    } catch {
      // Poll loop surfaces errors.
    }
  }

  async function verifyTurnChain(turnId: string, sessionId: string) {
    if (!available) return;
    try {
      const res = await invoke<{ ok: boolean }>('engine_session_verify', { sessionId });
      setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, chainStatus: res.ok ? 'ok' : 'broken' } : t)));
    } catch {
      setTurns(prev => prev.map(t => (t.id === turnId ? { ...t, chainStatus: 'broken' } : t)));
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
          {available && (
            <div className="kova-mode-seg" role="group" aria-label="Execution mode">
              <button type="button" aria-pressed={mode === 'cli'} disabled={running} onClick={() => setMode('cli')}>CLI</button>
              <button type="button" aria-pressed={mode === 'engine'} disabled={running} onClick={() => setMode('engine')}>Engine</button>
            </div>
          )}
          {available && (repos.length > 0 ? (
            <select aria-label="Trusted repo" value={repoCwd} disabled={running} onChange={e => setRepoCwd(e.target.value)}>
              {repos.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          ) : (
            <button type="button" onClick={onOpenSettings}>Add trusted repo</button>
          ))}
          {available && mode === 'cli' && (
            <>
              <input
                type="text"
                className="kova-run-model"
                aria-label="CLI model override"
                list="kova-cli-model-presets"
                placeholder={providerId === 'opencode-sub' ? 'Model (e.g. x-preview-f-free)' : 'Default model'}
                value={cliModel}
                disabled={running}
                onChange={e => setCliModel(e.target.value)}
                maxLength={96}
              />
              <datalist id="kova-cli-model-presets">
                <option value="x-preview-f-free" />
                <option value="nemotron-3-ultra-free" />
                <option value="nemotron-3.5-lightning-free" />
                <option value="big-pickle" />
                <option value="opencode-go/kimi-k3" />
              </datalist>
            </>
          )}
          {available && mode === 'engine' && (
            <>
              <select
                aria-label="Engine API provider"
                value={engineProviderId}
                disabled={running}
                onChange={e => {
                  const nextId = e.target.value;
                  setEngineProviderId(nextId);
                  const found = ENGINE_PROVIDERS.find(p => p.id === nextId);
                  if (found?.modelHint) setEngineModel(found.modelHint);
                }}
              >
                {ENGINE_PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <input
                type="text"
                className="kova-run-model"
                aria-label="Engine model"
                placeholder="Model ID"
                value={engineModel}
                disabled={running}
                onChange={e => setEngineModel(e.target.value)}
                maxLength={128}
              />
            </>
          )}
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

              {turn.toolCalls && turn.toolCalls.length > 0 && (
                <div className="kova-tool-chips" aria-label="Tool calls">
                  {turn.toolCalls.map(tc => (
                    <span key={tc.call_id} className="kova-tool-chip" data-ok={tc.ok ? 'true' : 'false'} title={tc.output.slice(0, 240)}>
                      {tc.name} {tc.ok ? '✓' : '×'}
                    </span>
                  ))}
                  {turn.usage && turn.usage.totalTokens > 0 && (
                    <span className="kova-tool-chip kova-usage-chip">{turn.usage.totalTokens} tok</span>
                  )}
                  {turn.sessionId && (
                    <button
                      type="button"
                      className="kova-tool-chip kova-chain-btn"
                      data-ok={turn.chainStatus === 'ok' ? 'true' : turn.chainStatus === 'broken' ? 'false' : undefined}
                      onClick={() => void verifyTurnChain(turn.id, turn.sessionId!)}
                    >
                      {turn.chainStatus === 'ok' ? 'Chain ✓' : turn.chainStatus === 'broken' ? 'Broken!' : 'Verify chain'}
                    </button>
                  )}
                </div>
              )}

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

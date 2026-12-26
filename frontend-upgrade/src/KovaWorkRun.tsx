import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { detectRunTarget } from './engineRouting';
import { PREVIEW_PROVIDERS } from './providersCatalog';
import { TRUSTED_REPOS_CHANGED_EVENT, emitTrustedReposChanged, pickAndTrustFolder, pickFolderOnly } from './pickFolder';
import { classifyKitKind, extractKitsFromOutput, kitKindLabel, type KitItem } from './kits';
import { emitToast } from './toastLogic';
import { MarkdownOutput } from './components/MarkdownOutput';
import { KovaThinking } from './components/KovaThinking';
import { extractThinkingAndText, suggestFollowUps } from './components/outputLogic';
import { composeSystemPrompt, loadSystemPromptConfig } from './systemPrompt';
import { stripContextHints } from './promptTokens';
import { loadCapabilities } from './capabilities';
import { loadSessionTurns, saveSessionTurns } from './sessionTurns';
import kovaLogo from './assets/kova-logo.png';
import './kits.css';

type RunHandle = { runId: string; providerId: string; bin: string; repoCwd: string };
type RunPoll = {
  runId: string;
  chunk: string;
  nextOffset: number;
  done: boolean;
  exitCode: number | null;
  error: string | null;
};

type PermissionMode = 'manual' | 'ask' | 'accept_edits' | 'bypass';
type PendingApproval = {
  callId: string;
  toolName: string;
  summary: string;
  argsPreview: string;
  allowAcceptEdits: boolean;
};
type EngineToolOutcome = { call_id: string; name: string; ok: boolean; output: string };
type EngineUsage = { inputTokens: number; outputTokens: number; totalTokens: number };
type EngineHandle = { runId: string; sessionId: string };
type EnginePoll = {
  runId: string;
  sessionId: string;
  status: 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  turns: number;
  text: string;
  toolCalls: EngineToolOutcome[];
  usage: EngineUsage;
  pendingApproval: PendingApproval | null;
  permissionMode: PermissionMode;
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
  startedAt?: number;
  status: 'running' | 'done' | 'error';
};

const ENGINE_PROVIDERS = PREVIEW_PROVIDERS.filter(
  p => p.authMethod === 'api_key' || p.authMethod === 'local',
);

function ActionGlyph({ kind }: { kind: 'copy' | 'check' | 'fork' | 'revert' | 'edit' | 'regen' }) {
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
  if (kind === 'edit') {
    return (
      <svg {...p}>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </svg>
    );
  }
  if (kind === 'regen') {
    return (
      <svg {...p}>
        <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
        <path d="M21 3v5h-5" />
        <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
        <path d="M3 21v-5h5" />
      </svg>
    );
  }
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
  onEdit,
  onRegen,
}: {
  targetKey: string;
  copiedKey: string | null;
  onCopy: () => void;
  onFork: () => void;
  onRevert: () => void;
  onEdit?: () => void;
  onRegen?: () => void;
}) {
  const copied = copiedKey === targetKey;
  return (
    <div className="kova-msg-actions" role="group" aria-label="Message actions">
      <button type="button" className="kova-msg-act" aria-label={copied ? 'Copied' : 'Copy'} title={copied ? 'Copied' : 'Copy'} onClick={onCopy}>
        <ActionGlyph kind={copied ? 'check' : 'copy'} />
      </button>
      {onEdit && (
        <button type="button" className="kova-msg-act" aria-label="Edit prompt" title="Edit and resend" onClick={onEdit}>
          <ActionGlyph kind="edit" />
        </button>
      )}
      {onRegen && (
        <button type="button" className="kova-msg-act" aria-label="Regenerate response" title="Regenerate response" onClick={onRegen}>
          <ActionGlyph kind="regen" />
        </button>
      )}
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
  chatSessionId,
  chatSessionTitle,
  providerId,
  runMode = 'engine',
  permissionMode = 'ask',
  engineProviderId: controlledProviderId,
  engineModel: controlledModel,
  pendingPrompt,
  resetKey,
  onClearPending,
  onOpenSettings,
  onForkPrompt,
  onRevertPrompt,
  onBusyChange,
  stopSignal,
  onKitsExtracted,
  onOpenKit,
  kitsEnabled = true,
  onActiveChange,
}: {
  workspaceId?: string;
  chatSessionId?: string | null;
  chatSessionTitle?: string;
  providerId: string;
  runMode?: 'engine' | 'cli';
  permissionMode?: PermissionMode;
  engineProviderId?: string;
  engineModel?: string;
  onEngineModelChange?: (model: string) => void;
  pendingPrompt: string;
  resetKey?: string | number;
  onClearPending: () => void;
  onOpenSettings: () => void;
  onForkPrompt: (prompt: string) => void;
  onRevertPrompt: (prompt: string) => void;
  onBusyChange?: (busy: boolean) => void;
  stopSignal?: number;
  onKitsExtracted?: (kits: KitItem[]) => void;
  onOpenKit?: (kit: KitItem) => void;
  kitsEnabled?: boolean;
  onActiveChange?: (active: boolean) => void;
}) {
  const available = isTauri();
  const [repoCwd, setRepoCwd] = useState('');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [trustCandidate, setTrustCandidate] = useState('');
  const [trustPrompt, setTrustPrompt] = useState<string | null>(null);
  const [trustError, setTrustError] = useState('');
  const [trustBusy, setTrustBusy] = useState(false);
  const [internalProviderId] = useState('openrouter-api');
  const [internalModel] = useState('anthropic/claude-sonnet-4');
  const engineProviderId = controlledProviderId ?? internalProviderId;
  const engineModel = controlledModel ?? internalModel;
  const [activeRun, setActiveRun] = useState<{ runId: string; mode: 'cli' | 'engine' } | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [turns, setTurns] = useState<MessageTurn[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const runScrollRef = useRef<HTMLElement>(null);
  const nearBottomRef = useRef(true);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [showJumpDown, setShowJumpDown] = useState(false);
  const sessionIdRef = useRef<string | null>(null);
  const prevStopRef = useRef(stopSignal ?? 0);
  const emittedKitTurnsRef = useRef(new Set<string>());
  const notifiedTurnsRef = useRef(new Set<string>());
  const lastApprovalToastRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingApproval) {
      lastApprovalToastRef.current = null;
      return;
    }
    if (lastApprovalToastRef.current === pendingApproval.callId) return;
    lastApprovalToastRef.current = pendingApproval.callId;
    emitToast({
      category: 'question_permission',
      title: `Approval needed: ${pendingApproval.toolName}`,
      body: pendingApproval.summary,
      sticky: true,
    });
  }, [pendingApproval]);

  useEffect(() => {
    for (const turn of turns) {
      if (turn.status !== 'done' || notifiedTurnsRef.current.has(turn.id)) continue;
      notifiedTurnsRef.current.add(turn.id);
      const isResearch = Boolean(turn.toolCalls && turn.toolCalls.length > 0);
      emitToast({
        category: isResearch ? 'research_complete' : 'response_finished',
        title: isResearch ? 'Research complete' : 'Response finished',
        body: turn.prompt.slice(0, 90),
      });
    }
  }, [turns]);

  useEffect(() => {
    if (!onKitsExtracted) return;
    for (const turn of turns) {
      if (turn.status !== 'done' || !turn.output || emittedKitTurnsRef.current.has(turn.id)) continue;
      emittedKitTurnsRef.current.add(turn.id);
      const found = extractKitsFromOutput(turn.output, turn.id, turn.prompt);
      if (found.length > 0) onKitsExtracted(found);
    }
  }, [turns, onKitsExtracted]);

  const selectedEngineProvider = ENGINE_PROVIDERS.find(p => p.id === engineProviderId);
  const scopeKey = workspaceId || 'company';
  const hydratedSessionRef = useRef<string | null>(null);
  const prevResetRef = useRef<string | number | undefined>(resetKey);

  useEffect(() => {
    const resetChanged = prevResetRef.current !== resetKey;
    prevResetRef.current = resetKey;
    if (resetChanged && !chatSessionId) {
      setTurns([]);
      setActiveRun(null);
      setActiveTurnId(null);
      setPendingApproval(null);
      sessionIdRef.current = null;
      hydratedSessionRef.current = null;
      return;
    }
    if (!chatSessionId) {
      if (hydratedSessionRef.current !== null) {
        setTurns([]);
        setActiveRun(null);
        setActiveTurnId(null);
        setPendingApproval(null);
        sessionIdRef.current = null;
        hydratedSessionRef.current = null;
      }
      return;
    }
    const targetKey = `${scopeKey}:${chatSessionId}`;
    if (hydratedSessionRef.current === targetKey && !resetChanged) return;
    // Do not wipe the live turn we just started when a brand-new chatSessionId is assigned.
    if (hydratedSessionRef.current === null && activeTurnId !== null) {
      hydratedSessionRef.current = targetKey;
      return;
    }
    const saved = loadSessionTurns(scopeKey, chatSessionId);
    setActiveRun(null);
    setActiveTurnId(null);
    setPendingApproval(null);
    setTurns(saved.turns);
    sessionIdRef.current = saved.engineSessionId;
    hydratedSessionRef.current = targetKey;

    if (saved.turns.length === 0 && available && chatSessionTitle) {
      let alive = true;
      const wanted = chatSessionTitle.trim().toLowerCase();
      void invoke<Array<{ id: string; title: string }>>('engine_session_list', { workspaceId: scopeKey })
        .then(async list => {
          if (!alive || !Array.isArray(list)) return;
          const match = list.find(s => s.id === chatSessionId) ?? list.find(s => (s.title || '').trim().toLowerCase() === wanted);
          if (!match) return;
          const events = await invoke<Array<{ seq: number; eventType: string; payloadJson: string; createdAtMs: number }>>(
            'engine_session_events',
            { sessionId: match.id },
          );
          if (!alive || !Array.isArray(events)) return;
          const recovered: MessageTurn[] = [];
          for (const ev of events) {
            let text = '';
            try {
              const p = JSON.parse(ev.payloadJson) as { text?: unknown };
              if (typeof p.text === 'string') text = p.text;
            } catch {
              continue;
            }
            if (!text.trim()) continue;
            if (ev.eventType === 'user_prompt') {
              recovered.push({
                id: `sql-${ev.seq}`,
                mode: 'engine',
                prompt: text,
                output: '',
                error: '',
                bin: '',
                sessionId: match.id,
                startedAt: ev.createdAtMs,
                status: 'done',
              });
            } else if (ev.eventType === 'assistant_message' && recovered.length > 0) {
              recovered[recovered.length - 1] = {
                ...recovered[recovered.length - 1],
                output: text,
                status: 'done',
              };
            }
          }
          if (recovered.length > 0 && hydratedSessionRef.current === targetKey) {
            sessionIdRef.current = match.id;
            setTurns(recovered);
            saveSessionTurns(scopeKey, chatSessionId, match.id, recovered);
          }
        })
        .catch(() => {});
      return () => { alive = false; };
    }
  }, [resetKey, chatSessionId, chatSessionTitle, scopeKey, activeTurnId, available]);

  useEffect(() => {
    if (!chatSessionId) return;
    const targetKey = `${scopeKey}:${chatSessionId}`;
    if (hydratedSessionRef.current !== targetKey) return;
    if (turns.length === 0) return;
    saveSessionTurns(scopeKey, chatSessionId, sessionIdRef.current, turns);
  }, [scopeKey, chatSessionId, turns]);

  useEffect(() => {
    onBusyChange?.(activeTurnId !== null);
  }, [activeTurnId, onBusyChange]);

  useEffect(() => {
    if (stopSignal !== undefined && stopSignal !== prevStopRef.current) {
      prevStopRef.current = stopSignal;
      if (activeRun) void cancelRun();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopSignal]);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    const refresh = () => {
      invoke<string[]>('harness_trusted_repos_list').then(list => {
        if (!alive) return;
        if (Array.isArray(list) && list.length > 0) {
          setRepoCwd(prev => (prev && list.includes(prev) ? prev : list[0]));
        } else {
          setRepoCwd('');
        }
      }, () => {});
    };
    refresh();
    invoke<string>('harness_current_dir').then(cwd => {
      if (alive && typeof cwd === 'string' && cwd.trim()) {
        setTrustCandidate(prev => prev || cwd.trim());
      }
    }, () => {});
    window.addEventListener(TRUSTED_REPOS_CHANGED_EVENT, refresh);
    return () => {
      alive = false;
      window.removeEventListener(TRUSTED_REPOS_CHANGED_EVENT, refresh);
    };
  }, [available]);

  function startPromptWithRepo(prompt: string, targetRepo: string) {
    if (activeRun && activeTurnId) {
      const prevCmd = activeRun.mode === 'engine' ? 'engine_run_cancel' : 'agent_run_cancel';
      void invoke(prevCmd, { runId: activeRun.runId }).catch(() => {});
      setPendingApproval(null);
    }
    const target = detectRunTarget(prompt);
    const mode: 'cli' | 'engine' = runMode === 'cli' ? 'cli' : target.mode;
    const resolvedCliProvider = target.mode === 'cli' && target.providerId ? target.providerId : providerId;
    const id = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    if (mode === 'engine') {
      const model = engineModel.trim() || selectedEngineProvider?.modelHint || '';
      if (!model) {
        setTurns(prev => [...prev, { id, mode, prompt, output: '', error: 'Enter a model ID first.', bin: '', status: 'error' }]);
        return;
      }
      setTurns(prev => [...prev, { id, mode, prompt, output: '', error: '', bin: `${engineProviderId} · ${model}`, status: 'running', toolCalls: [], startedAt: Date.now() }]);
      setActiveTurnId(id);
      invoke<EngineHandle>('engine_run_start', {
        workspaceId: workspaceId || 'company',
        provider: engineProviderId,
        model,
        repoCwd: targetRepo,
        prompt,
        sessionId: sessionIdRef.current,
        secretName: selectedEngineProvider?.secretName ?? null,
        permissionMode,
        systemPrompt: composeSystemPrompt(loadSystemPromptConfig()),
        toolAccess: loadCapabilities().toolAccess,
      }).then(
        handle => {
          sessionIdRef.current = handle.sessionId;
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

    setTurns(prev => [...prev, { id, mode, prompt, output: '', error: '', bin: '', status: 'running', startedAt: Date.now() }]);
    setActiveTurnId(id);
    offsetRef.current = 0;
    invoke<RunHandle>('agent_run_start', {
      providerId: resolvedCliProvider,
      repoCwd: targetRepo,
      prompt,
      model: null,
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
  }

  async function browseTrustFolder() {
    if (!available || trustBusy) return;
    setTrustError('');
    try {
      const picked = await pickFolderOnly(trustCandidate);
      if (picked) setTrustCandidate(picked);
    } catch (reason) {
      setTrustError(String(reason));
    }
  }

  async function resetBreakerAndRetry(errMsg: string, resumePrompt: string) {
    if (!available) return;
    const match = errMsg.match(/Circuit breaker is open for '([^']+)'/);
    const agentId = match?.[1] || engineProviderId;
    try {
      await invoke('harness_breaker_reset', { agentId });
    } catch {
      // Surface through a clean retry if breaker is already closed or reset failed.
    }
    if (repoCwd) startPromptWithRepo(resumePrompt, repoCwd);
    else setTrustPrompt(resumePrompt);
  }

  async function pickFolderAndRetry(resumePrompt?: string) {
    if (!available || trustBusy) return;
    setTrustBusy(true);
    setTrustError('');
    try {
      const chosen = await pickAndTrustFolder(repoCwd || trustCandidate);
      if (chosen) {
        setRepoCwd(chosen);
        setTrustCandidate(chosen);
        setTrustPrompt(null);
        if (resumePrompt) startPromptWithRepo(resumePrompt, chosen);
      }
    } catch (reason) {
      setTrustError(String(reason));
    } finally {
      setTrustBusy(false);
    }
  }

  async function confirmTrustFolder() {
    const clean = trustCandidate.trim();
    if (!clean || trustBusy) return;
    setTrustBusy(true);
    setTrustError('');
    try {
      const updated = await invoke<string[]>('harness_trusted_repo_add', { path: clean });
      const chosen = Array.isArray(updated) && updated.length > 0 ? updated[updated.length - 1] : clean;
      setRepoCwd(chosen);
      emitTrustedReposChanged({ selected: chosen, repos: Array.isArray(updated) ? updated : [chosen] });
      const resume = trustPrompt;
      setTrustPrompt(null);
      if (resume) startPromptWithRepo(resume, chosen);
    } catch (reason) {
      setTrustError(String(reason));
    } finally {
      setTrustBusy(false);
    }
  }

  useEffect(() => {
    if (!pendingPrompt.trim()) return;
    const prompt = pendingPrompt.trim();
    onClearPending();
    if (!available) {
      const target = detectRunTarget(prompt);
      const mode: 'cli' | 'engine' = runMode === 'cli' ? 'cli' : target.mode;
      const id = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setTurns(prev => [...prev, {
        id,
        mode,
        prompt,
        output: '',
        error: 'Open the Tauri desktop app to run the Rust engine or a signed-in coding CLI.',
        bin: '',
        status: 'error',
      }]);
      return;
    }
    if (!repoCwd) {
      setTrustError('');
      setTrustPrompt(prompt);
      return;
    }
    startPromptWithRepo(prompt, repoCwd);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPrompt, onClearPending, available, providerId, runMode, repoCwd, engineProviderId, engineModel, selectedEngineProvider, workspaceId]);

  useEffect(() => {
    if (!available || !activeRun || !activeTurnId) return;
    let alive = true;
    const turnId = activeTurnId;
    const timer = window.setInterval(() => {
      if (activeRun.mode === 'engine') {
        invoke<EnginePoll>('engine_run_poll', { runId: activeRun.runId }).then(res => {
          if (!alive) return;
          setPendingApproval(res.done ? null : (res.pendingApproval ?? null));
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
          setPendingApproval(null);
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
          if (runScrollRef.current) runScrollRef.current.scrollTop = runScrollRef.current.scrollHeight;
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

  async function respondApproval(decision: 'approve' | 'accept_edits' | 'deny') {
    if (!available || !activeRun || !pendingApproval) return;
    const callId = pendingApproval.callId;
    setPendingApproval(null);
    try {
      await invoke('engine_run_approve', { runId: activeRun.runId, callId, decision });
    } catch {
      // Poll loop surfaces errors.
    }
  }

  async function cancelRun() {
    if (!available || !activeRun) return;
    setPendingApproval(null);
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
    const prevSid = target.sessionId ?? sessionIdRef.current;
    if (available && prevSid && index === 0) {
      void invoke('engine_session_revert', { sessionId: prevSid, toSeq: 0 }).catch(() => {});
      sessionIdRef.current = null;
    }
    setTurns(prev => prev.slice(0, index));
    onRevertPrompt(target.prompt);
  }

  const running = activeTurnId !== null;
  const hasContent = running || turns.length > 0 || Boolean(trustPrompt);

  function sendInteractivePrompt(prompt: string) {
    const clean = prompt.trim();
    if (!clean || !available) return;
    if (!repoCwd) {
      setTrustPrompt(clean);
      return;
    }
    startPromptWithRepo(clean, repoCwd);
  }

  function rerunFromIndex(index: number, nextPrompt: string) {
    const clean = nextPrompt.trim();
    if (!clean) return;
    const target = turns[index];
    if (!target) return;
    const prevSid = target.sessionId ?? sessionIdRef.current;
    if (available && prevSid && index === 0) {
      void invoke('engine_session_revert', { sessionId: prevSid, toSeq: 0 }).catch(() => {});
      sessionIdRef.current = null;
    }
    setEditingIdx(null);
    setEditDraft('');
    setTurns(prev => prev.slice(0, index));
    sendInteractivePrompt(clean);
  }

  function openCanvasFromSnippet(title: string, language: string, content: string) {
    if (!onOpenKit) return;
    const kit: KitItem = {
      id: `kit-canvas-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: title.slice(0, 64),
      kind: classifyKitKind(language, content),
      language,
      content,
      createdAtMs: Date.now(),
      version: 1,
    };
    onOpenKit(kit);
  }

  function handleRunScroll() {
    const el = runScrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = dist <= 96;
    nearBottomRef.current = near;
    setShowJumpDown(!near && el.scrollHeight > el.clientHeight + 48);
  }

  function jumpToBottom() {
    const el = runScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    nearBottomRef.current = true;
    setShowJumpDown(false);
  }

  useEffect(() => {
    onActiveChange?.(hasContent);
  }, [hasContent, onActiveChange]);

  useEffect(() => {
    if (!hasContent || !runScrollRef.current || !nearBottomRef.current) return;
    runScrollRef.current.scrollTop = runScrollRef.current.scrollHeight;
  }, [hasContent, turns]);

  if (!hasContent) return null;

  return (
    <section ref={runScrollRef} onScroll={handleRunScroll} className="kova-run" aria-label="Live agent output">
      {trustPrompt && (
        <div className="kova-trust-card" role="dialog" aria-label="Trust this folder">
          <strong className="kova-trust-title">Do you trust this folder?</strong>
          <p className="kova-trust-desc">
            KOVA will be able to read, create, edit, move, delete files, and run allowlisted commands inside this directory.
          </p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              className="kova-trust-input"
              style={{ flex: 1 }}
              aria-label="Folder path to trust"
              placeholder="/path/to/your/project"
              value={trustCandidate}
              disabled={trustBusy}
              onChange={e => setTrustCandidate(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void confirmTrustFolder(); }}
            />
            <button type="button" className="kova-trust-btn" disabled={trustBusy} onClick={() => void browseTrustFolder()}>
              Browse…
            </button>
          </div>
          {trustError && <p className="kova-run-error" role="alert">{trustError}</p>}
          <div className="kova-trust-actions">
            <button type="button" className="kova-trust-btn-primary" disabled={trustBusy || !trustCandidate.trim()} onClick={() => void confirmTrustFolder()}>
              {trustBusy ? 'Trusting…' : 'Yes, trust this folder'}
            </button>
            <button type="button" className="kova-trust-btn" disabled={trustBusy} onClick={() => setTrustPrompt(null)}>
              Not now
            </button>
          </div>
        </div>
      )}
      {pendingApproval && (
        <div className="kova-trust-card" role="dialog" aria-label="Approve tool action">
          <strong className="kova-trust-title">
            Allow <span className="sp-mono">{pendingApproval.toolName}</span>?
          </strong>
          <p className="kova-trust-desc">{pendingApproval.summary}</p>
          <pre className="kova-run-log" style={{ maxHeight: 110, margin: 0 }}>{pendingApproval.argsPreview}</pre>
          <div className="kova-trust-actions">
            <button type="button" className="kova-trust-btn-primary" onClick={() => void respondApproval('approve')}>
              Approve
            </button>
            {pendingApproval.allowAcceptEdits && (
              <button type="button" className="kova-trust-btn" onClick={() => void respondApproval('accept_edits')}>
                Accept edits
              </button>
            )}
            <button type="button" className="kova-trust-btn" onClick={() => void respondApproval('deny')}>
              Deny
            </button>
          </div>
        </div>
      )}
      {turns.length > 0 && (
        <div className="kova-turns">
          {turns.map((turn, idx) => {
            const parsed = extractThinkingAndText(turn.output || '');
            const isLast = idx === turns.length - 1;
            const followUps = isLast && turn.status === 'done' && parsed.body
              ? suggestFollowUps(turn.prompt, parsed.body)
              : [];
            const hasSteps = Boolean(parsed.thinking) || Boolean(turn.toolCalls && turn.toolCalls.length > 0);
            const stepsOpen = Boolean(expandedThinking[turn.id]);

            return (
              <div key={turn.id} className="kova-turn">
                <div className="kova-msg kova-msg-user">
                  {editingIdx === idx ? (
                    <div className="kova-inline-edit">
                      <textarea
                        aria-label="Edit prompt"
                        value={editDraft}
                        autoFocus
                        onChange={e => setEditDraft(e.target.value)}
                        onKeyDown={e => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            rerunFromIndex(idx, editDraft);
                          } else if (e.key === 'Escape') {
                            setEditingIdx(null);
                          }
                        }}
                      />
                      <div className="kova-inline-edit-actions">
                        <button type="button" className="kova-ui-btn" onClick={() => setEditingIdx(null)}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="kova-ui-btn"
                          disabled={!editDraft.trim()}
                          onClick={() => rerunFromIndex(idx, editDraft)}
                        >
                          Save &amp; Send
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="kova-msg-bubble">{stripContextHints(turn.prompt)}</p>
                      <MessageActions
                        targetKey={`${turn.id}-u`}
                        copiedKey={copiedKey}
                        onCopy={() => copyText(`${turn.id}-u`, stripContextHints(turn.prompt))}
                        onEdit={() => { setEditingIdx(idx); setEditDraft(turn.prompt); }}
                        onFork={() => onForkPrompt(turn.prompt)}
                        onRevert={() => revertTo(idx)}
                      />
                    </>
                  )}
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

                {turn.error && (
                  <p className="kova-run-error" role="alert">
                    {turn.error}
                    {(turn.error.includes('not trusted') || turn.error.includes('Trusted repos')) && (
                      <>
                        {' '}
                        <button type="button" className="kova-run-link" onClick={() => void pickFolderAndRetry(turn.prompt)}>
                          Choose folder…
                        </button>
                      </>
                    )}
                    {turn.error.includes('Circuit breaker is open') && (
                      <>
                        {' '}
                        <button type="button" className="kova-run-link" onClick={() => void resetBreakerAndRetry(turn.error, turn.prompt)}>
                          Reset breaker &amp; retry
                        </button>
                      </>
                    )}
                    {(turn.error.includes('Missing Vault API key') ||
                      turn.error.includes('Authentication failed') ||
                      turn.error.includes('Secret vault')) && (
                      <>
                        {' '}
                        <button type="button" className="kova-run-link" onClick={onOpenSettings}>
                          Open Settings
                        </button>
                      </>
                    )}
                  </p>
                )}

                {(turn.output || turn.status === 'running') && (
                  <div className="kova-msg kova-msg-ai" data-running={turn.status === 'running' ? 'true' : undefined}>
                    <div className="kova-ai-row">
                      <span className="kova-ai-gutter" aria-hidden="true">
                        <img src={kovaLogo} alt="" width={20} height={20} />
                      </span>
                      <div className="kova-ai-body">
                        {hasSteps && (
                          <div className="kova-steps">
                            <button
                              type="button"
                              className="kova-steps-toggle"
                              aria-expanded={stepsOpen}
                              onClick={() => setExpandedThinking(prev => ({ ...prev, [turn.id]: !prev[turn.id] }))}
                            >
                              {stepsOpen ? '▾' : '▸'} {parsed.thinking ? 'Thought' : 'Steps'}
                              {turn.toolCalls && turn.toolCalls.length > 0 ? ` · ${turn.toolCalls.length} tool call${turn.toolCalls.length === 1 ? '' : 's'}` : ''}
                            </button>
                            {stepsOpen && (
                              <div className="kova-steps-body">
                                {parsed.thinking ? parsed.thinking : (
                                  turn.toolCalls?.map(tc => `${tc.ok ? '✓' : '×'} ${tc.name}: ${tc.output.slice(0, 180)}`).join('\n')
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        {turn.status === 'running' && !parsed.body && (
                          <KovaThinking
                            startedAt={turn.startedAt}
                            label={turn.toolCalls && turn.toolCalls.length > 0
                              ? turn.toolCalls[turn.toolCalls.length - 1].name
                              : (turn.bin || undefined)}
                            onStop={() => void cancelRun()}
                          />
                        )}
                        {parsed.body && (
                          <div className="kova-run-panel">
                            <MarkdownOutput
                              text={parsed.body}
                              onPrompt={sendInteractivePrompt}
                              onOpenCanvas={onOpenKit ? openCanvasFromSnippet : undefined}
                            />
                          </div>
                        )}
                        {turn.status === 'running' && parsed.body && (
                          <KovaThinking
                            compact
                            startedAt={turn.startedAt}
                            label={turn.toolCalls && turn.toolCalls.length > 0
                              ? turn.toolCalls[turn.toolCalls.length - 1].name
                              : undefined}
                            onStop={() => void cancelRun()}
                          />
                        )}
                        {(() => {
                          const turnKits = kitsEnabled && turn.status === 'done' ? extractKitsFromOutput(parsed.body || turn.output, turn.id, turn.prompt) : [];
                          if (turnKits.length === 0) return null;
                          return (
                            <div className="kova-kit-cards" aria-label="Generated Kits">
                              {turnKits.map(kit => (
                                <button
                                  key={kit.id}
                                  type="button"
                                  className="kova-kit-card"
                                  onClick={() => onOpenKit?.(kit)}
                                >
                                  <span className="kova-kit-card-left">
                                    <span className="kits-kind-pill">{kitKindLabel(kit.kind, kit.language)}</span>
                                    <span className="kova-kit-card-copy">
                                      <span className="kova-kit-card-title">{kit.title}</span>
                                      <span className="kova-kit-card-meta">v{kit.version} · {kit.content.split('\n').length} lines</span>
                                    </span>
                                  </span>
                                  <span className="kova-kit-card-cta">Open Kit ›</span>
                                </button>
                              ))}
                            </div>
                          );
                        })()}
                        {parsed.body && (
                          <MessageActions
                            targetKey={`${turn.id}-a`}
                            copiedKey={copiedKey}
                            onCopy={() => copyText(`${turn.id}-a`, parsed.body)}
                            onRegen={() => rerunFromIndex(idx, turn.prompt)}
                            onFork={() => onForkPrompt(turn.prompt)}
                            onRevert={() => revertTo(idx)}
                          />
                        )}
                        {followUps.length > 0 && (
                          <div className="kova-followups" aria-label="Follow-up suggestions">
                            {followUps.map(label => (
                              <button
                                key={label}
                                type="button"
                                className="kova-followup-chip"
                                onClick={() => sendInteractivePrompt(label)}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {showJumpDown && (
        <button type="button" className="kova-jump-bottom" onClick={jumpToBottom} aria-label="Scroll to latest message">
          ↓ Latest
        </button>
      )}
    </section>
  );
}

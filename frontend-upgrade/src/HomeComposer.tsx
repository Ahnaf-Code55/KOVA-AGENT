import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Attachment01Icon, Globe02Icon } from '@hugeicons/core-free-icons';
import PromptBar from './components/PromptBar';
import './kova-prompt.css';
import { RELAY_MAX_BODY } from './relayChat';
import {
  AGENT_RUN_POLL_MS,
  agentRunCancelPayload,
  agentRunPollPayload,
  agentRunStartPayload,
  agentRunStatusLabel,
  applyAgentRunSnapshot,
  createAgentRunState,
  formatAgentRunUsage,
  parseAgentRunCancelResult,
  parseAgentRunRoutes,
  parseAgentRunSnapshot,
  parseAgentRunStart,
  terminalAgentRunState,
  type AgentRunRoute,
  type AgentRunViewState,
} from './agentRun';

type SpeechResult = { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> };
type SpeechInput = {
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechInput;
  webkitSpeechRecognition?: new () => SpeechInput;
};

const commands = ['Recent', 'Tasks', 'AI Team', 'Live dashboard', 'Hide bot'];
const commandName = (page: string) => '/' + page.toLowerCase().replaceAll(' ', '');
const sources = [
  { key: 'files', name: 'Text files', description: 'Add a text file to the draft', icon: Attachment01Icon, attach: true },
  { key: 'web', name: 'Web search', description: 'Mention a web search request', icon: Globe02Icon },
];
const models = [
  { key: 'claude-sub', name: 'Claude CLI', tag: 'Subscription' },
  { key: 'codex-sub', name: 'Codex CLI', tag: 'Subscription' },
  { key: 'gemini-sub', name: 'Gemini CLI', tag: 'OAuth' },
  { key: 'opencode-sub', name: 'OpenCode CLI', tag: 'Subscription' },
];
const promptCommands = commands.map(page => ({ key: commandName(page).slice(1), name: commandName(page), description: page }));

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  const text = String(reason ?? '').trim();
  return text || 'Direct API run failed';
}

export default function HomeComposer({ draft, setDraft, onNavigate, onHideBot, onModelChange, onProviderChange, onEffortChange, onStartSession, workspaceId = null }: {

  draft: string;
  setDraft: (value: string) => void;
  onNavigate: (page: string) => void;
  onHideBot?: () => void;
  onModelChange?: (name: string) => void;
  onProviderChange?: (id: string) => void;
  onEffortChange?: (effort: string) => void;
  workspaceId?: string | null;
  onStartSession?: (message: string) => void;
}) {
  const available = isTauri();
  const file = useRef<HTMLInputElement>(null);
  const fileResult = useRef<((name?: string) => void) | null>(null);
  const contents = useRef(new Map<string, string>());
  const speech = useRef<SpeechInput | null>(null);
  const startSeqRef = useRef(0);
  const runRef = useRef<AgentRunViewState | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [notice, setNotice] = useState('');
  const [routes, setRoutes] = useState<AgentRunRoute[]>([]);
  const [routeLoadError, setRouteLoadError] = useState('');
  const [run, setRun] = useState<AgentRunViewState | null>(null);
  const [runPrompt, setRunPrompt] = useState('');
  const [runRouteName, setRunRouteName] = useState('');
  const [runError, setRunError] = useState('');
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const enabledRoutes = routes.filter(route => route.enabled);
  const directModels = enabledRoutes.map(route => ({
    key: route.id,
    name: route.model,
    tag: `${route.provider} · ${route.tier}`,
  }));
  const promptModels = [...models, ...directModels];
  const activeRunId = run && !run.done ? run.runId : null;
  const running = Boolean(run && !run.done);

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  useEffect(() => {
    const input = file.current;
    const cancel = () => { fileResult.current?.(); fileResult.current = null; };
    input?.addEventListener('cancel', cancel);
    return () => {
      input?.removeEventListener('cancel', cancel);
      cancel();
      speech.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!available) return;
    let active = true;
    setRouteLoadError('');
    invoke<unknown>('router_config_read')
      .then(raw => {
        if (!active) return;
        try {
          setRoutes(parseAgentRunRoutes(raw));
        } catch (reason) {
          setRoutes([]);
          setRouteLoadError(errorMessage(reason));
        }
      })
      .catch(reason => {
        if (!active) return;
        setRoutes([]);
        setRouteLoadError(errorMessage(reason));
      });
    return () => { active = false; };
  }, [available]);

  useEffect(() => {
    if (!activeRunId || !available) return;
    let stopped = false;
    let timer: number | undefined;
    const runId = activeRunId;

    const poll = async () => {
      try {
        const raw = await invoke<unknown>('agent_run_poll', agentRunPollPayload(runId));
        if (stopped) return;
        const snapshot = parseAgentRunSnapshot(raw);
        if (snapshot.runId !== runId) return;
        setRun(previous => (previous && previous.runId === runId ? applyAgentRunSnapshot(previous, snapshot) : previous));
        if (!snapshot.done) {
          timer = window.setTimeout(() => { void poll(); }, AGENT_RUN_POLL_MS);
        }
      } catch (reason) {
        if (stopped) return;
        const message = errorMessage(reason);
        setRunError(message);
        setRun(previous => (previous && previous.runId === runId ? terminalAgentRunState(previous, 'failed', message) : previous));
      }
    };

    timer = window.setTimeout(() => { void poll(); }, 0);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [activeRunId, available]);

  useEffect(() => () => {
    startSeqRef.current += 1;
    const active = runRef.current;
    if (active && !active.done) {
      void invoke('agent_run_cancel', agentRunCancelPayload(active.runId)).catch(() => {});
    }
  }, []);

  async function beginRun(route: AgentRunRoute, prompt: string, effort: string | undefined, submittedDraft: string) {
    const seq = ++startSeqRef.current;
    setStarting(true);
    setNotice('');
    setRunError('');
    try {
      const payload = agentRunStartPayload({
        workspaceId,
        routeId: route.id,
        prompt,
        effort,
      });
      const raw = await invoke<unknown>('agent_run_start', payload);
      if (seq !== startSeqRef.current) return;
      const started = parseAgentRunStart(raw);
      setRun(createAgentRunState(started.runId));
      setRunPrompt(payload.prompt);
      setRunRouteName(`${route.provider} · ${route.model}`);
      if (draftRef.current === submittedDraft) setDraft('');
    } catch (reason) {
      if (seq !== startSeqRef.current) return;
      setNotice(errorMessage(reason));
    } finally {
      if (seq === startSeqRef.current) setStarting(false);
    }
  }

  async function cancelRun() {
    const current = runRef.current;
    if (!available || !current || current.done || cancelling) return;
    setCancelling(true);
    setRunError('');
    try {
      const raw = await invoke<unknown>('agent_run_cancel', agentRunCancelPayload(current.runId));
      setRun(previous => {
        if (!previous || previous.runId !== current.runId) return previous;
        const snapshot = parseAgentRunCancelResult(raw);
        return snapshot && snapshot.runId === previous.runId
          ? applyAgentRunSnapshot(previous, snapshot)
          : terminalAgentRunState(previous, 'cancelled');
      });
    } catch (reason) {
      setRunError(errorMessage(reason));
    } finally {
      setCancelling(false);
    }
  }

  function attach(): Promise<string | undefined> {
    return new Promise(resolve => {
      if (!file.current) { resolve(undefined); return; }
      fileResult.current?.();
      fileResult.current = resolve;
      file.current.click();
    });
  }

  async function readFile(selected?: File) {
    const finish = fileResult.current;
    fileResult.current = null;
    if (!selected || !finish) { finish?.(); return; }
    try {
      if (selected.size > RELAY_MAX_BODY) throw new Error('Choose a text file smaller than 8 KB.');
      const text = await selected.text();
      if (text.includes('\0')) throw new Error('Only text files can be added.');
      contents.current.set(selected.name, text);
      setNotice('');
      finish(selected.name);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not read the file.');
      finish();
    }
  }

  function dictate(): Promise<string | undefined> {
    const Recognition = (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
    if (!Recognition) { setNotice('Voice input is unavailable in this browser.'); return Promise.resolve(undefined); }
    return new Promise(resolve => {
      const session = new Recognition();
      let words = '';
      speech.current = session;
      session.onresult = event => {
        words = Array.from(event.results).filter(result => result.isFinal).map(result => result[0].transcript).join(' ');
      };
      session.onerror = () => setNotice('Microphone access failed. Check browser permissions.');
      session.onend = () => { speech.current = null; resolve(words || undefined); };
      try { session.start(); setNotice(''); }
      catch { speech.current = null; setNotice('Could not start voice input.'); resolve(undefined); }
    });
  }

  function send(text: string, attachments: string[], modelKey?: string, effort?: string) {
    const command = commands.find(page => commandName(page) === text.trim().toLowerCase());
    if (command && !attachments.length) {
      setDraft('');
      if (command === 'Hide bot') onHideBot?.();
      else onNavigate(command);
      return;
    }
    const message = [text, ...attachments.map(name => contents.current.get(name) ?? '')].filter(Boolean).join('\n');
    if (message.length > RELAY_MAX_BODY) {
      setNotice('The message and attachments exceed the 8 KB limit. Remove a file or shorten the draft.');
      return false;
    }
    const route = available ? enabledRoutes.find(candidate => candidate.id === modelKey) : undefined;
    if (route) {
      if (starting || running) return false;
      setNotice('');
      void beginRun(route, message, effort, draft);
      return true;
    }
    setNotice('');
    if (onStartSession) {
      onStartSession(message);
      setDraft('');
      return true;
    }
    setDraft(message);
    onNavigate('Recent');
    return true;
  }

  return <div className="kova-prompt">
    <input ref={file} type="file" accept="text/*,.md,.json,.csv,.ts,.tsx,.js,.py,.yaml,.yml" hidden
      onChange={event => { void readFile(event.target.files?.[0]); event.target.value = ''; }} />
    <PromptBar value={draft} onChange={setDraft} placeholder="Ask anything"
      sources={sources} commands={promptCommands} models={promptModels} efforts={['Low', 'Medium', 'High', 'Extra', 'Max']}
      busy={running || cancelling}
      onSend={(text, detail) => send(text, detail.attachments, detail.model?.key, detail.effort)}
      onStop={() => void cancelRun()}
      onAttach={attach}
      onDictate={dictate} onStopDictate={() => speech.current?.stop()}
      onModelChange={model => { onModelChange?.(model.name); if (models.some(item => item.key === model.key)) onProviderChange?.(model.key); }}
      onEffortChange={effort => onEffortChange?.(effort)}
      background="var(--surface)" color="var(--text)" menuBackground="var(--surface)"
      sparkColor="var(--accent)" sparkBoost={1.35} width={540} radius={18} maxRows={5}
      morphDuration={280} squash={0.18} tilt={10} pressScale={0.93} />
    {notice && <p className="composer-notice" role="status">{notice}</p>}
    {starting && <p className="composer-notice" role="status">Starting direct API run…</p>}
    {available && routeLoadError && !running && (
      <p className="composer-notice" role="status">Direct API routes unavailable ({routeLoadError}). Prompts open in Recent.</p>
    )}
    {available && !routeLoadError && !running && !directModels.length && (
      <p className="composer-notice" role="status">No enabled model routes. Configure one in Settings → Model router to run direct API completions here.</p>
    )}
    {run && (
      <section className="composer-run" aria-label="Direct API response" aria-live="polite">
        <div className="composer-run-head">
          <div>
            <span className="composer-run-eyebrow">Direct API{runRouteName ? ` · ${runRouteName}` : ''}</span>
            <strong>{agentRunStatusLabel(run.status)}</strong>
          </div>
          {!run.done && (
            <button type="button" className="composer-run-btn" disabled={cancelling} onClick={() => void cancelRun()}>
              {cancelling ? 'Cancelling…' : 'Cancel'}
            </button>
          )}
        </div>
        {run.text
          ? <pre className="composer-run-text">{run.text}</pre>
          : !run.done
            ? <p className="composer-run-placeholder">Waiting for streamed tokens…</p>
            : null}
        {(run.error || runError) && <p className="composer-run-error" role="alert">{run.error ?? runError}</p>}
        <div className="composer-run-foot">
          {run.usage ? <span>{formatAgentRunUsage(run.usage)}</span> : <span>Token usage will appear when reported.</span>}
          {run.done && (
            <div className="composer-run-actions">
              {runPrompt && (
                <button type="button" className="composer-run-btn" onClick={() => {
                  setDraft(runPrompt);
                  setRun(null);
                  setRunError('');
                }}>
                  Reuse prompt
                </button>
              )}
              <button type="button" className="composer-run-btn" onClick={() => {
                setRun(null);
                setRunError('');
              }}>
                Dismiss
              </button>
            </div>
          )}
        </div>
      </section>
    )}
  </div>;
}

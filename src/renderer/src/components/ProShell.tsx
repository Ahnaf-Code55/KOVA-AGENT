import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useStore, type Agent } from '@/store/store';
import { useAppTheme, toggleAppTheme } from '@/design/theme';
import { ProViewPanel, type ProNavKey } from './ProViews';
import { CommandPalette } from './CommandPalette';
import {
  BrowserPreviewDrawer,
  DesktopTakeoverHud,
  RaceModeModal,
  ReplayModal,
  SquadsModal
} from './ProFeaturePanels';
import {
  ACCENT_SKINS,
  routePromptComplexity,
  type AccentSkin,
  type ReplayEvent,
  type SquadPreset
} from './proFeatures';
import '@/design/proShell.css';

interface ProShellProps {
  version: string;
  floor: ReactNode;
  onOpenSettings: () => void;
  onAddAgent: () => void;
  onOpenOverlay?: (tab: string) => void;
}

const NAV_ITEMS: Array<{ key: ProNavKey; label: string; icon: string }> = [
  { key: 'home', label: 'Home', icon: '⌂' },
  { key: 'tasks', label: 'Tasks', icon: '☰' },
  { key: 'harness', label: 'Harness', icon: '🛡' },
  { key: 'inbox', label: 'Inbox', icon: '✉' },
  { key: 'automations', label: 'Automations', icon: '⚡' },
  { key: 'memory', label: 'Memory', icon: '◎' },
  { key: 'capabilities', label: 'Capabilities', icon: '⚙' },
  { key: 'integrations', label: 'Integrations', icon: '⌘' },
  { key: 'temps', label: 'Temps', icon: '◌' }
];

const MAX_TERM_CHARS = 40_000;

export function ProShell({
  version,
  floor,
  onOpenSettings,
  onAddAgent,
  onOpenOverlay
}: ProShellProps) {
  const agents = useStore((s) => s.agents);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const enqueueMessage = useStore((s) => s.enqueueMessage);

  const theme = useAppTheme();
  const [perfMode, setPerfMode] = useState<'eco' | 'full'>(() => {
    try {
      const saved = localStorage.getItem('ox-perf-mode');
      if (saved === 'eco' || saved === 'full') return saved;
    } catch { /* noop */ }
    const cth = window.cth as unknown as { isTauri?: boolean; platform?: string };
    return cth?.isTauri && cth?.platform === 'linux' ? 'eco' : 'full';
  });
  const [accent, setAccent] = useState<AccentSkin>(() => {
    try {
      const saved = localStorage.getItem('ox-accent-skin') as AccentSkin | null;
      if (saved && ACCENT_SKINS.some((s) => s.key === saved)) return saved;
    } catch { /* noop */ }
    return 'amber';
  });

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [outputOpen, setOutputOpen] = useState(false);
  const [outputTab, setOutputTab] = useState<'activity' | 'terminal' | 'diff'>('activity');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [squadsOpen, setSquadsOpen] = useState(false);
  const [raceOpen, setRaceOpen] = useState(false);
  const [replayOpen, setReplayOpen] = useState(false);

  const [takeoverActive, setTakeoverActive] = useState(false);
  const [takeoverPaused, setTakeoverPaused] = useState(false);
  const [autoReview, setAutoReview] = useState(false);
  const [smartRoute, setSmartRoute] = useState(true);
  const [listening, setListening] = useState(false);

  const [activeNav, setActiveNav] = useState<ProNavKey>('home');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [contextChips, setContextChips] = useState<string[]>([]);
  const [sendMode, setSendMode] = useState<'send' | 'steer'>('send');
  const [sentLog, setSentLog] = useState<Array<{ id: number; agentId: string; agentName: string; mode: 'send' | 'steer'; text: string; at: string }>>([]);
  const [replayEvents, setReplayEvents] = useState<ReplayEvent[]>([]);
  const [termBuffers, setTermBuffers] = useState<Record<string, string>>({});
  const [ptyCount, setPtyCount] = useState<number>(0);

  const [diffText, setDiffText] = useState('');
  const [diffStatus, setDiffStatus] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const termEndRef = useRef<HTMLDivElement | null>(null);
  const lastEscRef = useRef<number>(0);

  const toggleTheme = () => {
    const next = toggleAppTheme();
    try { localStorage.setItem('ox-pro-theme', next); } catch { /* noop */ }
  };

  const changeAccent = (next: AccentSkin) => {
    setAccent(next);
    try { localStorage.setItem('ox-accent-skin', next); } catch { /* noop */ }
  };

  const togglePerfMode = () => {
    setPerfMode((cur) => {
      const next = cur === 'eco' ? 'full' : 'eco';
      try { localStorage.setItem('ox-perf-mode', next); } catch { /* noop */ }
      return next;
    });
  };

  // Pause PixiJS ticker whenever user leaves the Home floor tab
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ox:floor-hidden', { detail: activeNav !== 'home' }));
  }, [activeNav]);

  // Global Cmd/Ctrl+K shortcut + Double-Esc Emergency Stop for DeskDive Takeover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape' && takeoverActive) {
        const now = Date.now();
        if (now - lastEscRef.current < 500) {
          setTakeoverActive(false);
          setTakeoverPaused(false);
          lastEscRef.current = 0;
        } else {
          lastEscRef.current = now;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [takeoverActive]);

  // Load saved replay events on mount
  useEffect(() => {
    const cth = window.cth as unknown as {
      replayRead?: () => Promise<{ events?: ReplayEvent[] }>;
    };
    cth?.replayRead?.()
      .then((res) => {
        if (Array.isArray(res?.events)) setReplayEvents(res.events);
      })
      .catch(() => undefined);
  }, []);

  const recordReplay = (kind: ReplayEvent['kind'], agentName: string, text: string) => {
    const ev: ReplayEvent = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      agentName,
      kind,
      text
    };
    setReplayEvents((prev) => [...prev.slice(-199), ev]);
    const cth = window.cth as unknown as { replayAppend?: (e: ReplayEvent) => Promise<unknown> };
    void cth?.replayAppend?.(ev);
  };

  const filteredAgents = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter((a) =>
      `${a.name} ${a.model ?? ''} ${a.description ?? ''}`.toLowerCase().includes(q)
    );
  }, [agents, query]);

  const liveCount = agents.length;
  const workingCount = agents.filter((a) => a.status === 'working' || a.status === 'thinking').length;
  const avgCtx = useMemo(() => {
    if (agents.length === 0) return 0;
    return Math.round(agents.reduce((sum, a) => sum + (a.progress || 0), 0) / agents.length);
  }, [agents]);

  const activeAgent: Agent | undefined = useMemo(
    () => agents.find((a) => a.id === selectedId) ?? agents.find((a) => a.isGod) ?? agents[0],
    [agents, selectedId]
  );

  const activePtyId = activeAgent?.ptyId || 'pty-god';
  const activeTermText = termBuffers[activePtyId] ?? '';
  const routeHint = useMemo(
    () => (smartRoute && draft.trim() ? routePromptComplexity(draft) : null),
    [smartRoute, draft]
  );

  // Subscribe to live Rust PTY data & exit events for the active agent
  useEffect(() => {
    const cth = window.cth as unknown as {
      onPtyData?: (id: string, cb: (chunk: string) => void) => () => void;
      onPtyExit?: (id: string, cb: (info: { id: string; exitCode: number | null }) => void) => () => void;
    };
    const offData = cth?.onPtyData?.(activePtyId, (chunk) => {
      setTermBuffers((prev) => {
        const next = (prev[activePtyId] ?? '') + chunk;
        return {
          ...prev,
          [activePtyId]: next.length > MAX_TERM_CHARS ? next.slice(-MAX_TERM_CHARS) : next
        };
      });
    });
    const offExit = cth?.onPtyExit?.(activePtyId, (info) => {
      setTermBuffers((prev) => ({
        ...prev,
        [activePtyId]: `${prev[activePtyId] ?? ''}\n[process exited with code ${info?.exitCode ?? 'unknown'}]\n`
      }));
    });
    return () => {
      offData?.();
      offExit?.();
    };
  }, [activePtyId]);

  const refreshDiff = () => {
    setDiffLoading(true);
    const cth = window.cth as unknown as {
      gitDiffSummary?: (cwd?: string) => Promise<{ ok: boolean; status: string; diff: string; truncated: boolean }>;
    };
    cth?.gitDiffSummary?.(activeAgent?.cwd)
      .then((res) => {
        setDiffStatus(res?.status || '');
        setDiffText(res?.diff ? (res.truncated ? `${res.diff}\n…[truncated]` : res.diff) : '');
        setDiffLoading(false);
      })
      .catch(() => {
        setDiffStatus('Unable to read git diff.');
        setDiffText('');
        setDiffLoading(false);
      });
  };

  useEffect(() => {
    if (outputOpen && outputTab === 'diff') refreshDiff();
  }, [outputOpen, outputTab, activeAgent?.cwd]);

  // Poll live PTY count while Office Status popover is open
  useEffect(() => {
    if (!limitsOpen) return;
    const cth = window.cth as unknown as { listPtys?: () => Promise<unknown[]> };
    cth?.listPtys?.()
      .then((list) => setPtyCount(Array.isArray(list) ? list.length : 0))
      .catch(() => setPtyCount(0));
  }, [limitsOpen]);

  // Keep terminal scrolled to bottom when new output arrives
  useEffect(() => {
    if (outputOpen && outputTab === 'terminal') {
      termEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [activeTermText, outputOpen, outputTab]);

  const isTauri = Boolean((window.cth as unknown as { isTauri?: boolean })?.isTauri);
  const agentLog = useMemo(
    () => sentLog.filter((e) => !activeAgent || e.agentId === activeAgent.id),
    [sentLog, activeAgent]
  );

  const handleSend = () => {
    const raw = draft.trim();
    if ((!raw && contextChips.length === 0) || !activeAgent) return;
    const prefix = contextChips.length > 0 ? contextChips.map((c) => `@${c}`).join(' ') + ' ' : '';
    const reviewSuffix = autoReview
      ? '\n\n[Auto-Review enabled: run typecheck/tests and summarize verification before finishing.]'
      : '';
    const text = `${prefix}${raw}${reviewSuffix}`.trim();

    if (sendMode === 'steer') {
      void (window.cth as unknown as { controlSteer?: (id: string, msg: string) => Promise<unknown> })
        .controlSteer?.(activeAgent.id, text);
    } else {
      enqueueMessage(activeAgent.id, text, { person: true });
    }
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setSentLog((prev) => [
      {
        id: Date.now() + prev.length,
        agentId: activeAgent.id,
        agentName: activeAgent.name,
        mode: sendMode,
        text,
        at
      },
      ...prev
    ]);
    setTermBuffers((prev) => ({
      ...prev,
      [activePtyId]: `${prev[activePtyId] ?? ''}\n> [${at}] (${sendMode}) ${text}\n`
    }));
    recordReplay(autoReview ? 'review' : sendMode === 'steer' ? 'steer' : 'prompt', activeAgent.name, text);
    setOutputOpen(true);
    setDraft('');
    setContextChips([]);
  };

  const handleLaunchSquad = (preset: SquadPreset) => {
    const target = activeAgent;
    if (target) {
      enqueueMessage(target.id, preset.kickoffPrompt, { person: true });
      recordReplay('squad', target.name, `Launched squad "${preset.name}": ${preset.kickoffPrompt}`);
      if (preset.id === 'desktop-ops') setTakeoverActive(true);
      setOutputOpen(true);
    }
  };

  const handleStartRace = (prompt: string, lanes: string[]) => {
    const target = activeAgent;
    const summary = `[Race Mode: ${lanes.join(' vs ')}] ${prompt}`;
    if (target) {
      enqueueMessage(target.id, summary, { person: true });
      recordReplay('race', target.name, summary);
      setOutputOpen(true);
    }
  };

  const handleVoiceDictate = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void };
      webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void };
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setContextChips((prev) => (prev.includes('voice-unavailable') ? prev : [...prev, 'voice-unavailable']));
      return;
    }
    try {
      const rec = new SR();
      rec.lang = 'en-US';
      setListening(true);
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript;
        if (transcript) setDraft((d) => `${d ? `${d} ` : ''}${transcript}`);
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleScreenSnip = async () => {
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setContextChips((prev) => (prev.includes('screen-capture') ? prev : [...prev, 'screen-capture']));
        return;
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = stream.getVideoTracks()[0];
      const tag = `snip-${new Date().toLocaleTimeString([], { hour12: false }).replace(/:/g, '')}.png`;
      track?.stop();
      setContextChips((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
      recordReplay('desktop', activeAgent?.name ?? 'User', `Captured screen context chip ${tag}`);
    } catch {
      // user cancelled capture dialog
    }
  };

  const openOverlay = (tab: string) => {
    onOpenOverlay?.(tab);
  };

  const statusText = (a: Agent) =>
    a.status === 'working' || a.status === 'thinking' ? 'Working' : a.status === 'blocked' ? 'Waiting' : 'Idle';

  const isBusy = (a?: Agent) => a?.status === 'working' || a?.status === 'thinking';

  return (
    <div className="ox-pro" data-ox-theme={theme} data-ox-accent={accent} data-ox-perf={perfMode}>
      {/* Desktop Control Safety HUD */}
      <DesktopTakeoverHud
        active={takeoverActive}
        paused={takeoverPaused}
        onTogglePause={() => setTakeoverPaused((v) => !v)}
        onStop={() => { setTakeoverActive(false); setTakeoverPaused(false); }}
      />

      {/* Top Bar */}
      <header className="ox-topbar">
        <div className="ox-topbar-left">
          <button
            type="button"
            className="ox-icon-btn"
            title="Toggle sidebar"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            ☰
          </button>
          <span className="ox-version">v{version}</span>
          <button
            type="button"
            className="ox-cmdk-trigger"
            title="Open Command Palette (Cmd/Ctrl+K)"
            onClick={() => setCmdkOpen(true)}
          >
            <span>⌘K</span>
            <span style={{ opacity: 0.6 }}>Search</span>
          </button>
        </div>

        <div className="ox-topbar-right">
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="Launch One-Click Agent Squad"
            onClick={() => setSquadsOpen(true)}
          >
            <span>Squads</span>
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="Parallel Race Mode"
            onClick={() => setRaceOpen(true)}
          >
            <span>Race</span>
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="Session Replay Timeline"
            onClick={() => setReplayOpen(true)}
          >
            <span>Replay</span>
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer', borderColor: takeoverActive ? 'var(--ox-acc)' : undefined }}
            title="Toggle DeskDive Desktop Control Safety HUD (2x Esc to stop)"
            onClick={() => {
              setTakeoverActive((v) => !v);
              setTakeoverPaused(false);
            }}
          >
            <span>{takeoverActive ? '● Takeover' : 'Takeover'}</span>
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="Toggle Live Browser Preview"
            onClick={() => setPreviewOpen((v) => !v)}
          >
            <span>{previewOpen ? 'Hide Preview' : 'Preview'}</span>
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="View active agents, skins & runtime status"
            onClick={() => setLimitsOpen((v) => !v)}
          >
            <span>{liveCount} live</span>
            <span style={{ opacity: 0.4 }}>|</span>
            <span>{isTauri ? 'Rust' : 'Web'}</span>
          </button>
          <button
            type="button"
            className="ox-icon-btn"
            title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            onClick={toggleTheme}
          >
            {theme === 'light' ? '☾' : '☀'}
          </button>
          <button
            type="button"
            className="ox-limits-pill"
            style={{ cursor: 'pointer' }}
            title="Toggle Live Output panel"
            onClick={() => setOutputOpen((v) => !v)}
          >
            <span>{outputOpen ? 'Hide Output' : 'Output'}</span>
            {sentLog.length > 0 && <span className="ox-id-pill">{sentLog.length}</span>}
          </button>
        </div>
      </header>

      {/* Limits, Runtime & Theme Skins Popover */}
      {limitsOpen && (
        <div className="ox-popover" role="dialog" aria-label="Usage and Skins">
          <div className="ox-info-top">
            <span className="ox-info-title">Office Status</span>
            <button type="button" className="ox-icon-btn" onClick={() => setLimitsOpen(false)}>✕</button>
          </div>
          <div className="ox-popover-row"><span>Backend</span><span>{isTauri ? 'Rust / Tauri v2' : 'Electron'}</span></div>
          <div className="ox-popover-row"><span>Agents live</span><span>{liveCount}</span></div>
          <div className="ox-popover-row"><span>Working now</span><span>{workingCount}</span></div>
          <div className="ox-popover-row"><span>Active PTYs</span><span>{ptyCount}</span></div>
          <div className="ox-popover-row"><span>Avg context</span><span>{avgCtx}%</span></div>
          <div className="ox-popover-row"><span>Version</span><span>v{version}</span></div>
          <div className="ox-popover-row" style={{ alignItems: 'center' }}>
            <span>Glass / CPU</span>
            <button
              type="button"
              className={perfMode === 'eco' ? 'ox-btn-toggle on' : 'ox-btn-toggle'}
              style={{ height: 22, padding: '0 8px', fontSize: 11 }}
              onClick={togglePerfMode}
            >
              {perfMode === 'eco' ? 'Eco (Low CPU)' : 'Full Glass'}
            </button>
          </div>
          <div className="ox-info-sub" style={{ fontWeight: 700, marginTop: 2 }}>Accent Skin</div>
          <div className="ox-swatch-row">
            {ACCENT_SKINS.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`ox-swatch ${accent === s.key ? 'active' : ''}`}
                style={{ background: s.swatch }}
                title={s.label}
                aria-label={s.label}
                onClick={() => changeAccent(s.key)}
              />
            ))}
          </div>
          <button type="button" className="ox-btn-ghost" onClick={() => { setLimitsOpen(false); onOpenSettings(); }}>
            Usage &amp; Settings
          </button>
        </div>
      )}

      {/* Body */}
      <div className="ox-body">
        {sidebarOpen && (
          <aside className="ox-sidebar">
            <div className="ox-brand-row">
              <div className="ox-brand-avatar">OX</div>
              <div>
                <div className="ox-brand-title">OFFICE-X</div>
                <div className="ox-brand-sub">PRO desktop shell</div>
              </div>
            </div>

            <nav className="ox-nav" aria-label="Main navigation">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={`ox-nav-item ${activeNav === item.key ? 'active' : ''}`}
                  onClick={() => setActiveNav(item.key)}
                >
                  <span style={{ width: 18, textAlign: 'center', opacity: 0.85 }}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>

            <button type="button" className="ox-add-btn" onClick={onAddAgent}>
              <span>+</span>
              <span>Add an agent</span>
            </button>

            <div className="ox-section-head">
              <span>Agents</span>
              <span className="ox-live-dot">
                <i /> {liveCount} live
              </span>
            </div>

            <input
              type="search"
              className="ox-search"
              placeholder="Search agents and notes"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />

            <div className="ox-roster">
              {filteredAgents.map((a) => {
                const selected = a.id === activeAgent?.id;
                const busy = isBusy(a);
                return (
                  <button
                    key={a.id}
                    type="button"
                    className={`ox-agent-card ${selected ? 'selected' : ''}`}
                    onClick={() => { select(a.id); setActiveNav('home'); }}
                  >
                    <div className="ox-agent-top">
                      <span className="ox-agent-name">
                        <span>{a.name}</span>
                        {a.isGod && <span className="ox-role-pill">orchestrator</span>}
                      </span>
                      <span className={`ox-status ${busy ? 'working' : ''}`}>
                        <i /> {statusText(a)}
                      </span>
                    </div>
                    <div className="ox-agent-meta">
                      <span>{a.model || a.provider || 'CLI default'}</span>
                      <span>{a.progress > 0 ? `${Math.round(a.progress)}% ctx` : 'ready'}</span>
                    </div>
                    <div className="ox-ctx-bar">
                      <span style={{ width: `${Math.min(100, Math.max(8, a.progress || 8))}%` }} />
                    </div>
                  </button>
                );
              })}
              {filteredAgents.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--ox-ink-3)', padding: '8px 6px' }}>
                  No matching agents.
                </div>
              )}
            </div>

            <div className="ox-sidebar-foot">
              <button type="button" className="ox-nav-item" onClick={onOpenSettings}>
                <span style={{ width: 18, textAlign: 'center' }}>⚙</span>
                <span>Settings</span>
              </button>
            </div>
          </aside>
        )}

        {/* Main Stage */}
        <main className="ox-main">
          <div className="ox-stage-card">
            <div className="ox-floor-wrap" style={{ display: activeNav === 'home' ? 'flex' : 'none' }}>
              {floor}
            </div>
            {activeNav !== 'home' && (
              <ProViewPanel
                activeNav={activeNav}
                agents={agents}
                activeAgent={activeAgent}
                onSelectAgent={select}
                onOpenClassicTab={openOverlay}
                onOpenSettings={onOpenSettings}
                onGoHome={() => setActiveNav('home')}
              />
            )}
          </div>

          {/* Bottom Composer Dock — Modern Floating Island */}
          <div className="ox-composer-shell">
            <section className="ox-composer" aria-label="Message composer">
              {draft.startsWith('/') && (
                <div className="ox-slash-menu" role="listbox" aria-label="Quick commands">
                  {[
                    { cmd: '/task ', desc: 'Assign a task card' },
                    { cmd: '/status', desc: 'Ask for current status' },
                    { cmd: '/compact', desc: 'Compact agent context' },
                    { cmd: '/clear', desc: 'Reset conversation' },
                    { cmd: '/steer ', desc: 'Steer active turn' }
                  ]
                    .filter((item) => item.cmd.startsWith(draft.trim().toLowerCase()))
                    .map((item) => (
                      <button
                        key={item.cmd}
                        type="button"
                        className="ox-slash-item"
                        onClick={() => setDraft(item.cmd)}
                      >
                        <span className="ox-slash-cmd">{item.cmd.trim()}</span>
                        <span className="ox-slash-desc">{item.desc}</span>
                      </button>
                    ))}
                </div>
              )}

              {contextChips.length > 0 && (
                <div className="ox-chip-row" aria-label="Attached context chips">
                  {contextChips.map((chip) => (
                    <span key={chip} className="ox-ctx-chip">
                      <span>@{chip}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${chip}`}
                        onClick={() => setContextChips((prev) => prev.filter((c) => c !== chip))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                className="ox-composer-input"
                rows={1}
                placeholder={`Ask ${activeAgent?.name ?? 'Michael'} anything or type / for commands…`}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
              />

              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) {
                    setContextChips((prev) => {
                      const next = new Set(prev);
                      for (const f of files) {
                        const pathForFile = (window.cth as unknown as { pathForFile?: (file: File) => string })?.pathForFile;
                        next.add(pathForFile?.(f) || f.name);
                      }
                      return Array.from(next);
                    });
                  }
                  e.target.value = '';
                }}
              />

              <div className="ox-composer-foot">
                <div className="ox-composer-left">
                  <span className="ox-target-chip">
                    <i className={`ox-pulse-dot ${isBusy(activeAgent) ? 'busy' : ''}`} />
                    <span>@{activeAgent?.name ?? 'Michael'}</span>
                  </span>
                  <button
                    type="button"
                    className="ox-tool-btn"
                    title="Quick commands (/)"
                    onClick={() => setDraft((d) => (d.startsWith('/') ? '' : '/'))}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                      <line x1="7" y1="20" x2="17" y2="4" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ox-tool-btn"
                    title="Attach @file context chip"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`ox-tool-btn ${listening ? 'listening' : ''}`}
                    title={listening ? 'Listening…' : 'Voice dictation'}
                    onClick={handleVoiceDictate}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" y1="19" x2="12" y2="23" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="ox-tool-btn"
                    title="Snip / capture screen context"
                    onClick={() => void handleScreenSnip()}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="3" width="18" height="18" rx="3" />
                      <circle cx="12" cy="12" r="3.5" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`ox-route-pill ${smartRoute ? 'on' : ''}`}
                    title="Smart Model Router: picks Fast/Free vs Balanced vs Flagship"
                    onClick={() => setSmartRoute((v) => !v)}
                  >
                    <span>{routeHint ? `⚡ ${routeHint.label}` : smartRoute ? '⚡ Auto' : 'Manual'}</span>
                  </button>
                  <button
                    type="button"
                    className={`ox-route-pill ${autoReview ? 'on' : ''}`}
                    title="Auto-Review Critic Loop: ask agent to run checks & review before finishing"
                    onClick={() => setAutoReview((v) => !v)}
                  >
                    <span>✓ Review</span>
                  </button>
                </div>

                <div className="ox-composer-right">
                  <span className="ox-kbd-hint">↵ send</span>
                  <div className="ox-send-mode">
                    <button
                      type="button"
                      className={sendMode === 'send' ? 'active' : ''}
                      onClick={() => setSendMode('send')}
                    >
                      Send
                    </button>
                    <button
                      type="button"
                      className={sendMode === 'steer' ? 'active' : ''}
                      onClick={() => setSendMode('steer')}
                    >
                      Steer
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`ox-send-circle ${draft.trim() || contextChips.length > 0 ? 'ready' : ''}`}
                    disabled={(!draft.trim() && contextChips.length === 0) || !activeAgent}
                    title={draft.trim() || contextChips.length > 0 ? 'Send message (Enter)' : 'Type a message'}
                    aria-label="Send message"
                    onClick={handleSend}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="12" y1="19" x2="12" y2="5" />
                      <polyline points="5 12 12 5 19 12" />
                    </svg>
                  </button>
                </div>
              </div>
            </section>
          </div>
        </main>

        {/* Optional Live Browser Preview Drawer */}
        <BrowserPreviewDrawer open={previewOpen} onClose={() => setPreviewOpen(false)} />

        {/* Right-Side Frosted Glass Output / Process / Diff Panel */}
        {outputOpen && (
          <aside className="ox-output-drawer" aria-label="Live output and process">
            <div className="ox-output-head">
              <div className="ox-output-title">
                <i className={`ox-pulse-dot ${isBusy(activeAgent) ? 'busy' : ''}`} />
                <span>@{activeAgent?.name ?? 'Michael'} Output</span>
              </div>
              <button
                type="button"
                className="ox-icon-btn"
                title="Close output panel"
                onClick={() => setOutputOpen(false)}
              >
                ✕
              </button>
            </div>

            <div className="ox-output-tabs">
              <div className="ox-seg" style={{ width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={outputTab === 'activity' ? 'active' : ''}
                  onClick={() => setOutputTab('activity')}
                >
                  Activity ({agentLog.length})
                </button>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={outputTab === 'terminal' ? 'active' : ''}
                  onClick={() => setOutputTab('terminal')}
                >
                  Terminal
                </button>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={outputTab === 'diff' ? 'active' : ''}
                  onClick={() => setOutputTab('diff')}
                >
                  Diff
                </button>
              </div>
            </div>

            <div className="ox-output-body">
              {outputTab === 'activity' ? (
                <>
                  <div className="ox-msg-card">
                    <div className="ox-msg-meta">
                      <span>Status</span>
                      <span className={`ox-status ${isBusy(activeAgent) ? 'working' : ''}`}>
                        <i /> {activeAgent ? statusText(activeAgent) : 'Idle'}
                      </span>
                    </div>
                    <div className="ox-info-sub">
                      {activeAgent?.action || 'Ready and waiting for your next prompt.'}
                    </div>
                  </div>

                  {agentLog.map((entry) => (
                    <div key={entry.id} className="ox-msg-card">
                      <div className="ox-msg-meta">
                        <span>→ @{entry.agentName} · {entry.mode === 'steer' ? 'Steer' : 'Queued'}</span>
                        <span>{entry.at}</span>
                      </div>
                      <div className="ox-msg-text">{entry.text}</div>
                    </div>
                  ))}

                  {agentLog.length === 0 && (
                    <div className="ox-empty" style={{ padding: '28px 16px' }}>
                      <div className="ox-empty-title">No output yet</div>
                      <p style={{ margin: 0, fontSize: 12 }}>Send a prompt below to track steps and live output here.</p>
                    </div>
                  )}
                </>
              ) : outputTab === 'terminal' ? (
                <>
                  <div className="ox-term-head">
                    <span>{activePtyId}</span>
                    <button
                      type="button"
                      className="ox-btn-ghost"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => setTermBuffers((prev) => ({ ...prev, [activePtyId]: '' }))}
                    >
                      Clear
                    </button>
                  </div>
                  <div className="ox-term-box">
                    {activeTermText ||
                      `[rust/tauri] pty stream listening on ${activePtyId} for ${activeAgent?.name ?? 'Michael'}…\nWaiting for live output.`}
                    <div ref={termEndRef} />
                  </div>
                </>
              ) : (
                <>
                  <div className="ox-term-head">
                    <span>{diffStatus ? `${diffStatus.split('\n').length} changed` : 'Working tree'}</span>
                    <button
                      type="button"
                      className="ox-btn-ghost"
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={refreshDiff}
                    >
                      {diffLoading ? 'Loading…' : 'Refresh'}
                    </button>
                  </div>
                  <div className="ox-diff-box">
                    {diffText
                      ? diffText.split('\n').map((line, i) => {
                          const cls = line.startsWith('+') && !line.startsWith('+++')
                            ? 'ox-diff-add'
                            : line.startsWith('-') && !line.startsWith('---')
                              ? 'ox-diff-del'
                              : line.startsWith('@@') || line.startsWith('diff ')
                                ? 'ox-diff-hdr'
                                : '';
                          return (
                            <div key={i} className={cls}>{line || ' '}</div>
                          );
                        })
                      : (diffStatus || 'Clean working tree — no uncommitted changes.')}
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Modals */}
      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        agents={agents}
        theme={theme}
        outputOpen={outputOpen}
        onSelectAgent={select}
        onNavigate={setActiveNav}
        onToggleTheme={toggleTheme}
        onToggleOutput={() => setOutputOpen((v) => !v)}
        onOpenSettings={onOpenSettings}
        onAddAgent={onAddAgent}
        onInsertCommand={(cmd) => {
          setActiveNav('home');
          setDraft(cmd);
        }}
      />
      <SquadsModal
        open={squadsOpen}
        onClose={() => setSquadsOpen(false)}
        onLaunch={handleLaunchSquad}
        onAddAgent={onAddAgent}
      />
      <RaceModeModal
        open={raceOpen}
        onClose={() => setRaceOpen(false)}
        agentNames={agents.map((a) => a.name)}
        onStartRace={handleStartRace}
      />
      <ReplayModal
        open={replayOpen}
        onClose={() => setReplayOpen(false)}
        events={replayEvents}
      />
    </div>
  );
}

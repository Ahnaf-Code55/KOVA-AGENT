import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { Icon } from './screens/work-icons';
import { useVisibilityPoll } from './hooks/useVisibilityPoll';
import { MiniPipIcon, PanelRightIcon } from './KovaWorkbench';
import { formatCompactUsage, type WorkbenchWidthMode } from './workbenchLogic';
import { TRUSTED_REPOS_CHANGED_EVENT } from './pickFolder';
import { RELAY_MAX_BODY } from './relayChat';
import type { ReportTask } from './reportTasks';
import './kova-status-panel.css';
import './kova-workbench.css';

type CacheStats = {
  cacheDir: string;
  files: number;
  bytes: number;
};

type RelayStatus = {
  running: boolean;
  host: string;
  port: number;
  rooms: number;
  totalMessages: number;
};

type EventStreamStatus = {
  running: boolean;
  port: number;
  subscribers: number;
  buffered: number;
  droppedEvents: number;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function pathBasename(dirPath: string): string {
  const cleaned = dirPath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cleaned;
}

/** Circular context-window ring gauge matching desktop agent inspector aesthetics. */
function UsageRing({ pct, tone }: { pct: number; tone: 'ok' | 'warn' | 'danger' }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;
  return (
    <svg className="ksp-ring" data-tone={tone} width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <circle className="ksp-ring-track" cx="8" cy="8" r={r} fill="none" strokeWidth="1.9" />
      <circle
        className="ksp-ring-fill"
        cx="8"
        cy="8"
        r={r}
        fill="none"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}

export default function KovaStatusPanel({
  workspace,
  draft,
  modelName,
  runMode = 'engine',
  cliProviderId = 'claude-sub',
  onRunModeChange,
  onCliProviderChange,
  tasks,
  workbenchOpen,
  workbenchWidth,
  onToggleWorkbench,
  onOpenSettings,
  onOpenExtensions,
}: {
  workspace: 'company' | 'personal';
  draft: string;
  modelName: string;
  runMode?: 'engine' | 'cli';
  cliProviderId?: string;
  onRunModeChange?: (mode: 'engine' | 'cli') => void;
  onCliProviderChange?: (providerId: string) => void;
  tasks: ReportTask[] | null;
  workbenchOpen: boolean;
  workbenchWidth: WorkbenchWidthMode;
  onToggleWorkbench: () => void;
  onOpenSettings: () => void;
  onOpenExtensions?: () => void;
}) {
  const available = isTauri();
  const [popover, setPopover] = useState<'none' | 'context' | 'mcp'>('none');
  const open = popover === 'context';
  const mcpOpen = popover === 'mcp';
  const [sectionsOpen, setSectionsOpen] = useState({
    context: true,
    extensions: true,
    progress: true,
    folder: true,
  });
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  const [stream, setStream] = useState<EventStreamStatus | null>(null);
  const [skillDraftCount, setSkillDraftCount] = useState<number | null>(null);
  const [mcpCounts, setMcpCounts] = useState<{ total: number; enabled: number } | null>(null);
  const [bundleCounts, setBundleCounts] = useState<{ plugins: number; skills: number } | null>(null);
  const [trustedRoot, setTrustedRoot] = useState('');
  const [statusErr, setStatusErr] = useState('');
  const [loading, setLoading] = useState(available);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadLiveStatus = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    const [cacheRes, relayRes, streamRes, skillsRes, mcpRes, bundlesRes, reposRes] = await Promise.allSettled([
      invoke<CacheStats>('ox_cache_stats'),
      invoke<RelayStatus>('relay_status'),
      invoke<EventStreamStatus>('event_stream_status'),
      invoke<unknown[]>('skills_suggest_from_reflections'),
      invoke<Array<{ enabled?: boolean }>>('mcp_server_list'),
      invoke<Array<{ kind?: string; enabled?: boolean }>>('plugin_bundle_list'),
      invoke<string[]>('harness_trusted_repos_list'),
    ]);
    if (!mountedRef.current) return true;
    let failures = 0;
    if (cacheRes.status === 'fulfilled') setCache(cacheRes.value); else failures += 1;
    if (relayRes.status === 'fulfilled') setRelay(relayRes.value); else failures += 1;
    if (streamRes.status === 'fulfilled') setStream(streamRes.value); else failures += 1;
    if (skillsRes.status === 'fulfilled' && Array.isArray(skillsRes.value)) {
      setSkillDraftCount(skillsRes.value.length);
    } else failures += 1;
    if (mcpRes.status === 'fulfilled' && Array.isArray(mcpRes.value)) {
      setMcpCounts({
        total: mcpRes.value.length,
        enabled: mcpRes.value.filter(s => s.enabled !== false).length,
      });
    } else failures += 1;
    if (bundlesRes.status === 'fulfilled' && Array.isArray(bundlesRes.value)) {
      const enabled = bundlesRes.value.filter(b => b.enabled !== false);
      setBundleCounts({
        plugins: enabled.filter(b => b.kind === 'plugin').length,
        skills: enabled.filter(b => b.kind === 'skill').length,
      });
    } else failures += 1;
    if (reposRes.status === 'fulfilled' && Array.isArray(reposRes.value)) {
      setTrustedRoot(reposRes.value[0] ?? '');
    } else failures += 1;
    setStatusErr(failures > 0 ? `${failures} status check${failures === 1 ? '' : 's'} unavailable` : '');
    setLoading(false);
    return failures < 7;
  }, [available]);

  useVisibilityPoll(loadLiveStatus, {
    intervalMs: 15_000,
    maxBackoffMs: 120_000,
    enabled: available,
    immediate: true,
  });

  useEffect(() => {
    if (!available) return;
    const onReposChanged = () => { void loadLiveStatus(); };
    window.addEventListener(TRUSTED_REPOS_CHANGED_EVENT, onReposChanged);
    return () => {
      window.removeEventListener(TRUSTED_REPOS_CHANGED_EVENT, onReposChanged);
    };
  }, [available, loadLiveStatus]);

  const draftBytes = useMemo(() => utf8Bytes(draft), [draft]);
  const draftPct = Math.min(100, Math.round((draftBytes / RELAY_MAX_BODY) * 100));
  const draftTone: 'ok' | 'warn' | 'danger' = draftBytes > RELAY_MAX_BODY ? 'danger' : draftPct >= 75 ? 'warn' : 'ok';

  const taskStats = useMemo(() => {
    if (!tasks || tasks.length === 0) return null;
    const done = tasks.filter(t => t.status === 'done').length;
    const openCount = tasks.length - done;
    return { total: tasks.length, done, openCount, pct: Math.round((done / tasks.length) * 100) };
  }, [tasks]);

  const liveOnline = Boolean(available && (relay?.running || stream?.running));
  const mcpLiveCount = mcpCounts?.enabled ?? 0;
  const pluginLiveCount = bundleCounts?.plugins ?? 0;
  const skillsLiveLabel = !available
    ? 'Desktop only'
    : loading
      ? 'Checking'
      : `${(bundleCounts?.skills ?? 0) > 0 ? `${bundleCounts!.skills} active · ` : ''}${skillDraftCount ?? 0} draft${(skillDraftCount ?? 0) === 1 ? '' : 's'}`;

  function toggleSection(key: 'context' | 'extensions' | 'progress' | 'folder') {
    setSectionsOpen(prev => ({ ...prev, [key]: !prev[key] }));
  }

  return (
    <div className="kova-top-tools" data-shifted={workbenchOpen ? workbenchWidth : undefined}>
      <button
        type="button"
        className="kova-tool-usage"
        aria-expanded={open}
        aria-controls="kova-session-box"
        title="Context, plugins, skills & MCP"
        onClick={() => setPopover(p => (p === 'context' ? 'none' : 'context'))}
      >
        <UsageRing pct={draftPct} tone={draftTone} />
        <span>{formatCompactUsage(draftBytes)}</span>
      </button>
      <button
        type="button"
        className="kova-tool-icon"
        aria-label="MCP connections"
        title="MCP connections"
        aria-expanded={mcpOpen}
        aria-controls="kova-mcp-box"
        aria-pressed={mcpOpen}
        onClick={() => setPopover(p => (p === 'mcp' ? 'none' : 'mcp'))}
      >
        <MiniPipIcon size={15} />
      </button>
      <button
        type="button"
        className="kova-tool-icon"
        aria-label={workbenchOpen ? 'Hide right workbench' : 'Open right workbench'}
        title={workbenchOpen ? 'Hide right panel' : 'Open / widen right panel (Browser, Terminal, Computer)'}
        aria-pressed={workbenchOpen}
        onClick={onToggleWorkbench}
      >
        <PanelRightIcon size={15} filled={workbenchOpen} />
      </button>

      {mcpOpen && (
        <aside className="ksp ksp-mcp" id="kova-mcp-box" aria-label="MCP connections">
          <div className="ksp-head">
            <MiniPipIcon size={13} />
            <span className="ksp-head-title">MCP connections</span>
            <span className="ksp-head-chip" data-live={available && mcpLiveCount > 0 ? 'true' : undefined}>
              {available ? `${mcpLiveCount} active` : 'Preview'}
            </span>
          </div>
          <div className="ksp-body">
            <div className="ksp-group" data-open="true">
              <div className="ksp-group-body ksp-mcp-body">
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="branch" size={11} strokeWidth={1.65} />
                    <span>MCP servers</span>
                  </span>
                  <span className="ksp-status" data-state={available && mcpLiveCount > 0 ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Desktop only' : mcpLiveCount > 0 ? `${mcpLiveCount}/${mcpCounts?.total ?? mcpLiveCount} enabled` : '0 enabled'}</span>
                  </span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="cube" size={11} strokeWidth={1.65} />
                    <span>Plugins</span>
                  </span>
                  <span className="ksp-status" data-state={available && pluginLiveCount > 0 ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Desktop only' : pluginLiveCount > 0 ? `${pluginLiveCount} enabled` : '0 enabled'}</span>
                  </span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="sparkle" size={11} strokeWidth={1.65} />
                    <span>Skills</span>
                  </span>
                  <span className="ksp-row-val">{skillsLiveLabel}</span>
                </div>
                <p className="ksp-mcp-note">
                  {statusErr
                    ? statusErr
                    : available
                      ? 'Enabled MCP servers, plugins & skills bind automatically into Kova Work prompts.'
                      : 'Open the desktop app to manage MCP servers, plugins & skills.'}
                </p>
              </div>
            </div>
            <button type="button" className="ksp-toggle-side" onClick={() => { setPopover('none'); (onOpenExtensions ?? onOpenSettings)(); }}>
              <span>Manage Extensions</span>
              <Icon name="gear" size={11} strokeWidth={1.7} />
            </button>
          </div>
        </aside>
      )}

      {open && (
        <aside className="ksp" data-open="true" aria-label="Session inspector">
          <div className="ksp-head">
            <UsageRing pct={draftPct} tone={draftTone} />
            <span className="ksp-head-title">Context</span>
            <span className="ksp-head-pct" data-tone={draftTone}>{draftPct}%</span>
            <span className="ksp-head-chip" data-live={liveOnline ? 'true' : undefined}>
              {available ? 'Desktop' : 'Preview'}
            </span>
          </div>

          <div className="ksp-body" id="kova-session-box">
          {/* Context section */}
          <div className="ksp-group" data-open={sectionsOpen.context ? 'true' : 'false'}>
            <button
              type="button"
              className="ksp-group-head"
              aria-expanded={sectionsOpen.context}
              onClick={() => toggleSection('context')}
            >
              <Icon name="layers" size={11} strokeWidth={1.7} />
              <span>Usage</span>
              <span className="ksp-group-meta" data-tone={draftTone}>{formatBytes(draftBytes)} / 8 KB</span>
              <Icon name="chevron-down" size={10} strokeWidth={2} className="ksp-chevron" />
            </button>
            {sectionsOpen.context && (
              <div className="ksp-group-body">
                <div className="ksp-meter" role="progressbar" aria-label="Draft size" aria-valuemin={0} aria-valuemax={RELAY_MAX_BODY} aria-valuenow={Math.min(draftBytes, RELAY_MAX_BODY)}>
                  <span className="ksp-meter-fill" data-tone={draftTone} style={{ transform: `scaleX(${draftPct / 100})` }} />
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="sparkle" size={11} strokeWidth={1.65} />
                    <span>{runMode === 'cli' ? 'CLI' : 'Model'}</span>
                  </span>
                  <span className="ksp-row-val">{runMode === 'cli' ? cliProviderId.replace('-sub', ' CLI') : modelName}</span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="code" size={11} strokeWidth={1.65} />
                    <span>Runtime</span>
                  </span>
                  <span className="ksp-runtime-seg" role="group" aria-label="Execution runtime">
                    <button
                      type="button"
                      className="ksp-runtime-btn"
                      aria-pressed={runMode === 'engine'}
                      onClick={() => onRunModeChange?.('engine')}
                    >
                      Engine
                    </button>
                    <button
                      type="button"
                      className="ksp-runtime-btn"
                      aria-pressed={runMode === 'cli'}
                      onClick={() => onRunModeChange?.('cli')}
                    >
                      CLI
                    </button>
                  </span>
                </div>
                {runMode === 'cli' && (
                  <div className="ksp-row">
                    <span className="ksp-row-key">
                      <Icon name="code" size={11} strokeWidth={1.65} />
                      <span>CLI tool</span>
                    </span>
                    <select
                      className="ksp-runtime-select"
                      aria-label="Signed-in CLI tool"
                      value={cliProviderId}
                      onChange={e => onCliProviderChange?.(e.target.value)}
                    >
                      <option value="claude-sub">Claude CLI</option>
                      <option value="codex-sub">Codex CLI</option>
                      <option value="gemini-sub">Gemini CLI</option>
                      <option value="opencode-sub">OpenCode CLI</option>
                    </select>
                  </div>
                )}
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="database" size={11} strokeWidth={1.65} />
                    <span>Cache</span>
                  </span>
                  <span className="ksp-row-val">
                    {!available ? 'Desktop only' : loading ? 'Loading…' : cache ? `${cache.files} · ${formatBytes(cache.bytes)}` : 'Unavailable'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Extensions section: Plugins, Skills, MCP */}
          <div className="ksp-group" data-open={sectionsOpen.extensions ? 'true' : 'false'}>
            <button
              type="button"
              className="ksp-group-head"
              aria-expanded={sectionsOpen.extensions}
              onClick={() => toggleSection('extensions')}
            >
              <Icon name="cube" size={11} strokeWidth={1.7} />
              <span>Extensions</span>
              <span className="ksp-group-meta">
                {available ? `${mcpLiveCount + pluginLiveCount + (bundleCounts?.skills ?? 0)} active` : 'Preview'}
              </span>
              <Icon name="chevron-down" size={10} strokeWidth={2} className="ksp-chevron" />
            </button>
            {sectionsOpen.extensions && (
              <div className="ksp-group-body">
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="cube" size={11} strokeWidth={1.65} />
                    <span>Plugins</span>
                  </span>
                  <span className="ksp-status" data-state={available && pluginLiveCount > 0 ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Desktop only' : `${pluginLiveCount} enabled`}</span>
                  </span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="sparkle" size={11} strokeWidth={1.65} />
                    <span>Skills</span>
                  </span>
                  <span className="ksp-row-val">{skillsLiveLabel}</span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="branch" size={11} strokeWidth={1.65} />
                    <span>MCP</span>
                  </span>
                  <span className="ksp-status" data-state={available && mcpLiveCount > 0 ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Desktop only' : `${mcpLiveCount} enabled`}</span>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Progress section */}
          <div className="ksp-group" data-open={sectionsOpen.progress ? 'true' : 'false'}>
            <button
              type="button"
              className="ksp-group-head"
              aria-expanded={sectionsOpen.progress}
              onClick={() => toggleSection('progress')}
            >
              <Icon name="check-circle" size={11} strokeWidth={1.7} />
              <span>Progress</span>
              <span className="ksp-group-meta">
                {taskStats ? `${taskStats.done}/${taskStats.total}` : '—'}
              </span>
              <Icon name="chevron-down" size={10} strokeWidth={2} className="ksp-chevron" />
            </button>
            {sectionsOpen.progress && (
              <div className="ksp-group-body">
                {taskStats && (
                  <div className="ksp-meter" role="progressbar" aria-label="Task completion" aria-valuemin={0} aria-valuemax={taskStats.total} aria-valuenow={taskStats.done}>
                    <span className="ksp-meter-fill" data-tone="good" style={{ transform: `scaleX(${taskStats.pct / 100})` }} />
                  </div>
                )}
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="check-square" size={11} strokeWidth={1.65} />
                    <span>Open tasks</span>
                  </span>
                  <span className="ksp-row-val">{taskStats ? `${taskStats.openCount} open` : '—'}</span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="branch" size={11} strokeWidth={1.65} />
                    <span>Relay</span>
                  </span>
                  <span className="ksp-status" data-state={relay?.running ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Preview' : loading ? 'Checking' : relay?.running ? `:${relay.port}` : 'Stopped'}</span>
                  </span>
                </div>
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="activity" size={11} strokeWidth={1.65} />
                    <span>Events</span>
                  </span>
                  <span className="ksp-status" data-state={stream?.running ? 'live' : 'off'}>
                    <i aria-hidden="true" />
                    <span>{!available ? 'Preview' : loading ? 'Checking' : stream?.running ? `${stream.buffered} buf` : 'Offline'}</span>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Working folder section */}
          <div className="ksp-group" data-open={sectionsOpen.folder ? 'true' : 'false'}>
            <button
              type="button"
              className="ksp-group-head"
              aria-expanded={sectionsOpen.folder}
              onClick={() => toggleSection('folder')}
            >
              <Icon name="folder" size={11} strokeWidth={1.7} />
              <span>Working folder</span>
              <span className="ksp-group-meta">{workspace === 'company' ? 'Company' : 'Personal'}</span>
              <Icon name="chevron-down" size={10} strokeWidth={2} className="ksp-chevron" />
            </button>
            {sectionsOpen.folder && (
              <div className="ksp-group-body">
                <div className="ksp-row">
                  <span className="ksp-row-key">
                    <Icon name="file-text" size={11} strokeWidth={1.65} />
                    <span>Root</span>
                  </span>
                  <span className="ksp-row-val" title={trustedRoot || undefined}>
                    {!available ? 'Desktop only' : trustedRoot ? pathBasename(trustedRoot) : 'Not selected'}
                  </span>
                </div>
              </div>
            )}
          </div>

          <button type="button" className="ksp-toggle-side" onClick={onToggleWorkbench}>
            <span>{workbenchOpen ? 'Hide right panel' : 'Open right panel'}</span>
            <PanelRightIcon size={12} filled={workbenchOpen} />
          </button>
        </div>
        </aside>
      )}
    </div>
  );
}

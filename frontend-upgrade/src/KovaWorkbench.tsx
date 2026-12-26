import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Icon } from './screens/work-icons';
import {
  LOCAL_DEV_BOOKMARKS,
  WORKBENCH_LAUNCHER_ITEMS,
  WORKBENCH_TABS,
  defaultShellForOs,
  isSelfFrameUrl,
  normalizeBrowserUrl,
  parentDirWithinRoot,
  relativePathLabel,
  stripAnsi,
  type WorkbenchTab,
  type WorkbenchView,
  type WorkbenchWidthMode,
} from './workbenchLogic';
import './kova-workbench.css';

type AppInfo = { name: string; version: string; runtime: string; os: string; arch: string };
type DesktopToolStatus = {
  id: string;
  installed: boolean;
  path: string | null;
  doctorOk: boolean;
  doctorSummary: string | null;
  installHint: string;
};
type DirEntryInfo = { name: string; path: string; isDir: boolean; size: number };
type GitDiffSummary = { ok: boolean; cwd: string; status: string; diff: string; truncated: boolean };

const MAX_TERM_CHARS = 120_000;
const MAX_FILE_PREVIEW_CHARS = 64_000;
const PTY_ID = 'kova-workbench-term';

function TabGlyph({ id }: { id: WorkbenchTab }) {
  const p = { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (id === 'browser') {
    return <svg {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>;
  }
  if (id === 'terminal') {
    return <svg {...p}><path d="m5 8 5 4-5 4M12 16h7" /></svg>;
  }
  if (id === 'computer') {
    return <Icon name="laptop" size={12} strokeWidth={1.8} />;
  }
  if (id === 'files') {
    return <Icon name="folder" size={12} strokeWidth={1.8} />;
  }
  return <Icon name="branch" size={12} strokeWidth={1.8} />;
}

export function PanelRightIcon({ size = 15, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="2.6" />
      {filled && <rect x="14.6" y="4.2" width="6.2" height="15.6" rx="1.4" fill="currentColor" stroke="none" opacity={0.85} />}
      <path d="M14.6 4.2v15.6" />
    </svg>
  );
}

export function MiniPipIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 4.8H5.8A2.6 2.6 0 0 0 3.2 7.4v9.2a2.6 2.6 0 0 0 2.6 2.6h12.4a2.6 2.6 0 0 0 2.6-2.6V13" />
      <rect x="13.2" y="4.6" width="7.6" height="5.6" rx="1.4" />
    </svg>
  );
}

export default function KovaWorkbench({
  open,
  widthMode,
  activeView,
  onSelectView,
  onToggleWidth,
  onClose,
  onOpenTrustedRepos,
}: {
  open: boolean;
  widthMode: WorkbenchWidthMode;
  activeView: WorkbenchView;
  onSelectView: (view: WorkbenchView) => void;
  onToggleWidth: () => void;
  onClose: () => void;
  onOpenTrustedRepos: () => void;
}) {
  const activeTab: WorkbenchTab | null = activeView === 'launcher' || activeView === 'diff' ? null : activeView;
  const available = isTauri();
  const [repos, setRepos] = useState<string[]>([]);
  const [repoCwd, setRepoCwd] = useState('');
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  // Browser state
  const [urlInput, setUrlInput] = useState('http://localhost:3000');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [frameKey, setFrameKey] = useState(0);
  const [urlError, setUrlError] = useState('');

  // Terminal state
  const [termOut, setTermOut] = useState('');
  const [termCmd, setTermCmd] = useState('');
  const [termState, setTermState] = useState<'idle' | 'live' | 'exited' | 'error'>('idle');
  const [termErr, setTermErr] = useState('');
  const [exitCode, setExitCode] = useState<number | null>(null);
  const termRef = useRef<HTMLPreElement>(null);

  // Computer state
  const [tools, setTools] = useState<DesktopToolStatus[]>([]);
  const [compLoading, setCompLoading] = useState(false);
  const [compErr, setCompErr] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Files state
  const [browseDir, setBrowseDir] = useState('');
  const [entries, setEntries] = useState<DirEntryInfo[]>([]);
  const [previewPath, setPreviewPath] = useState('');
  const [previewText, setPreviewText] = useState('');
  const [filesErr, setFilesErr] = useState('');

  // Changes state
  const [diffData, setDiffData] = useState<GitDiffSummary | null>(null);
  const [diffErr, setDiffErr] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);

  useEffect(() => {
    if (!available) return;
    invoke<AppInfo>('app_info').then(setAppInfo, () => {});
    invoke<string[]>('harness_trusted_repos_list').then(list => {
      if (Array.isArray(list)) {
        setRepos(list);
        setRepoCwd(prev => (prev && list.includes(prev) ? prev : list[0] ?? ''));
      }
    }, () => {});
  }, [available, open]);

  // Listen to PTY output & exit events when running on Tauri desktop
  useEffect(() => {
    if (!available) return;
    let alive = true;
    const unsubs: Array<() => void> = [];
    void Promise.all([
      listen<string>(`pty:data:${PTY_ID}`, ev => {
        if (!alive) return;
        const cleaned = stripAnsi(String(ev.payload ?? ''));
        setTermOut(prev => {
          const next = prev + cleaned;
          return next.length > MAX_TERM_CHARS ? next.slice(next.length - MAX_TERM_CHARS) : next;
        });
        queueMicrotask(() => {
          if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight;
        });
      }),
      listen<{ exitCode: number | null }>(`pty:exit:${PTY_ID}`, ev => {
        if (!alive) return;
        setTermState('exited');
        setExitCode(ev.payload?.exitCode ?? null);
      }),
    ]).then(list => {
      if (!alive) list.forEach(fn => fn());
      else unsubs.push(...list);
    });
    return () => {
      alive = false;
      unsubs.forEach(fn => fn());
    };
  }, [available]);

  const activeUrl = histIdx >= 0 ? history[histIdx] ?? '' : '';

  function navigateBrowser(raw: string) {
    const res = normalizeBrowserUrl(raw);
    if (!res.ok) {
      setUrlError(res.error);
      return;
    }
    if (isSelfFrameUrl(res.url, window.location.origin)) {
      setUrlError('Blocked embedding KOVA inside itself. Use Open externally.');
      return;
    }
    setUrlError('');
    setUrlInput(res.url);
    const nextHist = [...history.slice(0, histIdx + 1), res.url];
    setHistory(nextHist);
    setHistIdx(nextHist.length - 1);
    setFrameKey(k => k + 1);
  }

  function openExternalUrl() {
    const target = activeUrl || (() => {
      const r = normalizeBrowserUrl(urlInput);
      return r.ok ? r.url : '';
    })();
    if (!target) {
      setUrlError('Enter a valid http:// or https:// URL first.');
      return;
    }
    window.open(target, '_blank', 'noopener,noreferrer');
  }

  async function startShell() {
    if (!available) return;
    setTermErr('');
    setExitCode(null);
    const shell = defaultShellForOs(appInfo?.os ?? 'linux');
    try {
      await invoke('pty_spawn', {
        opts: {
          id: PTY_ID,
          command: shell.command,
          args: shell.args,
          cwd: repoCwd || null,
          env: {},
          cols: widthMode === 'wide' ? 92 : 56,
          rows: 26,
        },
      });
      setTermState('live');
    } catch (err) {
      setTermState('error');
      setTermErr(String(err));
    }
  }

  async function sendTermLine() {
    if (!available || termState !== 'live') return;
    const line = termCmd;
    setTermCmd('');
    try {
      await invoke('pty_write', { id: PTY_ID, data: `${line}\r` });
    } catch (err) {
      setTermErr(String(err));
    }
  }

  async function sendCtrlC() {
    if (!available || termState !== 'live') return;
    try { await invoke('pty_write', { id: PTY_ID, data: '\x03' }); } catch {}
  }

  async function killShell() {
    if (!available) return;
    try {
      await invoke('pty_kill', { id: PTY_ID });
      setTermState('exited');
    } catch (err) {
      setTermErr(String(err));
    }
  }

  const refreshComputer = useCallback(async () => {
    if (!available) return;
    setCompLoading(true);
    setCompErr('');
    try {
      const res = await Promise.all([
        invoke<DesktopToolStatus>('desktop_control_status', { id: 'deskdive' }),
        invoke<DesktopToolStatus>('desktop_control_status', { id: 'freefall' }),
      ]);
      setTools(res);
    } catch (err) {
      setCompErr(String(err));
    } finally {
      setCompLoading(false);
    }
  }, [available]);

  useEffect(() => {
    if (open && activeTab === 'computer' && available) {
      void refreshComputer();
    }
  }, [open, activeTab, available, refreshComputer]);

  const loadDir = useCallback(async (dir: string) => {
    if (!available || !dir) return;
    setFilesErr('');
    try {
      const list = await invoke<DirEntryInfo[]>('fs_list_dir', { dir });
      setBrowseDir(dir);
      setEntries(Array.isArray(list) ? list : []);
    } catch (err) {
      setFilesErr(String(err));
    }
  }, [available]);

  useEffect(() => {
    if (open && activeTab === 'files' && available && repoCwd) {
      setPreviewPath('');
      setPreviewText('');
      void loadDir(repoCwd);
    }
  }, [open, activeTab, available, repoCwd, loadDir]);

  async function openFile(entry: DirEntryInfo) {
    if (entry.isDir) {
      void loadDir(entry.path);
      return;
    }
    setFilesErr('');
    try {
      const text = await invoke<string>('fs_read_text', { path: entry.path });
      setPreviewPath(entry.path);
      setPreviewText(
        text.length > MAX_FILE_PREVIEW_CHARS
          ? `${text.slice(0, MAX_FILE_PREVIEW_CHARS)}\n\n… truncated at 64 KB`
          : text,
      );
    } catch (err) {
      setFilesErr(String(err));
    }
  }

  const refreshDiff = useCallback(async () => {
    if (!available || !repoCwd) return;
    setDiffLoading(true);
    setDiffErr('');
    try {
      const res = await invoke<GitDiffSummary>('git_diff_summary', { cwd: repoCwd });
      setDiffData(res);
    } catch (err) {
      setDiffErr(String(err));
    } finally {
      setDiffLoading(false);
    }
  }, [available, repoCwd]);

  useEffect(() => {
    if (open && (activeTab === 'changes' || activeView === 'diff') && available && repoCwd) {
      void refreshDiff();
    }
  }, [open, activeTab, activeView, available, repoCwd, refreshDiff]);

  const parsedDiffFiles = (() => {
    const raw = diffData?.diff ?? '';
    if (!raw.trim()) return [];
    const chunks = raw.split(/^diff --git /m).filter(Boolean);
    return chunks.map(chunk => {
      const lines = chunk.split('\n');
      const header = lines[0] ?? '';
      const match = header.match(/b\/(.+)$/);
      const file = match ? match[1] : header.slice(0, 80);
      let adds = 0;
      let dels = 0;
      const body = lines.slice(1).filter(l => !l.startsWith('index ') && !l.startsWith('--- ') && !l.startsWith('+++ '));
      for (const l of body) {
        if (l.startsWith('+')) adds += 1;
        else if (l.startsWith('-')) dels += 1;
      }
      return { file, adds, dels, lines: body };
    });
  })();

  if (!open) return null;

  const repoPicker = available && (
    repos.length > 0 ? (
      <select className="kwb-select" aria-label="Trusted repo" value={repoCwd} onChange={e => setRepoCwd(e.target.value)}>
        {repos.map(r => <option key={r} value={r}>{r}</option>)}
      </select>
    ) : (
      <button type="button" className="kwb-btn" onClick={onOpenTrustedRepos}>Add trusted repo</button>
    )
  );

  const shellLabel = defaultShellForOs(appInfo?.os ?? 'linux').label;
  const parentDir = repoCwd && browseDir ? parentDirWithinRoot(browseDir, repoCwd) : null;

  return (
    <aside className="kwb" data-width={widthMode} aria-label="Workspace workbench">
      <div className="kwb-head">
        <div className="kwb-tabs" role="tablist" aria-label="Workbench tools">
          <button
            type="button"
            className="kwb-icon-btn kwb-plus-btn"
            aria-label="Open tool launcher"
            title="New panel"
            aria-pressed={activeView === 'launcher'}
            onClick={() => onSelectView('launcher')}
          >
            <Icon name="plus" size={14} strokeWidth={1.85} />
          </button>
          {activeView !== 'launcher' && (
            <>
              {WORKBENCH_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  className="kwb-tab"
                  aria-selected={activeTab === tab.id}
                  onClick={() => onSelectView(tab.id)}
                >
                  <TabGlyph id={tab.id} />
                  <span>{tab.label}</span>
                </button>
              ))}
              {activeView === 'diff' && (
                <button type="button" role="tab" className="kwb-tab" aria-selected="true" onClick={() => onSelectView('diff')}>
                  <span>Diff</span>
                </button>
              )}
            </>
          )}
        </div>
        <div className="kwb-head-actions">
          <button
            type="button"
            className="kwb-icon-btn"
            aria-label={widthMode === 'wide' ? 'Dock narrower workbench' : 'Widen workbench'}
            title={widthMode === 'wide' ? 'Dock narrower' : 'Widen right panel'}
            aria-pressed={widthMode === 'wide'}
            onClick={onToggleWidth}
          >
            <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {widthMode === 'wide' ? (
                <path d="M9 6l6 6-6 6M15 6l6 6-6 6" />
              ) : (
                <path d="M15 6l-6 6 6 6M9 6l-6 6 6 6" />
              )}
            </svg>
          </button>
          <button type="button" className="kwb-icon-btn" aria-label="Hide right panel" title="Hide right panel" onClick={onClose}>
            <PanelRightIcon size={14} filled />
          </button>
        </div>
      </div>

      <div className="kwb-body" role="tabpanel">
        {activeView === 'launcher' && (
          <div className="kwb-launcher" aria-label="Quick tools">
            {WORKBENCH_LAUNCHER_ITEMS.map(item => (
              <button
                key={item.id}
                type="button"
                className="kwb-launch-card"
                onClick={() => onSelectView(item.id)}
              >
                <span className="kwb-launch-left">
                  {item.id === 'diff' ? (
                    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v10M7 10h10M7 19h10" />
                    </svg>
                  ) : (
                    <TabGlyph id={item.id} />
                  )}
                  <span>{item.label}</span>
                </span>
                <span className="kwb-kbd-row" aria-hidden="true">
                  {item.keys.map(k => (
                    <kbd key={k} className="kwb-kbd">{k}</kbd>
                  ))}
                </span>
              </button>
            ))}
          </div>
        )}
        {activeTab === 'browser' && (
          <>
            <form
              className="kwb-toolbar"
              onSubmit={e => { e.preventDefault(); navigateBrowser(urlInput); }}
            >
              <button
                type="button"
                className="kwb-icon-btn"
                aria-label="Back"
                disabled={histIdx <= 0}
                onClick={() => {
                  const next = histIdx - 1;
                  setHistIdx(next);
                  setUrlInput(history[next] ?? '');
                }}
              >
                ‹
              </button>
              <button
                type="button"
                className="kwb-icon-btn"
                aria-label="Forward"
                disabled={histIdx < 0 || histIdx >= history.length - 1}
                onClick={() => {
                  const next = histIdx + 1;
                  setHistIdx(next);
                  setUrlInput(history[next] ?? '');
                }}
              >
                ›
              </button>
              <input
                className="kwb-input"
                type="text"
                aria-label="Browser URL"
                placeholder="localhost:3000 or https://..."
                value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
              />
              <button type="submit" className="kwb-btn">Go</button>
              <button type="button" className="kwb-icon-btn" aria-label="Reload" disabled={!activeUrl} onClick={() => setFrameKey(k => k + 1)}>↻</button>
              <button type="button" className="kwb-icon-btn" aria-label="Open externally" title="Open externally" onClick={openExternalUrl}>
                <Icon name="external" size={12} strokeWidth={1.8} />
              </button>
            </form>
            <div className="kwb-chips">
              {LOCAL_DEV_BOOKMARKS.map(b => (
                <button key={b.url} type="button" className="kwb-chip" onClick={() => navigateBrowser(b.url)}>
                  :{b.label}
                </button>
              ))}
            </div>
            {urlError && <p className="kwb-err" role="alert">{urlError}</p>}
            <div className="kwb-frame-wrap">
              {activeUrl ? (
                <iframe
                  key={`${activeUrl}-${frameKey}`}
                  className="kwb-frame"
                  src={activeUrl}
                  title="KOVA built-in browser"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="kwb-empty">
                  <strong>Built-in Browser</strong>
                  <span>Preview local dev servers or frameable docs side by side with your session.</span>
                  <button type="button" className="kwb-btn" onClick={() => navigateBrowser('http://localhost:3000')}>
                    Open localhost:3000
                  </button>
                </div>
              )}
            </div>
            <div className="kwb-note">
              <span>http/https only · sandboxed iframe</span>
              <span>Blocked sites open externally</span>
            </div>
          </>
        )}

        {activeTab === 'terminal' && (
          <>
            <div className="kwb-toolbar">
              {repoPicker}
              {available && (
                <>
                  <button type="button" className="kwb-btn" onClick={() => void startShell()}>
                    {termState === 'live' ? 'Restart' : `Start ${shellLabel}`}
                  </button>
                  <button type="button" className="kwb-btn" disabled={termState !== 'live'} onClick={() => void sendCtrlC()}>^C</button>
                  <button type="button" className="kwb-btn" data-tone="danger" disabled={termState !== 'live'} onClick={() => void killShell()}>Kill</button>
                </>
              )}
              <button type="button" className="kwb-btn" onClick={() => setTermOut('')}>Clear</button>
            </div>
            {termErr && <p className="kwb-err" role="alert">{termErr}</p>}
            {available ? (
              <>
                <pre ref={termRef} className="kwb-term-out" aria-live="polite">
                  {termOut || (termState === 'live' ? `Connected to ${shellLabel}. Type a command below.` : `Click "Start ${shellLabel}" to open a live PTY inside ${repoCwd || 'your home folder'}.`)}
                </pre>
                <form className="kwb-term-in" onSubmit={e => { e.preventDefault(); void sendTermLine(); }}>
                  <span className="kwb-term-prompt" aria-hidden="true">$</span>
                  <input
                    className="kwb-input"
                    type="text"
                    aria-label="Terminal command"
                    placeholder={termState === 'live' ? 'Run command…' : 'Start shell first'}
                    disabled={termState !== 'live'}
                    value={termCmd}
                    onChange={e => setTermCmd(e.target.value)}
                  />
                  <button type="submit" className="kwb-btn" disabled={termState !== 'live'}>Send</button>
                </form>
                <div className="kwb-note">
                  <span>{termState === 'live' ? `Live PTY · ${shellLabel}` : termState === 'exited' ? `Exited${exitCode !== null ? ` (${exitCode})` : ''}` : 'Idle'}</span>
                  <span>Reaped on app exit</span>
                </div>
              </>
            ) : (
              <div className="kwb-empty">
                <strong>Terminal</strong>
                <span>Interactive PTY runs inside the KOVA desktop app (powered by portable-pty).</span>
              </div>
            )}
          </>
        )}

        {activeTab === 'computer' && (
          <div className="kwb-scroll">
            <div className="kwb-card">
              <div className="kwb-card-head">
                <span className="kwb-card-title">Host runtime</span>
                <span className="kwb-badge" data-state={available ? 'live' : 'warn'}>
                  {available ? 'Desktop' : 'Preview'}
                </span>
              </div>
              <div className="kwb-kv"><span>Platform</span><code>{appInfo ? `${appInfo.os} / ${appInfo.arch}` : 'Browser preview'}</code></div>
              <div className="kwb-kv"><span>Runtime</span><code>{appInfo ? appInfo.runtime : 'Web'}</code></div>
            </div>

            {compErr && <p className="kwb-err" role="alert">{compErr}</p>}

            {available ? (
              <>
                <div className="kwb-card-head">
                  <span className="kwb-card-title">Desktop control drivers</span>
                  <button type="button" className="kwb-btn" disabled={compLoading} onClick={() => void refreshComputer()}>
                    {compLoading ? 'Checking…' : 'Refresh'}
                  </button>
                </div>
                {tools.map(t => (
                  <div key={t.id} className="kwb-card">
                    <div className="kwb-card-head">
                      <span className="kwb-card-title">{t.id === 'deskdive' ? 'DeskDive' : 'Freefall'}</span>
                      <span className="kwb-badge" data-state={t.installed ? (t.id === 'deskdive' && !t.doctorOk ? 'warn' : 'live') : undefined}>
                        {!t.installed ? 'Not installed' : t.id === 'deskdive' ? (t.doctorOk ? 'Ready' : 'Check') : 'Installed'}
                      </span>
                    </div>
                    {t.path && <div className="kwb-kv"><span>Path</span><code title={t.path}>{t.path}</code></div>}
                    {t.doctorSummary && <div className="kwb-kv"><span>Doctor</span><code title={t.doctorSummary}>{t.doctorSummary}</code></div>}
                    {!t.installed && (
                      <div className="kwb-hint-row">
                        <code className="kwb-hint-code" title={t.installHint}>{t.installHint}</code>
                        <button
                          type="button"
                          className="kwb-btn"
                          onClick={() => {
                            void navigator.clipboard?.writeText(t.installHint);
                            setCopiedId(t.id);
                            window.setTimeout(() => setCopiedId(null), 1500);
                          }}
                        >
                          {copiedId === t.id ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </>
            ) : (
              <div className="kwb-empty">
                <strong>Computer Control</strong>
                <span>Host inspection and DeskDive / Freefall diagnostics run inside the KOVA desktop app.</span>
              </div>
            )}

            <p className="kwb-note" style={{ borderTop: 0, padding: '2px 0' }}>
              <span>Computer actions never run automatically in the background.</span>
            </p>
          </div>
        )}

        {activeTab === 'files' && (
          <>
            <div className="kwb-toolbar">
              {repoPicker}
              {available && repoCwd && (
                <button type="button" className="kwb-btn" disabled={!parentDir} onClick={() => { if (parentDir) void loadDir(parentDir); }}>Up</button>
              )}
              {available && previewPath && (
                <button type="button" className="kwb-btn" onClick={() => { setPreviewPath(''); setPreviewText(''); }}>List</button>
              )}
            </div>
            {filesErr && <p className="kwb-err" role="alert">{filesErr}</p>}
            {!available ? (
              <div className="kwb-empty">
                <strong>Workspace Files</strong>
                <span>Read-only repo browsing runs inside the KOVA desktop app.</span>
              </div>
            ) : !repoCwd ? (
              <div className="kwb-empty">
                <strong>No trusted repo</strong>
                <span>Add a repository in Settings → Trusted repos to browse files safely.</span>
                <button type="button" className="kwb-btn" onClick={onOpenTrustedRepos}>Open Trusted repos</button>
              </div>
            ) : previewPath ? (
              <pre className="kwb-term-out">{previewText}</pre>
            ) : (
              <ul className="kwb-file-list">
                {entries.map(en => (
                  <li key={en.path}>
                    <button type="button" className="kwb-file-row" onClick={() => void openFile(en)}>
                      <Icon name={en.isDir ? 'folder' : 'file-text'} size={11.5} strokeWidth={1.7} />
                      <span className="kwb-file-name">{en.name}</span>
                      {!en.isDir && <span className="kwb-file-size">{en.size < 1024 ? `${en.size} B` : `${(en.size / 1024).toFixed(1)}K`}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {available && repoCwd && (
              <div className="kwb-note">
                <span>{previewPath ? relativePathLabel(previewPath, repoCwd) : relativePathLabel(browseDir || repoCwd, repoCwd)}</span>
                <span>Read-only</span>
              </div>
            )}
          </>
        )}

        {activeView === 'diff' && (
          <>
            <div className="kwb-toolbar">
              {repoPicker}
              {available && repoCwd && (
                <button type="button" className="kwb-btn" disabled={diffLoading} onClick={() => void refreshDiff()}>
                  {diffLoading ? 'Loading…' : 'Refresh'}
                </button>
              )}
            </div>
            {diffErr && <p className="kwb-err" role="alert">{diffErr}</p>}
            {!available ? (
              <div className="kwb-empty">
                <strong>Git Diff</strong>
                <span>Live per-file diffs run inside the KOVA desktop app.</span>
              </div>
            ) : !repoCwd ? (
              <div className="kwb-empty">
                <strong>No trusted repo</strong>
                <span>Add a folder in Trusted repos to view git diffs.</span>
                <button type="button" className="kwb-btn" onClick={onOpenTrustedRepos}>Open Trusted repos</button>
              </div>
            ) : parsedDiffFiles.length === 0 ? (
              <div className="kwb-empty">
                <strong>No diffs yet</strong>
                <span>Working tree has no modified tracked files.</span>
              </div>
            ) : (
              <div className="kwb-scroll kwb-diff-list">
                {parsedDiffFiles.map(item => (
                  <article key={item.file} className="kwb-diff-file">
                    <header className="kwb-diff-head">
                      <span className="kwb-diff-path" title={item.file}>{item.file}</span>
                      <span className="kwb-diff-stats">
                        <span className="kwb-diff-add">+{item.adds}</span>
                        <span className="kwb-diff-del">-{item.dels}</span>
                      </span>
                    </header>
                    <pre className="kwb-diff-code">
                      {item.lines.map((line, i) => (
                        <div
                          key={i}
                          className={line.startsWith('+') ? 'kwb-diff-line kwb-diff-add' : line.startsWith('-') ? 'kwb-diff-line kwb-diff-del' : line.startsWith('@@') ? 'kwb-diff-line kwb-diff-hunk' : 'kwb-diff-line'}
                        >
                          {line || ' '}
                        </div>
                      ))}
                    </pre>
                  </article>
                ))}
                {diffData?.truncated && <span className="kwb-note">Diff truncated at 512 KB.</span>}
              </div>
            )}
          </>
        )}

        {activeTab === 'changes' && (
          <>
            <div className="kwb-toolbar">
              {repoPicker}
              {available && repoCwd && (
                <>
                  <button type="button" className="kwb-btn" onClick={() => onSelectView('diff')}>Open diff</button>
                  <button type="button" className="kwb-btn" disabled={diffLoading} onClick={() => void refreshDiff()}>
                    {diffLoading ? 'Loading…' : 'Refresh'}
                  </button>
                </>
              )}
            </div>
            {diffErr && <p className="kwb-err" role="alert">{diffErr}</p>}
            {!available ? (
              <div className="kwb-empty">
                <strong>Git Review</strong>
                <span>Live git status runs inside the KOVA desktop app.</span>
              </div>
            ) : !repoCwd ? (
              <div className="kwb-empty">
                <strong>No trusted repo</strong>
                <span>Add a repository in Settings → Trusted repos to review changes.</span>
                <button type="button" className="kwb-btn" onClick={onOpenTrustedRepos}>Open Trusted repos</button>
              </div>
            ) : diffData && !diffData.status ? (
              <div className="kwb-empty">
                <strong>Clean working tree</strong>
                <span>No uncommitted changes in this repo.</span>
              </div>
            ) : (
              <div className="kwb-scroll">
                {diffData?.status && (
                  <pre className="kwb-card kwb-diff">{diffData.status}</pre>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

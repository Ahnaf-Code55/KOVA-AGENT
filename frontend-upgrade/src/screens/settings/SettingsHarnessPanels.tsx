import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { LoadingSkeleton } from '../../UiStates';
import { emitTrustedReposChanged, pickFolderOnly } from '../../pickFolder';

export interface SettingsPanelProps {
  onNavigate: (page: string) => void;
}

interface CliStatus {
  name: string;
  available: boolean;
}

interface HiveHealth {
  ok: boolean;
  backend: string;
  version: string;
  hiveRoot: string | null;
}

interface EnsureHarnessHomeResult {
  ok?: boolean;
  path?: string;
  created?: boolean;
}

interface ParsedSchedule {
  raw: string;
  kind: string;
  summary: string;
}

interface ScheduledMission {
  id: string;
  name: string;
  prompt: string;
  schedule: ParsedSchedule;
  target: string;
  paused: boolean;
  nextRunMs: number;
  updatedAt: number;
}

type ScheduleTarget = 'notification' | 'job_queue' | 'relay:general';

const TARGET_OPTIONS: { value: ScheduleTarget; label: string }[] = [
  { value: 'notification', label: 'Notification' },
  { value: 'job_queue', label: 'Job queue' },
  { value: 'relay:general', label: 'Relay: general' },
];

const SCHEDULE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  if (typeof err === 'string') return err.replace(/\.$/, '');
  if (err instanceof Error && err.message) return err.message.replace(/\.$/, '');
  return 'Unexpected desktop IPC error';
}

function slugifyScheduleId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function parseRepoList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new Error('Trusted repositories returned an invalid list');
  }
  return raw.filter((item): item is string => typeof item === 'string');
}

function parseCliStatuses(raw: unknown): CliStatus[] {
  if (!Array.isArray(raw)) {
    throw new Error('CLI runtime status returned an invalid list');
  }
  const items: CliStatus[] = [];
  for (const row of raw) {
    if (!isRecord(row) || typeof row.name !== 'string') continue;
    items.push({ name: row.name, available: row.available === true });
  }
  return items;
}

function parseHiveHealth(raw: unknown): HiveHealth {
  if (!isRecord(raw)) {
    throw new Error('Hive health returned an invalid response');
  }
  return {
    ok: raw.ok === true,
    backend: typeof raw.backend === 'string' ? raw.backend : 'unknown',
    version: typeof raw.version === 'string' ? raw.version : 'unknown',
    hiveRoot: typeof raw.hiveRoot === 'string' && raw.hiveRoot.trim().length > 0 ? raw.hiveRoot : null,
  };
}

function parseScheduledMissions(raw: unknown): ScheduledMission[] {
  if (!Array.isArray(raw)) {
    throw new Error('Scheduler returned an invalid mission list');
  }
  const missions: ScheduledMission[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const sched = isRecord(item.schedule) ? item.schedule : {};
    missions.push({
      id: item.id,
      name: typeof item.name === 'string' ? item.name : item.id,
      prompt: typeof item.prompt === 'string' ? item.prompt : '',
      schedule: {
        raw: typeof sched.raw === 'string' ? sched.raw : '',
        kind: typeof sched.kind === 'string' ? sched.kind : '',
        summary: typeof sched.summary === 'string' ? sched.summary : '',
      },
      target: typeof item.target === 'string' ? item.target : 'notification',
      paused: item.paused === true,
      nextRunMs: typeof item.nextRunMs === 'number' && Number.isFinite(item.nextRunMs) ? item.nextRunMs : 0,
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0,
    });
  }
  return missions;
}

function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Not scheduled';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return 'Not scheduled';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function TrustedReposPanel({ onNavigate }: SettingsPanelProps) {
  const available = isTauri();
  const requestIdRef = useRef(0);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  const removeTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [loading, setLoading] = useState(available);
  const [busy, setBusy] = useState(false);
  const [repos, setRepos] = useState<string[]>([]);
  const [repoInput, setRepoInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmPath, setConfirmPath] = useState<string | null>(null);

  const loadRepos = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setNotice(null);
    setConfirmPath(null);

    try {
      const res = await invoke<unknown>('harness_trusted_repos_list');
      if (reqId !== requestIdRef.current) return;
      setRepos(parseRepoList(res));
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setLoadError(errorMessage(err));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [available]);

  useEffect(() => {
    void loadRepos();
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadRepos]);

  const closeConfirm = useCallback((restoreFocus: boolean) => {
    setConfirmPath((prev) => {
      if (prev && restoreFocus) {
        const trigger = removeTriggerRefs.current[prev];
        window.requestAnimationFrame(() => trigger?.focus());
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!confirmPath) return;
    confirmCancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeConfirm(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmPath, closeConfirm]);

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!available || busy) return;

    const trimmed = repoInput.trim();
    if (!trimmed) {
      setInputError('Enter an existing repository directory path');
      return;
    }

    setInputError(null);
    setActionError(null);
    setNotice(null);
    setBusy(true);

    try {
      const next = await invoke<unknown>('harness_trusted_repo_add', { path: trimmed });
      const parsed = parseRepoList(next);
      setRepos(parsed);
      setRepoInput('');
      setNotice('Trusted repository added');
      emitTrustedReposChanged({ selected: parsed[parsed.length - 1], repos: parsed });
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (path: string) => {
    if (!available || busy) return;
    setActionError(null);
    setNotice(null);
    setBusy(true);

    try {
      const next = await invoke<unknown>('harness_trusted_repo_remove', { path });
      const parsed = parseRepoList(next);
      setRepos(parsed);
      setConfirmPath(null);
      setNotice('Trusted repository removed');
      emitTrustedReposChanged({ repos: parsed });
    } catch (err) {
      setActionError(errorMessage(err));
      closeConfirm(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sp-sheet" aria-labelledby="sp-heading-trusted-repos">
      <div className="sp-sheet-head">
        <div>
          <h2 id="sp-heading-trusted-repos">Trusted repositories</h2>
          <p>Canonical directory paths approved for verification gates, git worktrees, and LSP diagnostics</p>
        </div>
        <div className="sp-control-inline">
          <button type="button" className="sp-btn" onClick={() => onNavigate('Harness tools')}>
            Open Harness tools
          </button>
          {available && (
            <button
              type="button"
              className="sp-btn"
              disabled={loading || busy}
              onClick={() => void loadRepos()}
            >
              Refresh
            </button>
          )}
        </div>
      </div>

      {!available ? (
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>Trusted repository paths live in the local Rust harness store</p>
        </div>
      ) : loading ? (
        <div className="sp-inline-pad">
          <LoadingSkeleton label="Loading trusted repositories" count={2} variant="row" />
        </div>
      ) : (
        <>
          {(loadError || actionError || notice) && (
            <div className="sp-inline-pad">
              {loadError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{loadError}</span>
                  <button type="button" className="sp-btn" onClick={() => void loadRepos()}>
                    Retry
                  </button>
                </div>
              )}
              {actionError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{actionError}</span>
                </div>
              )}
              {notice && (
                <div className="sp-banner sp-banner--success" role="status" aria-live="polite">
                  <span>{notice}</span>
                </div>
              )}
            </div>
          )}

          <form className="sp-form-grid sp-form-grid--top" onSubmit={(e) => void handleAdd(e)} noValidate>
            <div className="sp-field" style={{ gridColumn: '1 / -1' }}>
              <label htmlFor="sp-trusted-repo-path">Repository directory path</label>
              <div className="sp-control-inline">
                <input
                  id="sp-trusted-repo-path"
                  type="text"
                  className="sp-input sp-mono"
                  style={{ flex: '1 1 260px', width: 'auto' }}
                  placeholder="/path/to/repository"
                  value={repoInput}
                  disabled={busy}
                  aria-invalid={Boolean(inputError)}
                  aria-describedby={inputError ? 'sp-trusted-repo-path-err' : undefined}
                  onChange={(e) => {
                    setRepoInput(e.target.value);
                    if (inputError) setInputError(null);
                  }}
                />
                <button
                  type="button"
                  className="sp-btn"
                  disabled={busy}
                  onClick={() => {
                    void pickFolderOnly(repoInput)
                      .then(selected => {
                        if (selected) {
                          setRepoInput(selected);
                          setInputError(null);
                        }
                      })
                      .catch(err => setActionError(errorMessage(err)));
                  }}
                >
                  Browse…
                </button>
                <button type="submit" className="sp-btn sp-btn--primary" disabled={busy}>
                  {busy ? 'Adding' : 'Add repository'}
                </button>
              </div>
              {inputError && (
                <p id="sp-trusted-repo-path-err" className="sp-field-error" style={{ textAlign: 'left', maxWidth: 'none' }} role="alert">
                  {inputError}
                </p>
              )}
            </div>
          </form>

          {repos.length === 0 ? (
            <div className="sp-empty-inline" role="status">
              <strong>No trusted repositories configured</strong>
              <p>Add a canonical local repository directory before running verification gates or creating worktrees</p>
            </div>
          ) : (
            <ul className="sp-repo-list">
              {repos.map((repo) => (
                <li key={repo}>
                  <span>{repo}</span>
                  <button
                    ref={(el) => {
                      removeTriggerRefs.current[repo] = el;
                    }}
                    type="button"
                    className="sp-btn sp-btn--danger"
                    disabled={busy}
                    onClick={() => setConfirmPath(repo)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          {confirmPath && (
            <div className="sp-confirm" role="region" aria-label="Confirm removing trusted repository">
              <span>Remove {confirmPath} from trusted repositories</span>
              <div className="sp-confirm-actions">
                <button
                  ref={confirmCancelRef}
                  type="button"
                  className="sp-btn"
                  disabled={busy}
                  onClick={() => closeConfirm(true)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="sp-btn sp-btn--danger"
                  disabled={busy}
                  onClick={() => void handleRemove(confirmPath)}
                >
                  Remove repository
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function CliRuntimePanel(_props: SettingsPanelProps) {
  const available = isTauri();
  const requestIdRef = useRef(0);

  const [loading, setLoading] = useState(available);
  const [ensuring, setEnsuring] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [clis, setClis] = useState<CliStatus[]>([]);
  const [health, setHealth] = useState<HiveHealth | null>(null);

  const loadRuntime = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(null);
    setActionError(null);

    try {
      const [cliRes, healthRes] = await Promise.all([
        invoke<unknown>('harness_cli_status'),
        invoke<unknown>('hive_health'),
      ]);
      if (reqId !== requestIdRef.current) return;
      setClis(parseCliStatuses(cliRes));
      setHealth(parseHiveHealth(healthRes));
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setLoadError(errorMessage(err));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [available]);

  useEffect(() => {
    void loadRuntime();
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadRuntime]);

  const handleEnsureHome = async () => {
    if (!available || ensuring) return;
    setEnsuring(true);
    setActionError(null);
    setNotice(null);

    try {
      const raw = await invoke<unknown>('ensure_harness_home');
      const result: EnsureHarnessHomeResult = isRecord(raw)
        ? {
            ok: typeof raw.ok === 'boolean' ? raw.ok : undefined,
            path: typeof raw.path === 'string' ? raw.path : undefined,
            created: typeof raw.created === 'boolean' ? raw.created : undefined,
          }
        : {};
      if (result.created) {
        setNotice(result.path ? `Harness home created at ${result.path}` : 'Harness home directory created');
      } else {
        setNotice(result.path ? `Harness home verified at ${result.path}` : 'Harness home directory verified');
      }
      const healthRes = await invoke<unknown>('hive_health');
      setHealth(parseHiveHealth(healthRes));
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setEnsuring(false);
    }
  };

  return (
    <section className="sp-sheet" aria-labelledby="sp-heading-cli-runtime">
      <div className="sp-sheet-head">
        <div>
          <h2 id="sp-heading-cli-runtime">CLI runtime and harness home</h2>
          <p>Detected local coding-agent executables and Rust hive directory status</p>
        </div>
        {available && (
          <div className="sp-control-inline">
            <button
              type="button"
              className="sp-btn"
              disabled={loading || ensuring}
              onClick={() => void handleEnsureHome()}
            >
              {ensuring ? 'Ensuring' : 'Ensure harness home'}
            </button>
            <button
              type="button"
              className="sp-btn"
              disabled={loading || ensuring}
              onClick={() => {
                setNotice(null);
                void loadRuntime();
              }}
            >
              Refresh
            </button>
          </div>
        )}
      </div>

      {!available ? (
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>CLI availability probes and hive directory checks require the local Tauri desktop runtime</p>
        </div>
      ) : loading ? (
        <div className="sp-inline-pad">
          <LoadingSkeleton label="Checking local CLI runtimes" count={4} variant="row" />
        </div>
      ) : (
        <>
          {(loadError || actionError || notice) && (
            <div className="sp-inline-pad">
              {loadError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{loadError}</span>
                  <button type="button" className="sp-btn" onClick={() => void loadRuntime()}>
                    Retry
                  </button>
                </div>
              )}
              {actionError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{actionError}</span>
                </div>
              )}
              {notice && (
                <div className="sp-banner sp-banner--success" role="status" aria-live="polite">
                  <span>{notice}</span>
                </div>
              )}
            </div>
          )}

          {health && (
            <div className="sp-table-wrap">
              <table className="sp-kv-table">
                <tbody>
                  <tr>
                    <th scope="row">Backend</th>
                    <td>
                      <span className="sp-control-inline">
                        <span className="sp-mono">{health.backend} v{health.version}</span>
                        <span className={`sp-status-tag ${health.ok ? 'sp-status-tag--ok' : 'sp-status-tag--warn'}`}>
                          {health.ok ? 'Healthy' : 'Degraded'}
                        </span>
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Hive root</th>
                    <td className="sp-mono">{health.hiveRoot ?? 'Not configured'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {clis.length === 0 ? (
            <div className="sp-empty-inline" role="status">
              <strong>No CLI runtime entries returned</strong>
              <p>Refresh to run another availability check on PATH executables</p>
            </div>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-data-table">
                <thead>
                  <tr>
                    <th scope="col">Executable</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {clis.map((cli) => (
                    <tr key={cli.name}>
                      <td className="sp-mono">{cli.name}</td>
                      <td>
                        <span className={`sp-status-tag ${cli.available ? 'sp-status-tag--ok' : 'sp-status-tag--off'}`}>
                          {cli.available ? 'Installed' : 'Missing'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function SchedulesPanel(_props: SettingsPanelProps) {
  const available = isTauri();
  const requestIdRef = useRef(0);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  const deleteTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const [loading, setLoading] = useState(available);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [missions, setMissions] = useState<ScheduledMission[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [expression, setExpression] = useState('every 30m');
  const [target, setTarget] = useState<ScheduleTarget>('notification');
  const [prompt, setPrompt] = useState('');
  const [formErrors, setFormErrors] = useState<{
    id?: string;
    name?: string;
    expression?: string;
    prompt?: string;
  }>({});

  const loadMissions = useCallback(async () => {
    if (!available) {
      setLoading(false);
      return;
    }
    const reqId = ++requestIdRef.current;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    setNotice(null);
    setConfirmDeleteId(null);

    try {
      const res = await invoke<unknown>('scheduler_list');
      if (reqId !== requestIdRef.current) return;
      setMissions(parseScheduledMissions(res));
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setLoadError(errorMessage(err));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [available]);

  useEffect(() => {
    void loadMissions();
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadMissions]);

  const closeConfirm = useCallback((restoreFocus: boolean) => {
    setConfirmDeleteId((prev) => {
      if (prev && restoreFocus) {
        const trigger = deleteTriggerRefs.current[prev];
        window.requestAnimationFrame(() => trigger?.focus());
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!confirmDeleteId) return;
    confirmCancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeConfirm(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDeleteId, closeConfirm]);

  const handleToggle = async (mission: ScheduledMission) => {
    if (!available || busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);

    try {
      const updatedRaw = await invoke<unknown>('scheduler_toggle', {
        id: mission.id,
        paused: !mission.paused,
      });
      const parsed = parseScheduledMissions([updatedRaw]);
      const updated = parsed[0];
      if (updated) {
        setMissions((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      } else {
        await loadMissions();
      }
      setNotice(mission.paused ? `Resumed ${mission.name}` : `Paused ${mission.name}`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (missionId: string) => {
    if (!available || busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);

    try {
      const res = await invoke<unknown>('scheduler_delete', { id: missionId });
      setMissions(parseScheduledMissions(res));
      setConfirmDeleteId(null);
      setNotice('Scheduled mission deleted');
    } catch (err) {
      setActionError(errorMessage(err));
      closeConfirm(true);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!available || busy) return;

    const cleanName = name.trim();
    const cleanId = id.trim();
    const cleanExpr = expression.trim();
    const cleanPrompt = prompt.trim();

    const errors: { id?: string; name?: string; expression?: string; prompt?: string } = {};
    if (!cleanName || cleanName.length > 80) {
      errors.name = 'Enter a mission name (1 to 80 chars)';
    }
    if (!SCHEDULE_ID_RE.test(cleanId)) {
      errors.id = 'Use ASCII letters, numbers, underscores, or hyphens (max 64 chars)';
    }
    if (!cleanExpr || cleanExpr.length > 80) {
      errors.expression = 'Enter a schedule such as every 30m or daily at 09:00';
    }
    if (!cleanPrompt || cleanPrompt.length > 2000) {
      errors.prompt = 'Enter a mission prompt (1 to 2000 chars)';
    }

    setFormErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setBusy(true);
    setActionError(null);
    setNotice(null);

    try {
      const createdRaw = await invoke<unknown>('scheduler_upsert', {
        id: cleanId,
        name: cleanName,
        prompt: cleanPrompt,
        expression: cleanExpr,
        target,
      });
      const parsed = parseScheduledMissions([createdRaw]);
      const created = parsed[0];
      if (created) {
        setMissions((prev) => {
          const exists = prev.some((m) => m.id === created.id);
          return exists
            ? prev.map((m) => (m.id === created.id ? created : m))
            : [...prev, created];
        });
      } else {
        await loadMissions();
      }
      setName('');
      setId('');
      setIdTouched(false);
      setExpression('every 30m');
      setTarget('notification');
      setPrompt('');
      setFormErrors({});
      setNotice('Scheduled mission saved');
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmTarget = confirmDeleteId
    ? missions.find((m) => m.id === confirmDeleteId) ?? null
    : null;

  return (
    <section className="sp-sheet" aria-labelledby="sp-heading-schedules">
      <div className="sp-sheet-head">
        <div>
          <h2 id="sp-heading-schedules">Scheduled missions</h2>
          <p>Natural-language routines stored in schedules.json for recurring checks and delivery targets</p>
        </div>
        {available && (
          <button
            type="button"
            className="sp-btn"
            disabled={loading || busy}
            onClick={() => void loadMissions()}
          >
            Refresh
          </button>
        )}
      </div>

      {!available ? (
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>Scheduled missions are persisted in the local Tauri scheduler store</p>
        </div>
      ) : loading ? (
        <div className="sp-inline-pad">
          <LoadingSkeleton label="Loading scheduled missions" count={3} variant="row" />
        </div>
      ) : (
        <>
          {(loadError || actionError || notice) && (
            <div className="sp-inline-pad">
              {loadError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{loadError}</span>
                  <button type="button" className="sp-btn" onClick={() => void loadMissions()}>
                    Retry
                  </button>
                </div>
              )}
              {actionError && (
                <div className="sp-banner sp-banner--error" role="alert">
                  <span>{actionError}</span>
                </div>
              )}
              {notice && (
                <div className="sp-banner sp-banner--success" role="status" aria-live="polite">
                  <span>{notice}</span>
                </div>
              )}
            </div>
          )}

          {missions.length === 0 ? (
            <div className="sp-empty-inline" role="status">
              <strong>No scheduled missions yet</strong>
              <p>Create a routine below using expressions like every 30m, daily at 09:00, or weekdays at 08:30</p>
            </div>
          ) : (
            <div className="sp-table-wrap">
              <table className="sp-data-table">
                <thead>
                  <tr>
                    <th scope="col">Mission</th>
                    <th scope="col">Schedule</th>
                    <th scope="col">Target</th>
                    <th scope="col">Status</th>
                    <th scope="col">Next run</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {missions.map((mission) => (
                    <tr key={mission.id}>
                      <td>
                        <div>{mission.name}</div>
                        <div className="sp-mono">{mission.id}</div>
                      </td>
                      <td>
                        <div>{mission.schedule.summary || mission.schedule.raw}</div>
                        {mission.schedule.raw && mission.schedule.summary !== mission.schedule.raw && (
                          <div className="sp-mono">{mission.schedule.raw}</div>
                        )}
                      </td>
                      <td className="sp-mono">{mission.target}</td>
                      <td>
                        <span className={`sp-status-tag ${mission.paused ? 'sp-status-tag--warn' : 'sp-status-tag--ok'}`}>
                          {mission.paused ? 'Paused' : 'Active'}
                        </span>
                      </td>
                      <td>{mission.paused ? 'Paused' : formatTimestamp(mission.nextRunMs)}</td>
                      <td>
                        <div className="sp-control-inline">
                          <button
                            type="button"
                            className="sp-btn"
                            disabled={busy}
                            onClick={() => void handleToggle(mission)}
                          >
                            {mission.paused ? 'Resume' : 'Pause'}
                          </button>
                          <button
                            ref={(el) => {
                              deleteTriggerRefs.current[mission.id] = el;
                            }}
                            type="button"
                            className="sp-btn sp-btn--danger"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(mission.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {confirmTarget && (
            <div className="sp-confirm" role="region" aria-label={`Confirm deleting mission ${confirmTarget.id}`}>
              <span>Delete scheduled mission {confirmTarget.name}</span>
              <div className="sp-confirm-actions">
                <button
                  ref={confirmCancelRef}
                  type="button"
                  className="sp-btn"
                  disabled={busy}
                  onClick={() => closeConfirm(true)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="sp-btn sp-btn--danger"
                  disabled={busy}
                  onClick={() => void handleDelete(confirmTarget.id)}
                >
                  Delete mission
                </button>
              </div>
            </div>
          )}

          <form className="sp-form-grid" onSubmit={(e) => void handleCreate(e)} noValidate>
            <div className="sp-field">
              <label htmlFor="sp-sched-name">Mission name</label>
              <input
                id="sp-sched-name"
                type="text"
                className="sp-input"
                placeholder="Morning status check"
                value={name}
                disabled={busy}
                aria-invalid={Boolean(formErrors.name)}
                aria-describedby={formErrors.name ? 'sp-sched-name-err' : undefined}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setName(nextName);
                  if (!idTouched) {
                    setId(slugifyScheduleId(nextName));
                  }
                }}
              />
              {formErrors.name && (
                <p id="sp-sched-name-err" className="sp-field-error" style={{ textAlign: 'left', maxWidth: 'none' }} role="alert">
                  {formErrors.name}
                </p>
              )}
            </div>

            <div className="sp-field">
              <label htmlFor="sp-sched-id">Mission ID</label>
              <input
                id="sp-sched-id"
                type="text"
                className="sp-input sp-mono"
                placeholder="morning-status-check"
                value={id}
                disabled={busy}
                aria-invalid={Boolean(formErrors.id)}
                aria-describedby={formErrors.id ? 'sp-sched-id-err' : undefined}
                onChange={(e) => {
                  setIdTouched(true);
                  setId(e.target.value);
                }}
              />
              {formErrors.id && (
                <p id="sp-sched-id-err" className="sp-field-error" style={{ textAlign: 'left', maxWidth: 'none' }} role="alert">
                  {formErrors.id}
                </p>
              )}
            </div>

            <div className="sp-field">
              <label htmlFor="sp-sched-expression">Schedule expression</label>
              <input
                id="sp-sched-expression"
                type="text"
                className="sp-input sp-mono"
                placeholder="every 30m"
                value={expression}
                disabled={busy}
                aria-invalid={Boolean(formErrors.expression)}
                aria-describedby={formErrors.expression ? 'sp-sched-expression-err' : undefined}
                onChange={(e) => setExpression(e.target.value)}
              />
              {formErrors.expression && (
                <p id="sp-sched-expression-err" className="sp-field-error" style={{ textAlign: 'left', maxWidth: 'none' }} role="alert">
                  {formErrors.expression}
                </p>
              )}
            </div>

            <div className="sp-field">
              <label htmlFor="sp-sched-target">Delivery target</label>
              <select
                id="sp-sched-target"
                className="sp-select"
                value={target}
                disabled={busy}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'notification' || val === 'job_queue' || val === 'relay:general') {
                    setTarget(val);
                  }
                }}
              >
                {TARGET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sp-field" style={{ gridColumn: '1 / -1' }}>
              <label htmlFor="sp-sched-prompt">Prompt</label>
              <div className="sp-control-inline">
                <input
                  id="sp-sched-prompt"
                  type="text"
                  className="sp-input"
                  style={{ flex: '1 1 280px', width: 'auto' }}
                  placeholder="Summarize open tasks and flag stalled checks"
                  value={prompt}
                  disabled={busy}
                  aria-invalid={Boolean(formErrors.prompt)}
                  aria-describedby={formErrors.prompt ? 'sp-sched-prompt-err' : undefined}
                  onChange={(e) => setPrompt(e.target.value)}
                />
                <button type="submit" className="sp-btn sp-btn--primary" disabled={busy}>
                  {busy ? 'Saving' : 'Create mission'}
                </button>
              </div>
              {formErrors.prompt && (
                <p id="sp-sched-prompt-err" className="sp-field-error" style={{ textAlign: 'left', maxWidth: 'none' }} role="alert">
                  {formErrors.prompt}
                </p>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}

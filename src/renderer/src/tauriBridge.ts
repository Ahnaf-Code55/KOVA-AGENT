/**
 * Tauri v2 runtime bridge for OFFICE-X.
 *
 * When the renderer runs inside the Rust/Tauri desktop shell (where
 * `window.__TAURI_INTERNALS__.invoke` exists) and Electron's preload did not
 * attach `window.cth`, this module wires the real `window.cth` method names to
 * the Rust commands in `src-tauri/src/` and provides safe defaults for any
 * Electron IPC calls not yet ported to Rust.
 *
 * Zero extra npm dependencies required.
 */

type TauriInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface TauriInternals {
  invoke: TauriInvoke;
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number;
}

interface TauriEvent<T = unknown> {
  event: string;
  id: number;
  payload: T;
}

function getTauriInvoke(): TauriInvoke | null {
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return typeof w.__TAURI_INTERNALS__?.invoke === 'function' ? w.__TAURI_INTERNALS__.invoke : null;
}

const DEFAULT_CONFIG: Record<string, unknown> = {
  onboardingComplete: false,
  harnessHome: null,
  recentHives: [],
  registeredRepos: [],
  autoMode: true,
  orchestratorMaySpawn: true,
  defaultCommand: 'claude',
  semanticMemory: false,
  embeddingModel: 'minilm',
  notifications: false,
  agentIdleMinutes: 60,
  strongKeepalive: false,
  autoUpdate: false,
  telemetryEnabled: false,
  multiWindow: false,
  slackEnabled: false,
  webhookEnabled: false,
  webhookTriggers: [],
  missions: [],
  orgTrigger: {
    apiKeySet: false,
    enabled: false,
    mode: 'auto',
    officeId: '',
    deviceId: '',
    displayName: '',
    connectionMode: 'managed-relay',
    managedRelayEndpoint: '',
    selfHostedEndpoint: '',
    peerToPeerEndpoint: '',
    defaultControlLevel: 'task-requests',
    peerControlLevels: {}
  }
};

const ARRAY_METHODS = new Set([
  'listDir',
  'listPtys',
  'listChat',
  'hiveEndedAgents',
  'hiveTakeDegraded',
  'hiveLog',
  'hiveInbox',
  'hiveTasksArchive',
  'hiveListAgents',
  'hiveAgentDirectory',
  'listTriggerHistory',
  'listIntegrations',
  'listLocalSkills',
  'drainPendingHires',
  'orgListMembers',
  'listOrgMembers',
  'historyList',
  'teamListMembers',
  'slackHistory',
  'recentHives',
  'toolsStatus'
]);

const OBJECT_METHODS = new Set([
  'hiveHealth',
  'appInfo',
  'slackStatus',
  'webhooksStatus',
  'orgTransportStatus',
  'chatGetTiers',
  'getOrgTrigger',
  'getOrgPresence',
  'getGraphicsStatus',
  'hiveArchivedAtBoot',
  'controlSnapshot',
  'telemetrySnapshot',
  'memoryStatus',
  'gitStatus',
  'hiveTasks'
]);

const BOOL_FALSE_METHODS = new Set([
  'realtimeHasOpenAiKey',
  'isMaximized',
  'gitIsRepo'
]);

export function installTauriBridge(): boolean {
  if (typeof window === 'undefined') return false;
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  if ((window as unknown as { cth?: unknown }).cth) return true;

  const configListeners = new Set<(cfg: Record<string, unknown>) => void>();

  const listenTauriEvent = <T = unknown>(
    event: string,
    cb: (payload: T) => void
  ): (() => void) => {
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
    if (typeof internals?.transformCallback !== 'function') {
      return () => {};
    }
    let cancelled = false;
    let eventId: number | null = null;
    const handler = internals.transformCallback((raw: unknown) => {
      const ev = raw as TauriEvent<T>;
      const payload = ev && typeof ev === 'object' && 'payload' in ev ? ev.payload : (raw as T);
      cb(payload);
    });
    invoke<number>('plugin:event|listen', {
      event,
      target: { kind: 'Any' },
      handler
    })
      .then((id) => {
        if (cancelled) {
          void invoke('plugin:event|unlisten', { event, eventId: id }).catch(() => undefined);
        } else {
          eventId = id;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (eventId !== null) {
        const id = eventId;
        eventId = null;
        void invoke('plugin:event|unlisten', { event, eventId: id }).catch(() => undefined);
      }
    };
  };

  const invokeWithTimeout = <T = unknown>(cmd: string, args?: Record<string, unknown>, ms = 1500): Promise<T> => {
    return Promise.race([
      invoke<T>(cmd, args),
      new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error(`tauri invoke timeout: ${cmd}`)), ms))
    ]);
  };

  const readMergedConfig = async (): Promise<Record<string, unknown>> => {
    try {
      const saved = (await invokeWithTimeout<Record<string, unknown>>('config_read')) ?? {};
      return { ...DEFAULT_CONFIG, ...saved };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  };

  const writeMergedConfig = async (patch: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const updated = (await invoke<Record<string, unknown>>('config_write', { patch })) ?? {};
    const merged = { ...DEFAULT_CONFIG, ...updated };
    for (const cb of configListeners) {
      try { cb(merged); } catch { /* listener error should not break save */ }
    }
    return merged;
  };

  const readHiveRegistry = async (): Promise<{ agents: Record<string, unknown> }> => {
    try {
      const list = await invokeWithTimeout<Array<{ id: string; [k: string]: unknown }>>('hive_list_agents');
      const map: Record<string, unknown> = {};
      if (Array.isArray(list)) {
        for (const a of list) {
          if (a?.id) map[a.id] = a;
        }
      }
      return { agents: map };
    } catch {
      return { agents: {} };
    }
  };

  const core: Record<string, unknown> = {
    isTauri: true,
    platform: navigator.userAgent.toLowerCase().includes('win')
      ? 'win32'
      : navigator.userAgent.toLowerCase().includes('mac')
        ? 'darwin'
        : 'linux',

    // Config (Rust: src-tauri/src/config.rs)
    getConfig: readMergedConfig,
    configRead: readMergedConfig,
    setConfig: writeMergedConfig,
    updateConfig: writeMergedConfig,
    configUpdate: writeMergedConfig,
    onConfigChanged: (cb: (cfg: Record<string, unknown>) => void) => {
      configListeners.add(cb);
      return () => { configListeners.delete(cb); };
    },

    // Filesystem (Rust: src-tauri/src/fs_ops.rs)
    listDir: (dir: string) => invoke('fs_list_dir', { dir }),
    readFile: (path: string) => invoke('fs_read_text', { path }),
    readFileText: (path: string) => invoke('fs_read_text', { path }),
    writeFile: (path: string, content: string) => invoke('fs_write_text', { path, content }),
    writeFileText: (path: string, content: string) => invoke('fs_write_text', { path, content }),
    statAbs: (path: string) =>
      invoke<{ exists: boolean; isDir?: boolean; isFile?: boolean; is_dir?: boolean; is_file?: boolean; size: number; path?: string }>('fs_stat', { path })
        .then((s) => ({
          exists: !!s?.exists,
          isDir: !!(s?.isDir ?? s?.is_dir),
          isFile: !!(s?.isFile ?? s?.is_file),
          size: s?.size ?? 0,
          path: s?.path ?? path
        })),

    // PTY — matched to real renderer method names (Rust: src-tauri/src/pty.rs)
    spawnPty: (opts: Record<string, unknown>) =>
      invokeWithTimeout<{ ok: boolean; id?: string; error?: string }>('pty_spawn', { opts }, 4000)
        .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) })),
    ptySpawn: (opts: Record<string, unknown>) =>
      invokeWithTimeout<{ ok: boolean; id?: string; error?: string }>('pty_spawn', { opts }, 4000)
        .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) })),
    submitToPty: (opts: { ptyId?: string; text?: string }) => {
      if (!opts?.ptyId || typeof opts.text !== 'string') {
        return Promise.resolve({ ok: false, error: 'invalid submit options' });
      }
      return invoke('pty_write', { id: opts.ptyId, data: `${opts.text}\r` })
        .then(() => ({ ok: true, result: { outcome: 'submitted', presses: 1 } }))
        .catch((err) => ({ ok: false, error: String(err) }));
    },
    writePty: (id: string, data: string) =>
      invoke('pty_write', { id, data }).catch(() => undefined),
    ptyWrite: (id: string, data: string) =>
      invoke('pty_write', { id, data }).catch(() => undefined),
    resizePty: (id: string, cols: number, rows: number) =>
      invoke('pty_resize', { id, cols, rows }).catch(() => undefined),
    ptyResize: (id: string, cols: number, rows: number) =>
      invoke('pty_resize', { id, cols, rows }).catch(() => undefined),
    killPty: (id: string) =>
      invoke('pty_kill', { id }).catch(() => false),
    ptyKill: (id: string) =>
      invoke('pty_kill', { id }).catch(() => false),
    listPtys: () =>
      invokeWithTimeout<string[]>('pty_list')
        .then((ids) => (Array.isArray(ids) ? ids.map((id) => ({ id, lastOutputAt: Date.now() })) : []))
        .catch(() => [] as Array<{ id: string; lastOutputAt: number }>),
    ptyList: () => invokeWithTimeout<string[]>('pty_list').catch(() => [] as string[]),
    onPtyData: (id: string, cb: (chunk: string) => void) =>
      listenTauriEvent<string>(`pty:data:${id}`, (chunk) => {
        if (typeof chunk === 'string') cb(chunk);
      }),
    onPtyExit: (id: string, cb: (info: { id: string; exitCode: number | null }) => void) =>
      listenTauriEvent<{ id?: string; exitCode?: number | null; exit_code?: number | null }>(
        `pty:exit:${id}`,
        (payload) => {
          const exitCode = payload?.exitCode ?? payload?.exit_code ?? null;
          cb({ id: payload?.id ?? id, exitCode });
        }
      ),

    // Hive (Rust: src-tauri/src/hive.rs)
    hiveBoard: () => invoke<string>('hive_board'),
    hiveRegistry: readHiveRegistry,
    hiveListAgents: () => invoke('hive_list_agents'),
    hiveHealth: () => invoke('hive_health'),
    hiveTasks: () =>
      invokeWithTimeout<{ tasks?: unknown[] }>('hive_read_tasks')
        .then((res) => (res && typeof res === 'object' ? res : { tasks: [] }))
        .catch(() => ({ tasks: [] })),
    hiveTasksSince: () =>
      invokeWithTimeout<{ tasks?: unknown[] }>('hive_read_tasks')
        .then((d) => ({ stamp: String(Date.now()), tasks: Array.isArray(d?.tasks) ? d.tasks : [] }))
        .catch(() => ({ stamp: '0', tasks: [] })),
    hiveSaveTasks: (payload: Record<string, unknown>) =>
      invoke('hive_write_tasks', { payload })
        .then((res) => ({ ok: true, data: res }))
        .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) })),
    hiveTicketPrefix: () => Promise.resolve('OX'),
    hiveEndedAgents: () => Promise.resolve([]),
    hiveArchivedAtBoot: () => Promise.resolve({ archived: [] }),
    hiveMemory: (agentId: string) => {
      if (!agentId) return Promise.resolve('');
      return invokeWithTimeout<string>('hive_read_memory', { agentId }).catch(() => '');
    },
    rosterReadSync: () => null,
    harnessHomeSync: () => null,

    // Context trigger (prevents Settings Save crash)
    getContextTrigger: () =>
      readMergedConfig().then((c) => (c.contextTrigger as Record<string, unknown>) ?? {
        compact: { enabled: false, everyMs: 7200000, minContextPct: 40, minContextPctLargeWindow: 40, message: '' },
        clear: { enabled: false, everyMs: 7200000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' }
      }),
    setContextTrigger: (next: Record<string, unknown>) =>
      writeMergedConfig({ contextTrigger: next }).then(() => next),

    // Explicit safe stubs returning { ok: false, error } so callers reading .ok never crash
    ensureHarnessHome: () =>
      invoke<{ ok: boolean; path?: string; created?: boolean }>('ensure_harness_home').catch((e) => ({
        ok: false,
        error: String(e)
      })),
    changeHome: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    sendChat: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    installCli: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    cliSetupStart: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    cliSetupManual: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    cliSetupLogin: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    loginAct: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    revealPath: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    kgAddFiles: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    kgStatus: () => Promise.resolve({ enabled: false, docCount: 0 }),
    providerKeySet: () => Promise.resolve({ ok: false, error: 'not yet ported to Rust' }),
    setLoginItem: () => Promise.resolve(false),
    setNotifications: () => Promise.resolve({ ok: false }),

    // SQLite history & team (Rust: src-tauri/src/db.rs)
    historyAdd: (agentIdOrEntry: string | { agentId: string; text: string }, textArg?: string) => {
      const agentId = typeof agentIdOrEntry === 'string' ? agentIdOrEntry : agentIdOrEntry?.agentId;
      const text = typeof agentIdOrEntry === 'string' ? textArg ?? '' : agentIdOrEntry?.text ?? '';
      if (!agentId) return Promise.resolve({ ok: false, error: 'missing agentId' });
      return invoke('history_add', { agentId, text })
        .then(() => ({ ok: true }))
        .catch((err) => ({ ok: false, error: String(err) }));
    },
    historyList: (agentId?: string, limit?: number) => invoke('history_list', { agentId, limit }),
    historyPage: () => Promise.resolve({ ok: false, items: [] }),
    teamListMembers: () => invoke('team_list_members'),
    orgListMembers: () => invoke('team_list_members'),
    listOrgMembers: () => invoke('team_list_members'),
    getOrgTrigger: () => Promise.resolve(DEFAULT_CONFIG.orgTrigger),

    // Window & system utilities
    desktopControlStatus: (id: string) =>
      invokeWithTimeout<{
        id: string;
        installed: boolean;
        path?: string | null;
        doctorOk: boolean;
        doctorSummary?: string | null;
        installHint: string;
      }>('desktop_control_status', { id }, 5000).catch((err) => ({
        id,
        installed: false,
        path: null,
        doctorOk: false,
        doctorSummary: err instanceof Error ? err.message : String(err),
        installHint: ''
      })),
    gitDiffSummary: (cwd?: string) =>
      invokeWithTimeout<{
        ok: boolean;
        cwd: string;
        status: string;
        diff: string;
        truncated: boolean;
      }>('git_diff_summary', { cwd }, 4000).catch((err) => ({
        ok: false,
        cwd: cwd ?? '',
        status: err instanceof Error ? err.message : String(err),
        diff: '',
        truncated: false
      })),
    routinesRead: () =>
      invokeWithTimeout<{ routines?: unknown[] }>('routines_read')
        .then((res) => (res && typeof res === 'object' ? res : { routines: [] }))
        .catch(() => ({ routines: [] })),
    routinesWrite: (payload: Record<string, unknown>) =>
      invoke('routines_write', { payload })
        .then((res) => ({ ok: true, data: res }))
        .catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) })),
    replayRead: () =>
      invokeWithTimeout<{ events?: unknown[] }>('replay_read')
        .then((res) => (res && typeof res === 'object' ? res : { events: [] }))
        .catch(() => ({ events: [] })),
    replayAppend: (event: Record<string, unknown>) =>
      invoke('replay_append', { event }).catch(() => ({ events: [] })),
    webhookServerStatus: () =>
      invokeWithTimeout<{ running: boolean; port: number; url: string; eventCount: number }>('webhook_server_status')
        .catch(() => ({ running: false, port: 47821, url: 'http://127.0.0.1:47821', eventCount: 0 })),
    webhookServerStart: (port?: number) =>
      invokeWithTimeout<{ running: boolean; port: number; url: string; eventCount: number }>('webhook_server_start', { port }),
    webhookServerStop: () =>
      invokeWithTimeout<{ running: boolean; port: number; url: string; eventCount: number }>('webhook_server_stop'),
    webhookEventsList: () =>
      invokeWithTimeout<Array<{ id: string; hookId: string; receivedAt: number; payload: unknown }>>('webhook_events_list')
        .catch(() => []),
    secretsList: () =>
      invokeWithTimeout<Array<{ name: string; present: boolean; updatedAt: number }>>('secrets_list')
        .catch(() => []),
    secretsSet: (name: string, value: string) =>
      invokeWithTimeout<{ name: string; present: boolean; updatedAt: number }>('secrets_set', { name, value }),
    secretsDelete: (name: string) =>
      invokeWithTimeout<boolean>('secrets_delete', { name }),
    harnessVerify: (repoCwd?: string) =>
      invokeWithTimeout<{
        ok: boolean;
        cwd: string;
        checks: Array<{
          name: string;
          ok: boolean;
          durationMs: number;
          summary: string;
          errors: Array<{ file: string; line?: number | null; message: string }>;
        }>;
      }>('harness_verify', { repoCwd }, 90_000),
    harnessWorktreeList: (repoCwd?: string) =>
      invokeWithTimeout<Array<{ taskId: string; path: string; branch: string }>>('harness_worktree_list', { repoCwd })
        .catch(() => []),
    harnessWorktreeCreate: (taskId: string, repoCwd?: string) =>
      invokeWithTimeout<{ taskId: string; path: string; branch: string }>('harness_worktree_create', { taskId, repoCwd }, 10_000),
    harnessWorktreeRemove: (taskId: string, repoCwd?: string) =>
      invokeWithTimeout<boolean>('harness_worktree_remove', { taskId, repoCwd }, 10_000),
    harnessCheckLoop: (history: string[]) =>
      invokeWithTimeout<{ thrashing: boolean; pattern?: string | null; advice: string }>('harness_check_loop', { history }),
    harnessLeaseList: () =>
      invokeWithTimeout<Array<{ taskId: string; agentId: string; patterns: string[]; claimedAt: number }>>('harness_lease_list')
        .catch(() => []),
    harnessLeaseClaim: (taskId: string, agentId: string, patterns: string[]) =>
      invokeWithTimeout<Array<{ taskId: string; agentId: string; patterns: string[]; claimedAt: number }>>(
        'harness_lease_claim',
        { taskId, agentId, patterns }
      ),
    harnessLeaseRelease: (taskId: string) =>
      invokeWithTimeout<Array<{ taskId: string; agentId: string; patterns: string[]; claimedAt: number }>>(
        'harness_lease_release',
        { taskId }
      ),
    harnessBudgetRead: () =>
      invokeWithTimeout<{ maxTurns: number; maxMinutes: number; maxCostUsd: number }>('harness_budget_read')
        .catch(() => ({ maxTurns: 40, maxMinutes: 30, maxCostUsd: 5 })),
    harnessBudgetWrite: (payload: { maxTurns: number; maxMinutes: number; maxCostUsd: number }) =>
      invokeWithTimeout<{ maxTurns: number; maxMinutes: number; maxCostUsd: number }>('harness_budget_write', { payload }),
    appInfo: () => invoke('app_info'),
    getVersion: () => Promise.resolve('2.0.0'),
    updateCurrent: () => Promise.resolve({ state: 'idle', version: '0.6.1' }),
    updateCheckNow: () => Promise.resolve({ state: 'idle', version: '0.6.1' }),
    updateOpenRelease: () => Promise.resolve(),
    copyToClipboard: (text: string) => navigator.clipboard?.writeText(text).catch(() => undefined) ?? Promise.resolve(),
    openExternal: (url: string) => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
        return Promise.resolve({ ok: false, error: 'blocked non-http(s) URL' });
      }
      try { window.open(url, '_blank', 'noopener,noreferrer'); return Promise.resolve({ ok: true }); }
      catch (err) { return Promise.resolve({ ok: false, error: String(err) }); }
    },
    pathForFile: (file: { name?: string; path?: string }) => file?.path || file?.name || '',
    chooseFolder: () => Promise.resolve({ ok: false, error: 'cancelled' }),
    gitBranch: () => Promise.resolve(''),
    gitShowFile: () => Promise.resolve(''),
    reportFloorState: () => Promise.resolve(),
    windowControl: () => Promise.resolve(),
    windowChrome: {
      popupMenu: () => Promise.resolve(),
      setControls: () => Promise.resolve()
    },
    realtimeHasOpenAiKey: () => Promise.resolve(false),
    isMaximized: () => Promise.resolve(false)
  };

  const noopUnsub = () => () => {};

  const shim = new Proxy(core, {
    get(target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in target) return target[prop];
      if (prop === 'then') return undefined;
      if (prop.startsWith('on')) return noopUnsub;
      if (prop.endsWith('Sync')) return () => null;
      if (BOOL_FALSE_METHODS.has(prop)) return () => Promise.resolve(false);
      if (ARRAY_METHODS.has(prop)) return () => Promise.resolve([]);
      if (OBJECT_METHODS.has(prop)) return () => Promise.resolve({});
      if (prop.endsWith('Config')) return readMergedConfig;
      return () => Promise.resolve(undefined);
    }
  });

  (window as unknown as { cth: typeof shim }).cth = shim;
  return true;
}

installTauriBridge();

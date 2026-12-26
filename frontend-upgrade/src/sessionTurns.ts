import { safeGetItem, safeRemoveItem, safeSetItem } from './storage.ts';

export const MAX_SAVED_TURNS = 40;
export const MAX_SAVED_TURN_OUTPUT = 24_000;
export const MAX_SAVED_TOOL_CALLS = 40;
export const MAX_SAVED_TOOL_OUTPUT = 2000;
const SESSION_TURNS_PREFIX = 'kova-session-turns:';

export type SavedTurn = {
  id: string;
  mode: 'cli' | 'engine';
  prompt: string;
  output: string;
  error: string;
  bin: string;
  sessionId?: string;
  toolCalls?: { call_id: string; name: string; ok: boolean; output: string }[];
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  chainStatus?: 'ok' | 'broken' | 'error';
  startedAt?: number;
  status: 'running' | 'done' | 'error';
};

export type SavedSessionThread = {
  engineSessionId: string | null;
  turns: SavedTurn[];
  updatedAtMs: number;
};

function sanitizeScope(scope: string): string {
  return scope.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'company';
}

function sanitizeSessionId(chatSessionId: string): string {
  return chatSessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
}

function storageKey(scope: string, chatSessionId: string): string {
  return `${SESSION_TURNS_PREFIX}${sanitizeScope(scope)}:${sanitizeSessionId(chatSessionId)}`;
}

function sanitizeToolCalls(raw: unknown): SavedTurn['toolCalls'] {
  if (!Array.isArray(raw)) return undefined;
  return raw.slice(0, MAX_SAVED_TOOL_CALLS).filter(tc => (
    tc && typeof tc === 'object' && !Array.isArray(tc) &&
    typeof (tc as Record<string, unknown>).call_id === 'string' &&
    typeof (tc as Record<string, unknown>).name === 'string' &&
    typeof (tc as Record<string, unknown>).ok === 'boolean' &&
    typeof (tc as Record<string, unknown>).output === 'string'
  )).map(tc => {
    const t = tc as Record<string, unknown>;
    return {
      call_id: String(t.call_id).slice(0, 120),
      name: String(t.name).slice(0, 80),
      ok: Boolean(t.ok),
      output: String(t.output).slice(0, MAX_SAVED_TOOL_OUTPUT),
    };
  });
}

function sanitizeTurn(raw: unknown): SavedTurn | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.prompt !== 'string') return null;
  const mode = r.mode === 'cli' ? 'cli' : 'engine';
  const interrupted = r.status === 'running';
  const rawStatus = r.status === 'done' || r.status === 'error' ? r.status : interrupted ? 'error' : 'done';
  const rawError = typeof r.error === 'string' ? r.error : '';
  const errorText = interrupted ? (rawError.trim() ? rawError : 'Interrupted') : rawError;
  const toolCalls = sanitizeToolCalls(r.toolCalls);
  const usage = r.usage && typeof r.usage === 'object' && !Array.isArray(r.usage)
    ? {
        inputTokens: Number((r.usage as Record<string, unknown>).inputTokens) || 0,
        outputTokens: Number((r.usage as Record<string, unknown>).outputTokens) || 0,
        totalTokens: Number((r.usage as Record<string, unknown>).totalTokens) || 0,
      }
    : undefined;

  return {
    id: r.id.slice(0, 120),
    mode,
    prompt: r.prompt.slice(0, 8000),
    output: typeof r.output === 'string' ? r.output.slice(0, MAX_SAVED_TURN_OUTPUT) : '',
    error: errorText.slice(0, 2000),
    bin: typeof r.bin === 'string' ? r.bin.slice(0, 160) : '',
    sessionId: typeof r.sessionId === 'string' ? r.sessionId.slice(0, 160) : undefined,
    toolCalls,
    usage,
    chainStatus: r.chainStatus === 'ok' || r.chainStatus === 'broken' || r.chainStatus === 'error' ? r.chainStatus : undefined,
    startedAt: typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) ? r.startedAt : undefined,
    status: rawStatus,
  };
}

export function loadSessionTurns(scope: string, chatSessionId: string | null | undefined): SavedSessionThread {
  if (!chatSessionId) return { engineSessionId: null, turns: [], updatedAtMs: 0 };
  try {
    const raw = safeGetItem(storageKey(scope, chatSessionId));
    if (!raw) return { engineSessionId: null, turns: [], updatedAtMs: 0 };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const turns = Array.isArray(parsed.turns)
      ? parsed.turns.slice(-MAX_SAVED_TURNS).map(sanitizeTurn).filter((t): t is SavedTurn => t !== null)
      : [];
    return {
      engineSessionId: typeof parsed.engineSessionId === 'string' && parsed.engineSessionId.trim()
        ? parsed.engineSessionId.trim().slice(0, 160)
        : null,
      turns,
      updatedAtMs: typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs) ? parsed.updatedAtMs : 0,
    };
  } catch {
    return { engineSessionId: null, turns: [], updatedAtMs: 0 };
  }
}

export function saveSessionTurns(
  scope: string,
  chatSessionId: string | null | undefined,
  engineSessionId: string | null,
  turns: readonly SavedTurn[],
): void {
  if (!chatSessionId) return;
  const trimmed = turns.slice(-MAX_SAVED_TURNS).map(t => {
    const interrupted = t.status === 'running';
    const errorText = interrupted
      ? (t.error.trim() ? t.error : 'Interrupted')
      : t.error;
    return {
      ...t,
      id: t.id.slice(0, 120),
      prompt: t.prompt.slice(0, 8000),
      output: t.output.slice(0, MAX_SAVED_TURN_OUTPUT),
      error: errorText.slice(0, 2000),
      bin: t.bin.slice(0, 160),
      sessionId: typeof t.sessionId === 'string' ? t.sessionId.slice(0, 160) : undefined,
      toolCalls: sanitizeToolCalls(t.toolCalls),
      status: interrupted ? 'error' : t.status,
    };
  });
  const payload: SavedSessionThread = {
    engineSessionId: engineSessionId ? engineSessionId.slice(0, 160) : null,
    turns: trimmed,
    updatedAtMs: Date.now(),
  };
  safeSetItem(storageKey(scope, chatSessionId), JSON.stringify(payload));
}

export function deleteSessionTurns(scope: string, chatSessionId: string | null | undefined): void {
  if (!chatSessionId) return;
  safeRemoveItem(storageKey(scope, chatSessionId));
}

export type KeyedStorage = {
  readonly length: number;
  key(index: number): string | null;
  removeItem(key: string): unknown;
};

/**
 * Removes saved turn buckets under `scope` whose session IDs are no longer in `activeSessionIds`.
 * Leaves other scopes untouched.
 */
export function pruneOrphanedSessionTurns(
  scope: string,
  activeSessionIds: Iterable<string>,
  storage?: KeyedStorage | null,
): number {
  let target: KeyedStorage | null = null;
  if (storage !== undefined) {
    target = storage;
  } else {
    try {
      target = (globalThis.localStorage as KeyedStorage | undefined) ?? null;
    } catch {
      return 0;
    }
  }
  if (!target || typeof target.length !== 'number' || typeof target.key !== 'function' || typeof target.removeItem !== 'function') {
    return 0;
  }
  const prefix = `${SESSION_TURNS_PREFIX}${sanitizeScope(scope)}:`;
  const keep = new Set<string>();
  for (const id of activeSessionIds) {
    if (typeof id !== 'string') continue;
    const safeId = sanitizeSessionId(id);
    if (safeId) keep.add(`${prefix}${safeId}`);
  }
  const toRemove: string[] = [];
  try {
    for (let i = 0; i < target.length; i += 1) {
      const key = target.key(i);
      if (typeof key === 'string' && key.startsWith(prefix) && !keep.has(key)) {
        toRemove.push(key);
      }
    }
  } catch {
    return 0;
  }
  let removed = 0;
  for (const key of toRemove) {
    try {
      target.removeItem(key);
      removed += 1;
    } catch {
      // Ignore restricted-WebView removal failures.
    }
  }
  return removed;
}

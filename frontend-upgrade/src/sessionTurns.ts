import { safeGetItem, safeRemoveItem, safeSetItem } from './storage.ts';

export const MAX_SAVED_TURNS = 40;
export const MAX_SAVED_TURN_OUTPUT = 24_000;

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
  chainStatus?: 'ok' | 'broken';
  startedAt?: number;
  status: 'running' | 'done' | 'error';
};

export type SavedSessionThread = {
  engineSessionId: string | null;
  turns: SavedTurn[];
  updatedAtMs: number;
};

function storageKey(scope: string, chatSessionId: string): string {
  const safeScope = scope.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'company';
  const safeId = chatSessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return `kova-session-turns:${safeScope}:${safeId}`;
}

function sanitizeTurn(raw: unknown): SavedTurn | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.prompt !== 'string') return null;
  const mode = r.mode === 'cli' ? 'cli' : 'engine';
  const rawStatus = r.status === 'done' || r.status === 'error' ? r.status : 'done';
  const toolCalls = Array.isArray(r.toolCalls)
    ? r.toolCalls.slice(0, 40).filter(tc => (
        tc && typeof tc === 'object' &&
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
          output: String(t.output).slice(0, 2000),
        };
      })
    : undefined;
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
    error: typeof r.error === 'string' ? r.error.slice(0, 2000) : '',
    bin: typeof r.bin === 'string' ? r.bin.slice(0, 160) : '',
    sessionId: typeof r.sessionId === 'string' ? r.sessionId.slice(0, 160) : undefined,
    toolCalls,
    usage,
    chainStatus: r.chainStatus === 'ok' || r.chainStatus === 'broken' ? r.chainStatus : undefined,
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
  const trimmed = turns.slice(-MAX_SAVED_TURNS).map(t => ({
    ...t,
    output: t.output.slice(0, MAX_SAVED_TURN_OUTPUT),
    error: t.error.slice(0, 2000),
    status: t.status === 'running' ? 'done' : t.status,
  }));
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

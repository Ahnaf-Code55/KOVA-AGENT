/** Frontend contracts for workspace-scoped agent session history (Issue #250, §21.2). */

export const HISTORY_MAX_AGENT_ID_CHARS = 64;
export const HISTORY_MAX_TEXT_CHARS = 8192;
export const HISTORY_LIST_LIMIT = 200;
export const HISTORY_AGENT_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

export type HistoryRow = {
  id: number;
  workspaceId: string;
  agentId: string;
  text: string;
  createdAt: number;
};

/** Mirrors the backend workspace-id rule (1–64 ASCII letters, digits, - or _). */
export function validateHistoryWorkspaceId(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Connect a workspace to load session history.');
  const value = raw.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error('Workspace ID must be 1–64 letters, numbers, - or _.');
  }
  return value;
}

export function validateHistoryAgentId(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Select an agent to load session history.');
  const value = raw.trim();
  if (!value) throw new Error('Select an agent to load session history.');
  if (value.length > HISTORY_MAX_AGENT_ID_CHARS || !HISTORY_AGENT_ID_PATTERN.test(value)) {
    throw new Error(`Agent ID must be 1–${HISTORY_MAX_AGENT_ID_CHARS} safe identifier characters.`);
  }
  return value;
}

export function validateHistoryText(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Write a session note to save.');
  const value = raw.trim();
  if (!value) throw new Error('Write a session note to save.');
  if (value.length > HISTORY_MAX_TEXT_CHARS) {
    throw new Error(`Session notes must be ${HISTORY_MAX_TEXT_CHARS} characters or fewer.`);
  }
  if (value.includes('\0')) throw new Error('Session notes must not contain NUL.');
  return value;
}

function parseHistoryRowOrNull(value: unknown, expectedWorkspaceId?: string): HistoryRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'number' || !Number.isFinite(record.id) ||
    typeof record.workspaceId !== 'string' || !record.workspaceId || record.workspaceId.length > 64 ||
    typeof record.agentId !== 'string' || !record.agentId || record.agentId.length > HISTORY_MAX_AGENT_ID_CHARS ||
    typeof record.text !== 'string' || record.text.includes('\0') ||
    typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)
  ) {
    return null;
  }
  if (expectedWorkspaceId !== undefined && record.workspaceId !== expectedWorkspaceId) return null;
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    agentId: record.agentId,
    text: record.text.length > HISTORY_MAX_TEXT_CHARS
      ? `${record.text.slice(0, HISTORY_MAX_TEXT_CHARS - 1)}…`
      : record.text,
    createdAt: record.createdAt,
  };
}

/** Parses history_add's returned row and rejects rows from another workspace. */
export function parseHistoryRow(value: unknown, workspaceId: string): HistoryRow {
  const row = parseHistoryRowOrNull(value, workspaceId);
  if (!row) throw new Error('The backend returned a malformed session history row.');
  return row;
}

/** Parses history_list output; rows from any other workspace are dropped defensively. */
export function parseHistoryRows(value: unknown, workspaceId: string, limit = HISTORY_LIST_LIMIT): HistoryRow[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed session history list.');
  const rows = value
    .map(item => parseHistoryRowOrNull(item, workspaceId))
    .filter((row): row is HistoryRow => row !== null);
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.floor(limit))) : HISTORY_LIST_LIMIT;
  return rows.slice(0, safeLimit);
}

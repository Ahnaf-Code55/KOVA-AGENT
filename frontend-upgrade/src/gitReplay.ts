/** Frontend contracts for git diff, checkpoints diff and replay history (Issue #250, §21.4). */

export const CHECKPOINT_DIFF_FILE_LIMIT = 500;
export const REPLAY_EVENT_LIMIT = 200;
export const MAX_DIFF_SUMMARY_CHARS = 512 * 1024;
export const MAX_REPLAY_EVENT_TEXT_CHARS = 2000;
export const MAX_REPLAY_EVENT_JSON_CHARS = 32 * 1024;

export type GitDiffSummary = {
  ok: boolean;
  cwd: string;
  status: string;
  diff: string;
  truncated: boolean;
};

export type CheckpointDiffFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange' | 'binary';
  added: number;
  removed: number;
};

export type CheckpointDiff = {
  id: string;
  commit: string;
  files: CheckpointDiffFile[];
  insertions: number;
  deletions: number;
  fileCount: number;
  truncated: boolean;
  identical: boolean;
};

export type ReplayDocument = {
  events: unknown[];
  total: number;
  truncated: boolean;
};

const DIFF_STATUSES = new Set(['added', 'modified', 'deleted', 'renamed', 'typechange', 'binary']);

export function parseGitDiffSummary(value: unknown): GitDiffSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed diff summary.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.ok !== 'boolean' ||
    typeof record.cwd !== 'string' ||
    typeof record.status !== 'string' ||
    typeof record.diff !== 'string' ||
    typeof record.truncated !== 'boolean'
  ) {
    throw new Error('The backend returned a malformed diff summary.');
  }
  let diff = record.diff;
  let truncated = record.truncated;
  if (diff.length > MAX_DIFF_SUMMARY_CHARS) {
    diff = diff.slice(0, MAX_DIFF_SUMMARY_CHARS);
    truncated = true;
  }
  return {
    ok: record.ok,
    cwd: record.cwd,
    status: record.status,
    diff,
    truncated,
  };
}

export function parseCheckpointDiff(value: unknown, limit = CHECKPOINT_DIFF_FILE_LIMIT): CheckpointDiff {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed checkpoint diff.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' || !record.id ||
    typeof record.commit !== 'string' || !record.commit ||
    !Array.isArray(record.files) ||
    typeof record.insertions !== 'number' || !Number.isFinite(record.insertions) || record.insertions < 0 ||
    typeof record.deletions !== 'number' || !Number.isFinite(record.deletions) || record.deletions < 0 ||
    typeof record.fileCount !== 'number' || !Number.isInteger(record.fileCount) || record.fileCount < 0 ||
    typeof record.truncated !== 'boolean' ||
    typeof record.identical !== 'boolean'
  ) {
    throw new Error('The backend returned a malformed checkpoint diff.');
  }
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(CHECKPOINT_DIFF_FILE_LIMIT, Math.floor(limit))) : CHECKPOINT_DIFF_FILE_LIMIT;
  const files: CheckpointDiffFile[] = [];
  for (const item of record.files) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('The backend returned a malformed checkpoint diff file entry.');
    }
    const file = item as Record<string, unknown>;
    if (
      typeof file.path !== 'string' || file.path.includes('\0') ||
      typeof file.status !== 'string' || !DIFF_STATUSES.has(file.status) ||
      typeof file.added !== 'number' || !Number.isFinite(file.added) || file.added < 0 ||
      typeof file.removed !== 'number' || !Number.isFinite(file.removed) || file.removed < 0
    ) {
      throw new Error('The backend returned a malformed checkpoint diff file entry.');
    }
    if (files.length >= safeLimit) break;
    files.push({
      path: file.path,
      status: file.status as CheckpointDiffFile['status'],
      added: file.added,
      removed: file.removed,
    });
  }
  const fileCount = Math.max(record.fileCount as number, record.files.length);
  return {
    id: record.id,
    commit: record.commit,
    files,
    insertions: record.insertions,
    deletions: record.deletions,
    fileCount,
    truncated: Boolean(record.truncated) || files.length < record.files.length || fileCount > files.length,
    identical: record.identical,
  };
}

/** Parses replay_read/replay_append output (`{ events: [...] }`), bounded to the newest 200. */
export function parseReplayDocument(value: unknown, limit = REPLAY_EVENT_LIMIT): ReplayDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned malformed replay history.');
  }
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.events)) {
    throw new Error('The backend returned malformed replay history.');
  }
  const total = record.events.length;
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(REPLAY_EVENT_LIMIT, Math.floor(limit))) : REPLAY_EVENT_LIMIT;
  const events = total > safeLimit ? record.events.slice(total - safeLimit) : [...record.events];
  return { events, total, truncated: total > events.length };
}

export function formatReplayEvent(event: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(event, null, 2) ?? String(event);
  } catch {
    return '[unserializable event]';
  }
  return text.length > MAX_REPLAY_EVENT_TEXT_CHARS
    ? `${text.slice(0, MAX_REPLAY_EVENT_TEXT_CHARS - 1)}…`
    : text;
}

/** Validates one replay event entered as JSON before replay_append. */
export function validateReplayEventText(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Enter a replay event as JSON.');
  if (raw.length > MAX_REPLAY_EVENT_JSON_CHARS) throw new Error('Replay event JSON is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Replay event must be valid JSON.');
  }
  const serialized = JSON.stringify(parsed);
  if (serialized.length > MAX_REPLAY_EVENT_JSON_CHARS) throw new Error('Replay event JSON is too large.');
  return parsed;
}

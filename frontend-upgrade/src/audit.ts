export type AuditEntry = {
  id: string;
  timestampMs: number;
  category: string;
  action: string;
  actor: string;
  detail: unknown;
};

export type AuditStats = {
  totalEvents: number;
  earliestMs: number | null;
  latestMs: number | null;
  byCategory: Record<string, number>;
};

export const MALFORMED_AUDIT_ENTRY = 'The backend returned a malformed audit entry.';
export const MALFORMED_AUDIT_STATS = 'The backend returned malformed audit stats.';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isAuditEntry(value: unknown): value is AuditEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return isNonEmptyString(entry.id) &&
    typeof entry.timestampMs === 'number' &&
    Number.isSafeInteger(entry.timestampMs) &&
    entry.timestampMs >= 0 &&
    isNonEmptyString(entry.category) &&
    isNonEmptyString(entry.action) &&
    typeof entry.actor === 'string' &&
    Object.prototype.hasOwnProperty.call(entry, 'detail');
}

export function isAuditStats(value: unknown): value is AuditStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const stats = value as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(stats, 'totalEvents')) return false;
  if (!Object.prototype.hasOwnProperty.call(stats, 'earliestMs')) return false;
  if (!Object.prototype.hasOwnProperty.call(stats, 'latestMs')) return false;
  if (typeof stats.totalEvents !== 'number' || !Number.isSafeInteger(stats.totalEvents) || stats.totalEvents < 0) return false;
  if (stats.earliestMs !== null &&
    (typeof stats.earliestMs !== 'number' || !Number.isSafeInteger(stats.earliestMs) || stats.earliestMs < 0)) return false;
  if (stats.latestMs !== null &&
    (typeof stats.latestMs !== 'number' || !Number.isSafeInteger(stats.latestMs) || stats.latestMs < 0)) return false;
  if (!stats.byCategory || typeof stats.byCategory !== 'object' || Array.isArray(stats.byCategory)) return false;
  const byCategory = stats.byCategory as Record<string, unknown>;
  for (const [key, count] of Object.entries(byCategory)) {
    if (typeof key !== 'string' || key.trim().length === 0) return false;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return false;
  }
  return true;
}

export function parseAuditList(value: unknown): AuditEntry[] {
  if (!Array.isArray(value) || !value.every(isAuditEntry)) throw new Error(MALFORMED_AUDIT_ENTRY);
  return value.map((entry) => ({
    id: entry.id,
    timestampMs: entry.timestampMs,
    category: entry.category,
    action: entry.action,
    actor: entry.actor,
    detail: entry.detail,
  }));
}

export function parseAuditStats(value: unknown): AuditStats {
  if (!isAuditStats(value)) throw new Error(MALFORMED_AUDIT_STATS);
  const stats = value as AuditStats;
  return {
    totalEvents: stats.totalEvents,
    earliestMs: stats.earliestMs ?? null,
    latestMs: stats.latestMs ?? null,
    byCategory: { ...stats.byCategory },
  };
}

export function filterAuditEntries(entries: AuditEntry[], category: string | null): AuditEntry[] {
  const filter = (category ?? '').trim().toLowerCase();
  if (!filter) return [...entries];
  return entries.filter((entry) => entry.category.toLowerCase() === filter);
}

export function auditCategories(entries: AuditEntry[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    const key = entry.category.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry.category);
  }
  return result.sort((a, b) => a.localeCompare(b));
}

export function formatAuditTimestamp(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0) return '—';
  try {
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? '—' : date.toISOString();
  } catch {
    return '—';
  }
}

export function buildExportFilename(now: number = Date.now()): string {
  let date: Date;
  try {
    date = new Date(now);
    if (Number.isNaN(date.getTime())) date = new Date();
  } catch {
    date = new Date();
  }
  const safe = date.toISOString().replace(/[:.]/g, '-');
  return `audit-${safe}.jsonl`;
}

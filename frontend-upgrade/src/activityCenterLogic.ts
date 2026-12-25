import { truncateText } from './stressLimits.ts';

export const ACTIVITY_MAX_ITEMS = 50;
export const ACTIVITY_TITLE_MAX_CHARS = 64;
export const ACTIVITY_DETAIL_MAX_CHARS = 140;
export const ACTIVITY_ANNOUNCEMENT_MAX_CHARS = 200;
export const ACTIVITY_ERROR_MAX_CHARS = 200;

export type ActivitySeverity = 'info' | 'warn' | 'critical';
export type ActivitySource = 'sse' | 'relay' | 'governor' | 'budget' | 'runner' | 'harness';

export type ActivityItem = {
  id: string;
  seq: number;
  ts: number;
  severity: ActivitySeverity;
  source: ActivitySource;
  title: string;
  detail: string;
  targetScreen: string;
};

// Strip ASCII/Unicode control characters plus invisible format characters
// (bidi overrides, zero-width characters) so backend text cannot spoof UI.
const CONTROL_AND_FORMAT_CHARS = /[\p{Cc}\p{Cf}]/gu;
const MAX_TIMESTAMP_MS = 8.64e15;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const safeMax = Number.isFinite(maxLen) ? Math.max(0, Math.min(10_000, Math.floor(maxLen))) : 0;
  if (safeMax === 0) return '';
  // Bound the raw input before running regex replacements on oversized payloads.
  const inputCap = safeMax * 4 + 64;
  const bounded = raw.length > inputCap ? raw.slice(0, inputCap) : raw;
  const cleaned = bounded
    .replace(CONTROL_AND_FORMAT_CHARS, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return truncateText(cleaned, safeMax);
}

export function targetScreenForSource(source: ActivitySource): string {
  switch (source) {
    case 'relay':
      return 'Relay chat';
    case 'governor':
    case 'budget':
      return 'Governor';
    case 'runner':
    case 'harness':
      return 'Swarm graph';
    case 'sse':
    default:
      return 'Live dashboard';
  }
}

export function mapEventToActivity(value: unknown): ActivityItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const seqRaw = r.seq ?? r.id;
  if (typeof seqRaw !== 'number' || !Number.isSafeInteger(seqRaw) || seqRaw < 0) return null;
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts) || Math.abs(r.ts) > MAX_TIMESTAMP_MS) return null;
  const kind = cleanText(r.kind, ACTIVITY_TITLE_MAX_CHARS) || 'event';
  const actor = cleanText(r.actor, ACTIVITY_TITLE_MAX_CHARS) || 'system';
  const payload = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
    ? (r.payload as Record<string, unknown>)
    : {};

  const sevRaw = cleanText(r.severity ?? payload.severity, 16).toLowerCase();
  const severity: ActivitySeverity =
    sevRaw === 'critical' || sevRaw === 'tripped' || kind.includes('tripped') || kind.includes('stopped') || kind.includes('failed')
      ? 'critical'
      : sevRaw === 'warn' || sevRaw === 'warning' || kind.includes('alert') || kind.includes('warn') || kind.includes('retry')
        ? 'warn'
        : 'info';

  const srcRaw = cleanText(r.source ?? payload.source, 24).toLowerCase();
  const validSources: ActivitySource[] = ['sse', 'relay', 'governor', 'budget', 'runner', 'harness'];
  const source: ActivitySource = validSources.includes(srcRaw as ActivitySource)
    ? (srcRaw as ActivitySource)
    : kind.includes('relay') || actor.includes('relay')
      ? 'relay'
      : kind.includes('budget') || kind.includes('usage')
        ? 'budget'
        : kind.includes('breaker') || kind.includes('reflect')
          ? 'governor'
          : kind.includes('task_') || kind.includes('retry_')
            ? 'runner'
            : kind.includes('lease') || kind.includes('handoff') || kind.includes('worktree')
              ? 'harness'
              : 'sse';

  const title = kind.replaceAll('_', ' ');
  const detail = cleanText(payload.reason ?? payload.taskId ?? actor, ACTIVITY_DETAIL_MAX_CHARS) || actor;

  return {
    id: `act-${seqRaw}`,
    seq: seqRaw,
    ts: r.ts,
    severity,
    source,
    title,
    detail,
    targetScreen: targetScreenForSource(source),
  };
}

/** Deduplicates by sequence ID, keeps newest-first, caps at ACTIVITY_MAX_ITEMS. */
export function mergeActivityItems(
  current: ActivityItem[],
  incoming: ActivityItem[],
  limit = ACTIVITY_MAX_ITEMS,
): ActivityItem[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(500, Math.floor(limit))) : 0;
  const bySeq = new Map<number, ActivityItem>();
  for (const item of current) bySeq.set(item.seq, item);
  for (const item of incoming) bySeq.set(item.seq, item);
  return [...bySeq.values()]
    .sort((a, b) => b.ts - a.ts || b.seq - a.seq)
    .slice(0, safeLimit);
}

/**
 * Maps and bounds a raw backend batch without sanitizing/rendering an
 * arbitrarily large array. The backend returns events oldest-first, so keep
 * only the newest `limit` candidates before mapping.
 */
export function mapActivityBatch(raw: unknown, limit = ACTIVITY_MAX_ITEMS): ActivityItem[] {
  if (!Array.isArray(raw)) return [];
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.min(500, Math.floor(limit))) : 0;
  if (safeLimit === 0) return [];
  const bounded = raw.length > safeLimit ? raw.slice(-safeLimit) : raw;
  const mapped: ActivityItem[] = [];
  for (const entry of bounded) {
    const item = mapEventToActivity(entry);
    if (item) mapped.push(item);
  }
  return mergeActivityItems([], mapped, safeLimit);
}

export function countUnreadActivities(items: ActivityItem[], lastReadSeq: number): number {
  return items.filter(i => i.seq > lastReadSeq).length;
}

/** Builds a short, sanitized announcement for a screen-reader live region. */
export function buildActivityAnnouncement(newItems: ActivityItem[]): string {
  if (!Array.isArray(newItems) || newItems.length === 0) return '';
  const sorted = [...newItems].filter(Boolean).sort((a, b) => b.ts - a.ts || b.seq - a.seq);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) {
    const item = sorted[0];
    return truncateText(
      `New ${item.severity} ${item.source} activity: ${item.title}. ${item.detail}`,
      ACTIVITY_ANNOUNCEMENT_MAX_CHARS,
    );
  }
  const latest = sorted[0];
  return truncateText(
    `${sorted.length} new activity items. Latest: ${latest.title}.`,
    ACTIVITY_ANNOUNCEMENT_MAX_CHARS,
  );
}

/** Sanitizes and caps backend/network error text before rendering it. */
export function formatActivityError(reason: unknown): string {
  const raw = reason instanceof Error
    ? reason.message
    : typeof reason === 'string'
      ? reason
      : '';
  return cleanText(raw, ACTIVITY_ERROR_MAX_CHARS) || 'Unable to load recent activity.';
}

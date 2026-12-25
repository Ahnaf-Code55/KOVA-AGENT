export const ACTIVITY_MAX_ITEMS = 50;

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

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS, '').replace(/[<>]/g, '').trim().slice(0, maxLen);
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
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts)) return null;
  const kind = cleanText(r.kind, 64) || 'event';
  const actor = cleanText(r.actor, 64) || 'system';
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
  const detail = cleanText(payload.reason ?? payload.taskId ?? actor, 140) || actor;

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
  const bySeq = new Map<number, ActivityItem>();
  for (const item of current) bySeq.set(item.seq, item);
  for (const item of incoming) bySeq.set(item.seq, item);
  return [...bySeq.values()]
    .sort((a, b) => b.ts - a.ts || b.seq - a.seq)
    .slice(0, Math.max(0, limit));
}

export function countUnreadActivities(items: ActivityItem[], lastReadSeq: number): number {
  return items.filter(i => i.seq > lastReadSeq).length;
}

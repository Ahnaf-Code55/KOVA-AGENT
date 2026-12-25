/** Shared hard bounds for stress-safe rendering across operational screens. */
export const EVAL_HISTORY_LIMIT = 50;
export const GOVERNOR_REFLECTION_LIMIT = 25;
export const DIAGNOSTICS_ROW_LIMIT = 100;
export const DIAGNOSTICS_BUCKET_LIMIT = 50;
export const DIAGNOSTICS_HARNESS_LIMIT = 100;
export const CHECKPOINT_LIST_LIMIT = 100;
export const CHECKPOINT_LABEL_MAX_CHARS = 160;

export type BoundedList<T> = {
  items: T[];
  total: number;
  hidden: number;
  truncated: boolean;
};

/** Caps a list to a bounded display slice while preserving the original total. */
export function capList<T>(items: T[], limit: number): BoundedList<T> {
  if (!Array.isArray(items)) return { items: [], total: 0, hidden: 0, truncated: false };
  const safeLimit = Number.isFinite(limit)
    ? Math.max(0, Math.min(1000, Math.floor(limit)))
    : 0;
  const total = items.length;
  if (total <= safeLimit) {
    return { items, total, hidden: 0, truncated: false };
  }
  return {
    items: items.slice(0, safeLimit),
    total,
    hidden: total - safeLimit,
    truncated: true,
  };
}

/** Character-safe truncation (never splits surrogate pairs) with an ellipsis. */
export function truncateText(value: string, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const safeMax = Number.isFinite(maxChars)
    ? Math.max(0, Math.min(1_000_000, Math.floor(maxChars)))
    : 0;
  if (safeMax === 0) return '';
  const chars = Array.from(value);
  if (chars.length <= safeMax) return value;
  if (safeMax === 1) return '…';
  return `${chars.slice(0, safeMax - 1).join('')}…`;
}

export type DetailPreview = {
  text: string;
  truncated: boolean;
};

/** Serializes and bounds audit detail previews for safe DOM rendering. */
export function detailPreview(value: unknown, maxChars = 4000): DetailPreview {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2) ?? String(value);
  } catch {
    text = '[unserializable detail]';
  }
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: truncateText(text, maxChars), truncated: true };
}

export type CheckpointRecord = {
  id: string;
  commit: string;
  label: string;
  createdAt: number;
};

/** Validates checkpoint_list output and truncates legacy oversized labels. */
export function parseCheckpointList(value: unknown): CheckpointRecord[] {
  if (!Array.isArray(value)) {
    throw new Error('The backend returned a malformed checkpoint list.');
  }
  const out: CheckpointRecord[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      !record.id ||
      record.id.length > 128 ||
      typeof record.commit !== 'string' ||
      !record.commit ||
      record.commit.length > 128 ||
      typeof record.label !== 'string' ||
      typeof record.createdAt !== 'number' ||
      !Number.isFinite(record.createdAt)
    ) {
      continue;
    }
    out.push({
      id: record.id,
      commit: record.commit,
      label: truncateText(record.label, CHECKPOINT_LABEL_MAX_CHARS),
      createdAt: record.createdAt,
    });
  }
  return out;
}

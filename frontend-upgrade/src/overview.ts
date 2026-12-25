export type UsageRecord = {
  id: string;
  workspaceId: string;
  agentId: string;
  model: string;
  taskId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  createdAt: number;
};

export type UsageBucket = {
  key: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
};

export type UsageSummary = {
  workspaceId: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  cacheHitPct: number;
  totalCostUsd: number;
  estimatedCacheSavingsUsd?: number;
  byAgent: UsageBucket[];
  byModel: UsageBucket[];
};

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isInteger(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isUsageBucket(value: unknown): value is UsageBucket {
  if (!value || typeof value !== 'object') return false;
  const bucket = value as Record<string, unknown>;
  return isNonEmptyString(bucket.key) &&
    isNonNegativeInteger(bucket.turns) &&
    isNonNegativeInteger(bucket.inputTokens) &&
    isNonNegativeInteger(bucket.outputTokens) &&
    isNonNegativeInteger(bucket.cacheReadTokens) &&
    isNonNegativeFinite(bucket.costUsd);
}

export function isUsageRecord(value: unknown): value is UsageRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return isNonEmptyString(record.id) &&
    isNonEmptyString(record.workspaceId) &&
    isNonEmptyString(record.agentId) &&
    isNonEmptyString(record.model) &&
    typeof record.taskId === 'string' &&
    isNonNegativeInteger(record.inputTokens) &&
    isNonNegativeInteger(record.outputTokens) &&
    isNonNegativeInteger(record.cacheReadTokens) &&
    isNonNegativeFinite(record.costUsd) &&
    typeof record.createdAt === 'number' &&
    Number.isFinite(record.createdAt);
}

export function isUsageSummary(value: unknown): value is UsageSummary {
  if (!value || typeof value !== 'object') return false;
  const summary = value as Record<string, unknown>;
  return isNonEmptyString(summary.workspaceId) &&
    isNonNegativeInteger(summary.turns) &&
    isNonNegativeInteger(summary.inputTokens) &&
    isNonNegativeInteger(summary.outputTokens) &&
    isNonNegativeInteger(summary.cacheReadTokens) &&
    isNonNegativeInteger(summary.totalTokens) &&
    isNonNegativeFinite(summary.cacheHitPct) &&
    isNonNegativeFinite(summary.totalCostUsd) &&
    (summary.estimatedCacheSavingsUsd === undefined ||
      isNonNegativeFinite(summary.estimatedCacheSavingsUsd)) &&
    Array.isArray(summary.byAgent) &&
    summary.byAgent.every(isUsageBucket) &&
    Array.isArray(summary.byModel) &&
    summary.byModel.every(isUsageBucket);
}

export function usageRecordTokens(record: UsageRecord): number {
  return record.inputTokens + record.outputTokens + record.cacheReadTokens;
}

export function sortUsageRecords(records: UsageRecord[]): UsageRecord[] {
  return [...records].sort(
    (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id),
  );
}

export function formatOverviewTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

/** Stable header date for the overview screens; falls back cleanly for bad input. */
export function formatOverviewDate(ms: number = Date.now()): string {
  const value = new Date(ms);
  if (Number.isNaN(value.getTime())) return 'Today';
  return value.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export type UsageBreakdownRow = {
  key: string;
  turns: number;
  tokens: number;
  costUsd: number;
  sharePct: number;
};

/** Sort usage buckets for the compact breakdown bars and compute token share. */
export function usageBreakdown(buckets: UsageBucket[]): UsageBreakdownRow[] {
  const rows = buckets.map((bucket) => ({
    key: bucket.key,
    turns: bucket.turns,
    tokens: bucket.inputTokens + bucket.outputTokens + bucket.cacheReadTokens,
    costUsd: bucket.costUsd,
  }));
  const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const totalTurns = rows.reduce((sum, row) => sum + row.turns, 0);
  const useTokens = totalTokens > 0;
  const weight = useTokens ? totalTokens : totalTurns;
  return rows
    .map((row) => ({
      ...row,
      sharePct: weight > 0 ? Math.round(((useTokens ? row.tokens : row.turns) / weight) * 1000) / 10 : 0,
    }))
    .sort((a, b) =>
      b.turns - a.turns ||
      b.tokens - a.tokens ||
      a.key.localeCompare(b.key));
}

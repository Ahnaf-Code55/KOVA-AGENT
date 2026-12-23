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

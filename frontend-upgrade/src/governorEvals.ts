export type BreakerState = 'closed' | 'open' | 'half_open';

export type AgentBreaker = {
  agentId: string;
  state: BreakerState;
  consecutiveFailures: number;
  maxFailures: number;
  openedAtMs: number | null;
  cooldownMs: number;
  updatedAtMs: number;
};

export type ReflectionEntry = {
  id: string;
  taskId: string;
  agentId: string;
  domain: string;
  outcome: string;
  lesson: string;
  createdAt: number;
};

export type BudgetConfig = {
  maxTurns: number;
  maxMinutes: number;
  maxCostUsd: number;
};

export type BudgetCheckResult = {
  allowed: boolean;
  status: string;
  remainingTurns: number;
  remainingMinutes: number;
  remainingCostUsd: number;
  reason: string;
};

export type CliStatus = {
  name: string;
  available: boolean;
};

export type EvalCaseResult = {
  name: string;
  ok: boolean;
  durationMs: number;
  detail: string;
};

export type EvalRun = {
  id: string;
  label: string;
  repoCwd: string;
  ranAt: number;
  passed: number;
  total: number;
  passRatePct: number;
  durationMs: number;
  repoMapBytes: number;
  trimSavedPct: number;
  cases: EvalCaseResult[];
};

export type EvalComparison = {
  baseId: string;
  candidateId: string;
  passRateDeltaPct: number;
  durationDeltaMs: number;
  repoMapBytesDelta: number;
  trimSavedDeltaPct: number;
};

export type ContextBenchmark = {
  repoCwd: string;
  filesScanned: number;
  repoMapBytes: number;
  firstCallMs: number;
  cachedCallMs: number;
  secondCallWasCached: boolean;
  trimSavedPct: number;
};

export type CandidateProbe = {
  id: string;
  passRatePct: number;
  durationMs: number;
  costUsd: number;
  note: string;
};

export type ContrastiveDecision = {
  winnerId: string | null;
  improved: boolean;
  passRateDeltaPct: number;
  costDeltaUsd: number;
  reason: string;
};

export function contrastivePayload(runs: EvalRun[], baselineId: string, candidateIds: string[], costs: Record<string, string>) {
  const ids = [baselineId, ...candidateIds];
  if (!candidateIds.length || new Set(ids).size !== ids.length) return null;
  const probes: CandidateProbe[] = [];
  for (const id of ids) {
    const run = runs.find(r => r.id === id);
    const raw = costs[id]?.trim();
    const costUsd = raw ? Number(raw) : NaN;
    if (!run || !Number.isFinite(costUsd) || costUsd < 0 ||
      !Number.isFinite(run.passRatePct) || run.passRatePct < 0 || run.passRatePct > 100 ||
      !Number.isSafeInteger(run.durationMs) || run.durationMs < 0) return null;
    probes.push({ id, passRatePct: run.passRatePct, durationMs: run.durationMs, costUsd, note: run.label });
  }
  return { baseline: probes[0], candidates: probes.slice(1) };
}

export function isContrastiveDecision(value: unknown, candidateIds: string[]): value is ContrastiveDecision {
  if (!value || typeof value !== 'object') return false;
  const d = value as Record<string, unknown>;
  return typeof d.improved === 'boolean' &&
    (d.improved ? typeof d.winnerId === 'string' && candidateIds.includes(d.winnerId) : d.winnerId === null) &&
    typeof d.passRateDeltaPct === 'number' && Number.isFinite(d.passRateDeltaPct) &&
    typeof d.costDeltaUsd === 'number' && Number.isFinite(d.costDeltaUsd) &&
    typeof d.reason === 'string';
}

export function isBreakerState(value: unknown): value is BreakerState {
  return value === 'closed' || value === 'open' || value === 'half_open';
}

export function isAgentBreaker(value: unknown): value is AgentBreaker {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  return typeof b.agentId === 'string' &&
    b.agentId.length > 0 &&
    isBreakerState(b.state) &&
    typeof b.consecutiveFailures === 'number' &&
    typeof b.maxFailures === 'number' &&
    (b.openedAtMs === null || b.openedAtMs === undefined || typeof b.openedAtMs === 'number') &&
    typeof b.cooldownMs === 'number' &&
    typeof b.updatedAtMs === 'number';
}

export function isReflectionEntry(value: unknown): value is ReflectionEntry {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'string' &&
    typeof r.taskId === 'string' &&
    typeof r.agentId === 'string' &&
    typeof r.domain === 'string' &&
    typeof r.outcome === 'string' &&
    typeof r.lesson === 'string' &&
    typeof r.createdAt === 'number';
}

export function isCliStatus(value: unknown): value is CliStatus {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return typeof c.name === 'string' && typeof c.available === 'boolean';
}

export function parseBudgetConfig(value: unknown): BudgetConfig {
  const obj = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    maxTurns: typeof obj.maxTurns === 'number' && Number.isFinite(obj.maxTurns) ? obj.maxTurns : 40,
    maxMinutes: typeof obj.maxMinutes === 'number' && Number.isFinite(obj.maxMinutes) ? obj.maxMinutes : 30,
    maxCostUsd: typeof obj.maxCostUsd === 'number' && Number.isFinite(obj.maxCostUsd) ? obj.maxCostUsd : 5,
  };
}

export function isBudgetCheckResult(value: unknown): value is BudgetCheckResult {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.allowed === 'boolean' &&
    typeof r.status === 'string' &&
    typeof r.remainingTurns === 'number' &&
    typeof r.remainingMinutes === 'number' &&
    typeof r.remainingCostUsd === 'number' &&
    typeof r.reason === 'string';
}

export function isEvalCaseResult(value: unknown): value is EvalCaseResult {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return typeof c.name === 'string' &&
    typeof c.ok === 'boolean' &&
    typeof c.durationMs === 'number' &&
    typeof c.detail === 'string';
}

export function isEvalRun(value: unknown): value is EvalRun {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'string' &&
    typeof r.label === 'string' &&
    typeof r.repoCwd === 'string' &&
    typeof r.ranAt === 'number' &&
    typeof r.passed === 'number' &&
    typeof r.total === 'number' &&
    typeof r.passRatePct === 'number' &&
    typeof r.durationMs === 'number' &&
    typeof r.repoMapBytes === 'number' &&
    typeof r.trimSavedPct === 'number' &&
    Array.isArray(r.cases) &&
    r.cases.every(isEvalCaseResult);
}

export function isEvalComparison(value: unknown): value is EvalComparison {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return typeof c.baseId === 'string' &&
    typeof c.candidateId === 'string' &&
    typeof c.passRateDeltaPct === 'number' &&
    typeof c.durationDeltaMs === 'number' &&
    typeof c.repoMapBytesDelta === 'number' &&
    typeof c.trimSavedDeltaPct === 'number';
}

export function isContextBenchmark(value: unknown): value is ContextBenchmark {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  return typeof b.repoCwd === 'string' &&
    typeof b.filesScanned === 'number' &&
    typeof b.repoMapBytes === 'number' &&
    typeof b.firstCallMs === 'number' &&
    typeof b.cachedCallMs === 'number' &&
    typeof b.secondCallWasCached === 'boolean' &&
    typeof b.trimSavedPct === 'number';
}

export function formatDelta(value: number, suffix = '', digits = 1): string {
  const fixed = Number.isInteger(value) && digits === 0 ? String(value) : value.toFixed(digits);
  return `${value > 0 ? '+' : ''}${fixed}${suffix}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatEpochMs(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? 'Unknown time' : d.toLocaleString();
}

export type RequestGate = {
  next(): number;
  isCurrent(token: number): boolean;
  invalidate(): void;
};

/**
 * Orders overlapping async requests so only the most recently issued one is
 * allowed to write to UI state. Older delayed responses become no-ops.
 */
export function createRequestGate(): RequestGate {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    isCurrent(token: number) {
      return token === latest;
    },
    invalidate() {
      latest += 1;
    },
  };
}

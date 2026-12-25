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
  outlineFirstCallMs?: number;
  outlineCachedCallMs?: number;
  outlineSecondCallWasCached?: boolean;
  outlineBytes?: number;
  outlineSavedPct?: number;
};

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
    typeof b.trimSavedPct === 'number' &&
    (b.outlineFirstCallMs === undefined || typeof b.outlineFirstCallMs === 'number') &&
    (b.outlineCachedCallMs === undefined || typeof b.outlineCachedCallMs === 'number') &&
    (b.outlineSecondCallWasCached === undefined || typeof b.outlineSecondCallWasCached === 'boolean') &&
    (b.outlineBytes === undefined || typeof b.outlineBytes === 'number') &&
    (b.outlineSavedPct === undefined || typeof b.outlineSavedPct === 'number');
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

// ---------------------------------------------------------------------------
// Retry Handoff Packet types + validators (issue #197)
// ---------------------------------------------------------------------------

export type RetryHandoffPacket = {
  attempt: number;
  maxAttempts: number;
  recommendedModel: string | null;
  reflectionLessons: string[];
  diagnostics: string;
  summary: string;
};

export type RunnerRetryPlanResult = {
  shouldRetry: boolean;
  attempt: number;
  maxAttempts: number;
  reason: string;
  reflections: ReflectionEntry[];
  route: Record<string, unknown> | null;
  handoffPacket?: RetryHandoffPacket;
};

export type ScheduledMission = {
  id: string;
  name: string;
  prompt: string;
  schedule: Record<string, unknown>;
  target: string;
  paused: boolean;
  nextRunMs: number;
  updatedAt: number;
};

export type ScheduleParseResult = {
  raw: string;
  kind: string;
  intervalSecs: number | null;
  hour: number | null;
  minute: number | null;
  weekday: number | null;
  summary: string;
};

export const SCHEDULER_MISSION_CAP = 64;
export const SCHEDULER_ID_MAX = 64;
export const SCHEDULER_NAME_MAX = 80;
export const SCHEDULER_PROMPT_MAX = 2000;
export const SCHEDULER_TARGET_MAX = 64;
const SCHEDULER_ID_RE = /^[A-Za-z0-9_-]+$/;
const SCHEDULER_TARGET_RE = /^(?:notification|relay:[A-Za-z0-9_-]+|job_queue)$/;

export function isSchedulerMissionId(value: string): boolean {
  return value.length > 0 && value.length <= SCHEDULER_ID_MAX && SCHEDULER_ID_RE.test(value);
}

export function isSchedulerTarget(value: string): boolean {
  return value.length > 0 && value.length <= SCHEDULER_TARGET_MAX && SCHEDULER_TARGET_RE.test(value);
}

function isRetryHandoffPacket(value: unknown): value is RetryHandoffPacket {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return typeof p.attempt === 'number' && Number.isFinite(p.attempt) && p.attempt >= 0 &&
    typeof p.maxAttempts === 'number' && Number.isFinite(p.maxAttempts) && p.maxAttempts >= 0 &&
    (p.recommendedModel === null || typeof p.recommendedModel === 'string') &&
    Array.isArray(p.reflectionLessons) && p.reflectionLessons.every((x: unknown) => typeof x === 'string') &&
    typeof p.diagnostics === 'string' &&
    typeof p.summary === 'string';
}

export function isRunnerRetryPlanResult(value: unknown): value is RunnerRetryPlanResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.shouldRetry === 'boolean' &&
    typeof r.attempt === 'number' && Number.isFinite(r.attempt) && r.attempt >= 0 &&
    typeof r.maxAttempts === 'number' && Number.isFinite(r.maxAttempts) && r.maxAttempts >= 0 &&
    typeof r.reason === 'string' &&
    Array.isArray(r.reflections) && r.reflections.every(isReflectionEntry) &&
    (r.route === null || typeof r.route === 'object') &&
    (r.handoffPacket === undefined || isRetryHandoffPacket(r.handoffPacket));
}

export function isScheduledMission(value: unknown): value is ScheduledMission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  return typeof m.id === 'string' &&
    typeof m.name === 'string' &&
    typeof m.prompt === 'string' &&
    m.schedule !== null && typeof m.schedule === 'object' && !Array.isArray(m.schedule) &&
    typeof m.target === 'string' && isSchedulerTarget(m.target) &&
    typeof m.paused === 'boolean' &&
    typeof m.nextRunMs === 'number' && Number.isFinite(m.nextRunMs) && m.nextRunMs >= 0 &&
    typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) && m.updatedAt >= 0;
}

export function isScheduleParseResult(value: unknown): value is ScheduleParseResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.raw === 'string' &&
    typeof p.kind === 'string' && p.kind.length > 0 &&
    (p.intervalSecs === null || (typeof p.intervalSecs === 'number' && Number.isFinite(p.intervalSecs) && p.intervalSecs > 0)) &&
    (p.hour === null || (typeof p.hour === 'number' && Number.isFinite(p.hour) && p.hour >= 0 && p.hour <= 23)) &&
    (p.minute === null || (typeof p.minute === 'number' && Number.isFinite(p.minute) && p.minute >= 0 && p.minute <= 59)) &&
    (p.weekday === null || (typeof p.weekday === 'number' && Number.isFinite(p.weekday) && p.weekday >= 0 && p.weekday <= 6)) &&
    typeof p.summary === 'string' && p.summary.length > 0;
}

export function parseRunnerRetryPlanResult(value: unknown): RunnerRetryPlanResult {
  if (!isRunnerRetryPlanResult(value)) throw new Error('Malformed runner retry plan result.');
  return value as RunnerRetryPlanResult;
}

export function parseScheduledMissionList(value: unknown): ScheduledMission[] {
  if (!Array.isArray(value) || !value.every(isScheduledMission)) throw new Error('Malformed scheduled mission list.');
  return value as ScheduledMission[];
}

export function parseScheduleParseResult(value: unknown): ScheduleParseResult {
  if (!isScheduleParseResult(value)) throw new Error('Malformed schedule parse result.');
  return value as ScheduleParseResult;
}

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

// ---------------------------------------------------------------------------
// Smart Model Router types + validators
// ---------------------------------------------------------------------------

export type RouteTier = 'fast' | 'balanced' | 'frontier';

export type RouteConfig = {
  tier: RouteTier;
  priority: number;
  enabled: boolean;
  secretName?: string;
};

export type RouterConfig = {
  routes: Record<string, RouteConfig>;
};

export function parseRouterVaultNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(item => !item || typeof item !== 'object' ||
    typeof item.name !== 'string' || typeof item.present !== 'boolean')) {
    throw new Error('The vault returned a malformed secret list.');
  }
  return [...new Set(value.filter(item => item.present && /^[A-Za-z0-9_.-]{1,64}$/.test(item.name))
    .map(item => item.name as string))].sort();
}

export type RouterSelectResult = {
  selectedRoute: string;
  fallbackChain: string[];
  skippedProviders: string[];
  escalated: boolean;
  reason: string;
};

export type RouterEstimateResult = {
  model: string;
  route: string;
  tier: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
};

export type AgentCard = {
  agentId: string;
  skills: string[];
  healthy: boolean;
  currentLoad: number;
};

export type AgentCardMatchResult = {
  skill: string;
  winningAgent: string | null;
  candidates: AgentCard[];
  reason: string;
};

function isRouteTier(value: unknown): value is RouteTier {
  return value === 'fast' || value === 'balanced' || value === 'frontier';
}

export function isRouteConfig(value: unknown): value is RouteConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return isRouteTier(r.tier) &&
    typeof r.priority === 'number' &&
    Number.isFinite(r.priority) &&
    r.priority >= 0 &&
    typeof r.enabled === 'boolean' &&
    (r.secretName === undefined || r.secretName === null || typeof r.secretName === 'string');
}

export function isRouterConfig(value: unknown): value is RouterConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const routes = r.routes;
  if (!routes || typeof routes !== 'object' || Array.isArray(routes)) return false;
  const routeMap = routes as Record<string, unknown>;
  for (const [, v] of Object.entries(routeMap)) {
    if (!isRouteConfig(v)) return false;
  }
  return true;
}

export function isRouterSelectResult(value: unknown): value is RouterSelectResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.selectedRoute === 'string' &&
    Array.isArray(r.fallbackChain) && r.fallbackChain.every((x: unknown) => typeof x === 'string') &&
    Array.isArray(r.skippedProviders) && r.skippedProviders.every((x: unknown) => typeof x === 'string') &&
    typeof r.escalated === 'boolean' &&
    typeof r.reason === 'string';
}

export function isRouterEstimateResult(value: unknown): value is RouterEstimateResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.model === 'string' &&
    typeof r.route === 'string' &&
    typeof r.tier === 'string' &&
    typeof r.inputTokens === 'number' && Number.isFinite(r.inputTokens) && r.inputTokens >= 0 &&
    typeof r.outputTokens === 'number' && Number.isFinite(r.outputTokens) && r.outputTokens >= 0 &&
    typeof r.estimatedCostUsd === 'number' && Number.isFinite(r.estimatedCostUsd) && r.estimatedCostUsd >= 0;
}

export function isAgentCard(value: unknown): value is AgentCard {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return typeof c.agentId === 'string' &&
    Array.isArray(c.skills) && c.skills.every((x: unknown) => typeof x === 'string') &&
    typeof c.healthy === 'boolean' &&
    typeof c.currentLoad === 'number' && Number.isFinite(c.currentLoad) && c.currentLoad >= 0;
}

export function isAgentCardMatchResult(value: unknown): value is AgentCardMatchResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.skill === 'string' &&
    (r.winningAgent === null || typeof r.winningAgent === 'string') &&
    Array.isArray(r.candidates) && r.candidates.every(isAgentCard) &&
    typeof r.reason === 'string';
}

export function parseRouterConfig(value: unknown): RouterConfig {
  if (!isRouterConfig(value)) throw new Error('Malformed router config response.');
  return value as RouterConfig;
}

export function parseRouterSelectResult(value: unknown): RouterSelectResult {
  if (!isRouterSelectResult(value)) throw new Error('Malformed router select result.');
  return value as RouterSelectResult;
}

export function parseRouterEstimateResult(value: unknown): RouterEstimateResult {
  if (!isRouterEstimateResult(value)) throw new Error('Malformed router estimate result.');
  return value as RouterEstimateResult;
}

export function parseAgentCardMatchResult(value: unknown): AgentCardMatchResult {
  if (!isAgentCardMatchResult(value)) throw new Error('Malformed agent card match result.');
  return value as AgentCardMatchResult;
}

// ---------------------------------------------------------------------------
// Retry plan types + validators
// ---------------------------------------------------------------------------

export type RetryPlanStep = {
  attempt: number;
  route: string;
  action: string;
  reason: string;
};

export type RunnerRetryPlanResult = {
  taskId: string;
  retryRecommended: boolean;
  maxAttempts: number;
  plan: RetryPlanStep[];
  topReflections: string[];
  escalatedRoute: string | null;
};

export function isRetryPlanStep(value: unknown): value is RetryPlanStep {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.attempt === 'number' && Number.isFinite(r.attempt) && r.attempt >= 0 &&
    typeof r.route === 'string' &&
    typeof r.action === 'string' &&
    typeof r.reason === 'string';
}

export function isRunnerRetryPlanResult(value: unknown): value is RunnerRetryPlanResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.taskId === 'string' &&
    typeof r.retryRecommended === 'boolean' &&
    typeof r.maxAttempts === 'number' && Number.isFinite(r.maxAttempts) && r.maxAttempts >= 0 &&
    Array.isArray(r.plan) && r.plan.every(isRetryPlanStep) &&
    Array.isArray(r.topReflections) && r.topReflections.every((x: unknown) => typeof x === 'string') &&
    (r.escalatedRoute === null || typeof r.escalatedRoute === 'string');
}

export function parseRunnerRetryPlanResult(value: unknown): RunnerRetryPlanResult {
  if (!isRunnerRetryPlanResult(value)) throw new Error('Malformed runner retry plan result.');
  return value as RunnerRetryPlanResult;
}

// ---------------------------------------------------------------------------
// Job Queue types + validators
// ---------------------------------------------------------------------------

export type WorkerJob = {
  id: number;
  workspaceId: string;
  title: string;
  prompt: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  priority: number;
  attempts: number;
  maxRetries: number;
  assignedAgent: string | null;
  routedModel: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export function isWorkerJob(value: unknown): value is WorkerJob {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const j = value as Record<string, unknown>;
  return typeof j.id === 'number' &&
    typeof j.workspaceId === 'string' &&
    typeof j.title === 'string' &&
    typeof j.prompt === 'string' &&
    (j.status === 'queued' || j.status === 'running' || j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled') &&
    typeof j.priority === 'number' && Number.isFinite(j.priority) &&
    typeof j.attempts === 'number' && Number.isFinite(j.attempts) &&
    typeof j.maxRetries === 'number' && Number.isFinite(j.maxRetries) && j.maxRetries >= 0 &&
    (j.assignedAgent === null || typeof j.assignedAgent === 'string') &&
    (j.routedModel === null || typeof j.routedModel === 'string') &&
    (j.lastError === null || typeof j.lastError === 'string') &&
    typeof j.createdAt === 'number' && Number.isFinite(j.createdAt) &&
    typeof j.updatedAt === 'number' && Number.isFinite(j.updatedAt);
}

export function isJobListResult(value: unknown): value is WorkerJob[] {
  return Array.isArray(value) && value.every(isWorkerJob);
}

export function parseWorkerJob(value: unknown): WorkerJob {
  if (!isWorkerJob(value)) throw new Error('Malformed worker job response.');
  return value as WorkerJob;
}

export function parseJobListResult(value: unknown): WorkerJob[] {
  if (!isJobListResult(value)) throw new Error('Malformed job list response.');
  return value;
}

// ---------------------------------------------------------------------------
// Workspace Bundle Import/Export types + validators (Issue #184)
// ---------------------------------------------------------------------------

export type ReflectionEntryBundle = ReflectionEntry;

export type WorkspaceBundle = {
  schemaVersion: number;
  exportedAt: number;
  budgets: Record<string, unknown>;
  reflections: ReflectionEntryBundle[];
  routerConfig: {
    version: number;
    defaultTier: string;
    autoEscalateAfterFailures: number;
    routes: Array<{
      id: string;
      provider: string;
      model: string;
      tier: string;
      inputCostPerM: number;
      outputCostPerM: number;
      secretName?: string | null;
      enabled: boolean;
      priority: number;
      maxContextTokens: number;
    }>;
  };
};

export type BundleImportSummary = {
  dryRun: boolean;
  schemaVersion: number;
  budgetsUpdated: boolean;
  reflectionsImported: number;
  routesCount: number;
};

export function isWorkspaceBundle(value: unknown): value is WorkspaceBundle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  if (typeof b.schemaVersion !== 'number' || !Number.isFinite(b.schemaVersion)) return false;
  if (typeof b.exportedAt !== 'number' || !Number.isFinite(b.exportedAt)) return false;
  if (!b.budgets || typeof b.budgets !== 'object' || Array.isArray(b.budgets)) return false;
  if (!Array.isArray(b.reflections)) return false;
  if (!b.reflections.every(isReflectionEntry)) return false;
  if (!b.routerConfig || typeof b.routerConfig !== 'object' || Array.isArray(b.routerConfig)) return false;
  const cfg = b.routerConfig as Record<string, unknown>;
  if (typeof cfg.version !== 'number' || typeof cfg.defaultTier !== 'string') return false;
  if (cfg.defaultTier !== 'fast' && cfg.defaultTier !== 'balanced' && cfg.defaultTier !== 'frontier') return false;
  if (typeof cfg.autoEscalateAfterFailures !== 'number') return false;
  if (!Array.isArray(cfg.routes)) return false;
  const routeIds = new Set<string>();
  for (const route of cfg.routes as unknown[]) {
    if (!route || typeof route !== 'object' || Array.isArray(route)) return false;
    const r = route as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.provider !== 'string' || typeof r.model !== 'string') return false;
    if (typeof r.tier !== 'string') return false;
    if (typeof r.inputCostPerM !== 'number' || !Number.isFinite(r.inputCostPerM)) return false;
    if (typeof r.outputCostPerM !== 'number' || !Number.isFinite(r.outputCostPerM)) return false;
    if (r.secretName !== undefined && r.secretName !== null && typeof r.secretName !== 'string') return false;
    if (typeof r.enabled !== 'boolean') return false;
    if (typeof r.priority !== 'number' || !Number.isFinite(r.priority)) return false;
    if (typeof r.maxContextTokens !== 'number' || !Number.isFinite(r.maxContextTokens)) return false;
    if (routeIds.has(r.id)) return false;
    routeIds.add(r.id);
  }
  return true;
}

export function parseWorkspaceBundle(value: unknown): WorkspaceBundle {
  if (!isWorkspaceBundle(value)) throw new Error('Malformed workspace bundle response.');
  return value as WorkspaceBundle;
}

export function isBundleImportSummary(value: unknown): value is BundleImportSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return typeof s.dryRun === 'boolean' &&
    typeof s.schemaVersion === 'number' && Number.isFinite(s.schemaVersion) &&
    typeof s.budgetsUpdated === 'boolean' &&
    typeof s.reflectionsImported === 'number' && Number.isFinite(s.reflectionsImported) &&
    typeof s.routesCount === 'number' && Number.isFinite(s.routesCount);
}

export function parseBundleImportSummary(value: unknown): BundleImportSummary {
  if (!isBundleImportSummary(value)) throw new Error('Malformed bundle import summary response.');
  return value as BundleImportSummary;
}

// ---------------------------------------------------------------------------
// Router Health Stats types + validators (Issue #184)
// ---------------------------------------------------------------------------

export type RouteHealthStats = {
  routeId: string;
  calls: number;
  errors: number;
  errorRatePct: number;
  emaLatencyMs: number;
};

export function isRouteHealthStats(value: unknown): value is RouteHealthStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return typeof s.routeId === 'string' &&
    s.routeId.length > 0 &&
    typeof s.calls === 'number' && Number.isFinite(s.calls) && s.calls >= 0 &&
    typeof s.errors === 'number' && Number.isFinite(s.errors) && s.errors >= 0 &&
    typeof s.errorRatePct === 'number' && Number.isFinite(s.errorRatePct) && s.errorRatePct >= 0 &&
    typeof s.emaLatencyMs === 'number' && Number.isFinite(s.emaLatencyMs) && s.emaLatencyMs >= 0;
}

export function parseRouteHealthStats(value: unknown): RouteHealthStats {
  if (!isRouteHealthStats(value)) throw new Error('Malformed route health stats response.');
  return value as RouteHealthStats;
}

export function isRouteHealthStatsList(value: unknown): value is RouteHealthStats[] {
  return Array.isArray(value) && value.every(isRouteHealthStats);
}

export function parseRouteHealthStatsList(value: unknown): RouteHealthStats[] {
  if (!isRouteHealthStatsList(value)) throw new Error('Malformed route health stats list response.');
  return value;
}

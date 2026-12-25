// Typed payloads + response validators for the desktop IPC integrations
// tracked in Issue #205: workspace bundles (#184), router health stats
// (#184), the natural-language routine scheduler (#192), and due-mission
// polling (#197). Payload builders pin the exact camelCase keys Tauri
// expects (the #205/#206 class of bug was snake_case keys silently
// deserializing to defaults), and validators mirror the strict parsers
// used elsewhere in the frontend.

export type RouteHealthStats = {
  routeId: string;
  calls: number;
  errors: number;
  errorRatePct: number;
  emaLatencyMs: number;
};

export function isRouteHealthStats(value: unknown): value is RouteHealthStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return typeof r.routeId === 'string' &&
    typeof r.calls === 'number' && Number.isFinite(r.calls) && r.calls >= 0 &&
    typeof r.errors === 'number' && Number.isFinite(r.errors) && r.errors >= 0 &&
    typeof r.errorRatePct === 'number' && Number.isFinite(r.errorRatePct) &&
    typeof r.emaLatencyMs === 'number' && Number.isFinite(r.emaLatencyMs) && r.emaLatencyMs >= 0;
}

export function parseRouteHealthStats(value: unknown): RouteHealthStats[] {
  if (!Array.isArray(value)) throw new Error('Malformed router health response.');
  return value.filter(isRouteHealthStats);
}

export type ParsedSchedule = {
  raw: string;
  kind: string;
  intervalSecs: number | null;
  hour: number | null;
  minute: number | null;
  weekday: string | null;
  summary: string;
};

export type ScheduledMission = {
  id: string;
  name: string;
  prompt: string;
  schedule: ParsedSchedule;
  target: string;
  paused: boolean;
  nextRunMs: number;
  updatedAt: number;
};

function isNullableNumber(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

export function isParsedSchedule(value: unknown): value is ParsedSchedule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.raw === 'string' &&
    typeof p.kind === 'string' &&
    isNullableNumber(p.intervalSecs) &&
    isNullableNumber(p.hour) &&
    isNullableNumber(p.minute) &&
    (p.weekday === null || typeof p.weekday === 'string') &&
    typeof p.summary === 'string';
}

export function isScheduledMission(value: unknown): value is ScheduledMission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  return typeof m.id === 'string' &&
    typeof m.name === 'string' &&
    typeof m.prompt === 'string' &&
    isParsedSchedule(m.schedule) &&
    typeof m.target === 'string' &&
    typeof m.paused === 'boolean' &&
    typeof m.nextRunMs === 'number' && Number.isFinite(m.nextRunMs) &&
    typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt);
}

export function parseScheduledMission(value: unknown): ScheduledMission {
  if (!isScheduledMission(value)) throw new Error('Malformed scheduled mission response.');
  return value;
}

export function parseScheduledMissions(value: unknown): ScheduledMission[] {
  if (!Array.isArray(value)) throw new Error('Malformed scheduled missions response.');
  return value.filter(isScheduledMission);
}

export type SchedulerUpsertInput = {
  id: string;
  name: string;
  prompt: string;
  expression: string;
  target?: string;
};

/** Exact `scheduler_upsert` IPC payload (backend params are single-word, so only `target` needs care). */
export function schedulerUpsertPayload(input: SchedulerUpsertInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: input.id,
    name: input.name,
    prompt: input.prompt,
    expression: input.expression,
  };
  const target = (input.target ?? '').trim();
  if (target) payload.target = target;
  return payload;
}

export function schedulerTogglePayload(id: string, paused: boolean): Record<string, unknown> {
  return { id, paused };
}

/** `scheduler_due_missions` expects `{ nowMs, advance }` (camelCase of `now_ms`). */
export function schedulerDuePayload(nowMs: number, advance = false): Record<string, unknown> {
  return { nowMs, advance };
}

export type BundleImportSummary = {
  dryRun: boolean;
  schemaVersion: number;
  budgetsUpdated: boolean;
  reflectionsImported: number;
  routesCount: number;
};

export function isBundleImportSummary(value: unknown): value is BundleImportSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return typeof s.dryRun === 'boolean' &&
    typeof s.schemaVersion === 'number' && Number.isFinite(s.schemaVersion) &&
    typeof s.budgetsUpdated === 'boolean' &&
    typeof s.reflectionsImported === 'number' && Number.isFinite(s.reflectionsImported) && s.reflectionsImported >= 0 &&
    typeof s.routesCount === 'number' && Number.isFinite(s.routesCount) && s.routesCount >= 0;
}

export function parseBundleImportSummary(value: unknown): BundleImportSummary {
  if (!isBundleImportSummary(value)) throw new Error('Malformed bundle import summary.');
  return value;
}

/** `workspace_bundle_import({ bundleJson, dryRun })` — camelCase is load-bearing (#205). */
export function bundleImportPayload(bundleJson: string, dryRun: boolean): Record<string, unknown> {
  return { bundleJson, dryRun };
}

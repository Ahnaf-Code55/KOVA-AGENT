// Typed payloads + response validators for the desktop IPC integrations
// tracked in Issue #205: workspace bundles (#184) and router health stats
// (#184). (The scheduler surface landed separately in #217 via
// schedulerUi.ts.) Payload builders pin the exact camelCase keys Tauri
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

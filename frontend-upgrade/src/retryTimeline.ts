export type LspDiagnosticItem = {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
  source: string;
};

export type RetryHandoffPacket = {
  attempt: number;
  maxAttempts: number;
  recommendedModel: string | null;
  reflectionLessons: string[];
  diagnostics: LspDiagnosticItem[];
  summary: string;
};

export type RetryStepResult = {
  taskId: string;
  status: 'passed' | 'retry' | 'stopped' | 'backoff';
  attempt: number;
  maxAttempts: number;
  /** Milliseconds to wait before retrying when status is "backoff". */
  retryAfterMs: number;
  checkpoint: { id: string; label: string; commit: string; createdAt: number } | null;
  verifyReport: { ok: boolean; cwd: string; checks: unknown[] } | null;
  reflectionsUsed: number;
  reason: string;
  handoffPacket: RetryHandoffPacket;
};

export function isLspDiagnosticItem(value: unknown): value is LspDiagnosticItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  return typeof d.file === 'string' &&
    typeof d.line === 'number' && Number.isFinite(d.line) && d.line >= 0 &&
    typeof d.column === 'number' && Number.isFinite(d.column) && d.column >= 0 &&
    (d.severity === 'error' || d.severity === 'warning') &&
    typeof d.message === 'string' &&
    typeof d.source === 'string';
}

export function isRetryHandoffPacketV2(value: unknown): value is RetryHandoffPacket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.attempt === 'number' && Number.isFinite(p.attempt) && p.attempt >= 0 &&
    typeof p.maxAttempts === 'number' && Number.isFinite(p.maxAttempts) && p.maxAttempts >= 0 &&
    (p.recommendedModel === null || typeof p.recommendedModel === 'string') &&
    Array.isArray(p.reflectionLessons) && p.reflectionLessons.every(x => typeof x === 'string') &&
    Array.isArray(p.diagnostics) && p.diagnostics.every(isLspDiagnosticItem) &&
    typeof p.summary === 'string';
}

export function isRetryStepResult(value: unknown): value is RetryStepResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const cpOk = r.checkpoint === null || (
    typeof r.checkpoint === 'object' &&
    typeof (r.checkpoint as Record<string, unknown>).id === 'string'
  );
  const vrOk = r.verifyReport === null || (
    typeof r.verifyReport === 'object' &&
    typeof (r.verifyReport as Record<string, unknown>).ok === 'boolean'
  );
  return typeof r.taskId === 'string' &&
    (r.status === 'passed' || r.status === 'retry' || r.status === 'stopped' || r.status === 'backoff') &&
    typeof r.retryAfterMs === 'number' && Number.isFinite(r.retryAfterMs) && r.retryAfterMs >= 0 &&
    typeof r.attempt === 'number' && Number.isFinite(r.attempt) &&
    typeof r.maxAttempts === 'number' && Number.isFinite(r.maxAttempts) &&
    cpOk && vrOk &&
    typeof r.reflectionsUsed === 'number' && Number.isFinite(r.reflectionsUsed) && r.reflectionsUsed >= 0 &&
    typeof r.reason === 'string' &&
    isRetryHandoffPacketV2(r.handoffPacket);
}

export function parseRetryStepResult(value: unknown): RetryStepResult {
  if (!isRetryStepResult(value)) throw new Error('Malformed runner retry step result.');
  return value as RetryStepResult;
}

export function summarizeReflectionLift(
  cases: Array<{ baselinePassed: boolean; reflectedPassed: boolean }>,
): { total: number; baselinePct: number; reflectedPct: number; liftPct: number } {
  if (!cases.length) return { total: 0, baselinePct: 0, reflectedPct: 0, liftPct: 0 };
  const baseWins = cases.filter(c => c.baselinePassed).length;
  const refWins = cases.filter(c => c.reflectedPassed).length;
  const baselinePct = Math.round((baseWins / cases.length) * 1000) / 10;
  const reflectedPct = Math.round((refWins / cases.length) * 1000) / 10;
  return {
    total: cases.length,
    baselinePct,
    reflectedPct,
    liftPct: Math.round((reflectedPct - baselinePct) * 10) / 10,
  };
}

import { safeGetItem, safeSetItem, type SafeStorage } from './storage.ts';

export const WIZARD_DONE_KEY = 'kova-first-run-wizard-done';
export const SSE_HEALTH_URL = 'http://127.0.0.1:48125/health';
export const SSE_HEALTH_TIMEOUT_MS = 4000;

export type WizardStepId = 'clis' | 'home' | 'sse';
export type WizardStepIndex = 0 | 1 | 2;
export type WizardStepState = 'idle' | 'running' | 'ready' | 'warning' | 'offline' | 'error';

export type WizardStepDefinition = {
  index: WizardStepIndex;
  id: WizardStepId;
  shortLabel: string;
  title: string;
  description: string;
};

export const WIZARD_STEPS: readonly WizardStepDefinition[] = [
  {
    index: 0,
    id: 'clis',
    shortLabel: 'Local CLIs',
    title: 'Check local CLIs',
    description: 'Scan this machine for coding agents and developer tools that KOVA can coordinate.',
  },
  {
    index: 1,
    id: 'home',
    shortLabel: 'Harness home',
    title: 'Initialize harness home',
    description: 'Create the local workspace directory tree used for agent profiles and task state.',
  },
  {
    index: 2,
    id: 'sse',
    shortLabel: 'Event stream',
    title: 'Verify loopback SSE health',
    description: 'Confirm the local live event stream on 127.0.0.1:48125 is reachable.',
  },
] as const;

export const TOTAL_WIZARD_STEPS = 3;

export type WizardCliStatus = {
  name: string;
  available: boolean;
};

export type CliCheckSummary = {
  valid: boolean;
  items: WizardCliStatus[];
  availableCount: number;
  missingCount: number;
  totalCount: number;
};

export type HarnessHomeResult = {
  ok: true;
  path: string;
  created: boolean;
};

export type SseHealthResult = {
  ok: boolean;
  running: boolean;
  port: number;
  subscribers: number;
  buffered: number;
  droppedEvents: number;
};

export type SseHealthCheck = {
  state: 'ready' | 'offline' | 'error';
  message: string;
  detail: string;
  health: SseHealthResult | null;
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS, '').replace(/[<>]/g, '').trim().slice(0, maxLen);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseOptionalCount(value: unknown): number | null {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/** Returns true when the user has completed or skipped the first-run wizard. */
export function hasCompletedWizard(storage?: SafeStorage | null): boolean {
  return safeGetItem(WIZARD_DONE_KEY, storage) === 'true';
}

/** Marks the first-run wizard as completed using safe storage access. */
export function markWizardCompleted(storage?: SafeStorage | null): boolean {
  return safeSetItem(WIZARD_DONE_KEY, 'true', storage);
}

/** Clears the completion flag so the first-run wizard can be launched again. */
export function resetWizardCompletion(storage?: SafeStorage | null): boolean {
  return safeSetItem(WIZARD_DONE_KEY, 'false', storage);
}

/** Clamps any numeric value to a valid wizard step index (0..2). */
export function clampWizardStep(step: number): WizardStepIndex {
  if (!Number.isFinite(step)) return 0;
  const floored = Math.trunc(step);
  if (floored <= 0) return 0;
  if (floored >= TOTAL_WIZARD_STEPS - 1) return 2;
  return floored as WizardStepIndex;
}

export function nextWizardStep(current: WizardStepIndex): WizardStepIndex {
  return clampWizardStep(current + 1);
}

export function prevWizardStep(current: WizardStepIndex): WizardStepIndex {
  return clampWizardStep(current - 1);
}

export function canGoBack(current: WizardStepIndex): boolean {
  return clampWizardStep(current) > 0;
}

export function isLastWizardStep(current: WizardStepIndex): boolean {
  return clampWizardStep(current) === TOTAL_WIZARD_STEPS - 1;
}

export function wizardProgressPct(current: WizardStepIndex): number {
  const index = clampWizardStep(current);
  return Math.round(((index + 1) / TOTAL_WIZARD_STEPS) * 100);
}

/** Validates and summarizes the response from `invoke('harness_cli_status')`. */
export function parseCliStatusResponse(value: unknown): CliCheckSummary {
  if (!Array.isArray(value)) {
    return { valid: false, items: [], availableCount: 0, missingCount: 0, totalCount: 0 };
  }
  const items: WizardCliStatus[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const name = sanitizeText(entry.name, 64);
    if (!name || typeof entry.available !== 'boolean' || seen.has(name)) continue;
    seen.add(name);
    items.push({ name, available: entry.available });
  }
  const availableCount = items.filter((item) => item.available).length;
  const totalCount = items.length;
  return {
    valid: true,
    items,
    availableCount,
    missingCount: totalCount - availableCount,
    totalCount,
  };
}

/** Validates the response from `invoke('ensure_harness_home')`. */
export function parseHarnessHomeResponse(value: unknown): HarnessHomeResult | null {
  if (!isPlainObject(value)) return null;
  if (value.ok !== true) return null;
  const path = sanitizeText(value.path, 512);
  if (!path || typeof value.created !== 'boolean') return null;
  return { ok: true, path, created: value.created };
}

/** Validates the JSON body from `GET http://127.0.0.1:48125/health`. */
export function parseSseHealthResponse(value: unknown): SseHealthResult | null {
  if (!isPlainObject(value)) return null;
  if (typeof value.ok !== 'boolean' || typeof value.running !== 'boolean') return null;
  if (
    typeof value.port !== 'number'
    || !Number.isSafeInteger(value.port)
    || value.port < 1
    || value.port > 65535
  ) {
    return null;
  }
  const subscribers = parseOptionalCount(value.subscribers);
  const buffered = parseOptionalCount(value.buffered);
  const droppedEvents = parseOptionalCount(value.droppedEvents);
  if (subscribers === null || buffered === null || droppedEvents === null) return null;
  return {
    ok: value.ok,
    running: value.running,
    port: value.port,
    subscribers,
    buffered,
    droppedEvents,
  };
}

/** Maps an HTTP health check outcome into UI-ready status and fallback guidance. */
export function classifySseHealthResponse(
  statusOk: boolean,
  httpStatus: number,
  payload: unknown,
): SseHealthCheck {
  if (!statusOk) {
    return {
      state: 'offline',
      message: `Loopback SSE health returned HTTP ${httpStatus}.`,
      detail: 'Start the event stream from Live dashboard once you finish setup, then retry.',
      health: null,
    };
  }
  const health = parseSseHealthResponse(payload);
  if (!health) {
    return {
      state: 'error',
      message: 'Received an unexpected response from 127.0.0.1:48125/health.',
      detail: 'Ensure the KOVA event stream service is running on port 48125, or finish setup and retry later.',
      health: null,
    };
  }
  if (!health.ok || !health.running) {
    return {
      state: 'offline',
      message: 'The loopback SSE endpoint responded, but the stream is not running.',
      detail: 'You can finish setup now and start the event stream later from Live dashboard.',
      health,
    };
  }
  return {
    state: 'ready',
    message: `Event stream is online on 127.0.0.1:${health.port}.`,
    detail: `${health.subscribers} subscribers · ${health.buffered} buffered · ${health.droppedEvents} dropped`,
    health,
  };
}

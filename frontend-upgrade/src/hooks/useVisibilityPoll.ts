import { useEffect, useRef } from 'react';

export type UseVisibilityPollOptions = {
  /** Base polling interval in milliseconds. */
  intervalMs: number;
  /** Maximum backoff delay in milliseconds after consecutive errors. */
  maxBackoffMs?: number;
  /** Toggle polling on or off without unmounting. */
  enabled?: boolean;
  /** Run immediately when enabled before waiting intervalMs (default: true). */
  immediate?: boolean;
};

/**
 * Pure exponential backoff calculator for polling loops.
 * Returns `baseMs` when `errorCount <= 0`, otherwise doubles per error capped at `maxMs`.
 */
export function computeBackoffDelay(
  baseMs: number,
  errorCount: number,
  maxMs?: number,
): number {
  const safeBase = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 1000;
  const fallbackMax = Math.max(safeBase, 60_000);
  const safeMax = typeof maxMs === 'number' && Number.isFinite(maxMs) && maxMs > 0
    ? Math.max(safeBase, maxMs)
    : fallbackMax;
  const safeErrors = Number.isFinite(errorCount) && errorCount > 0 ? Math.floor(errorCount) : 0;
  if (safeErrors === 0) return safeBase;
  const factor = 2 ** Math.min(safeErrors, 30);
  return Math.min(safeMax, safeBase * factor);
}

/**
 * Visibility-aware recursive setTimeout polling hook.
 * - Zero overlap: next timer is scheduled only after the current invocation settles.
 * - Pauses while `document.hidden` is true.
 * - Resets error backoff and runs promptly when the tab becomes visible again.
 * - Treats a thrown/rejected error or an explicit `false` return value as a poll failure.
 */
export function useVisibilityPoll(
  fn: () => Promise<boolean | void> | boolean | void,
  options: UseVisibilityPollOptions,
): void {
  const { intervalMs, maxBackoffMs, enabled = true, immediate = true } = options;
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let inFlight = false;
    let rerunAfterFlight = false;
    let errorCount = 0;
    let timer: number | undefined;

    const isHidden = () => typeof document !== 'undefined' && document.hidden === true;

    const clearTimer = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };

    const schedule = (delayMs: number) => {
      clearTimer();
      if (stopped || isHidden()) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void tick();
      }, delayMs);
    };

    const tick = async () => {
      if (stopped || inFlight || isHidden()) return;
      inFlight = true;
      let failed = false;
      try {
        const result = await fnRef.current();
        failed = result === false;
      } catch {
        failed = true;
      } finally {
        inFlight = false;
      }
      if (stopped || isHidden()) return;
      if (rerunAfterFlight) {
        rerunAfterFlight = false;
        errorCount = 0;
        schedule(0);
        return;
      }
      errorCount = failed ? errorCount + 1 : 0;
      schedule(computeBackoffDelay(intervalMs, errorCount, maxBackoffMs));
    };

    const onVisibilityChange = () => {
      if (stopped) return;
      if (isHidden()) {
        clearTimer();
        return;
      }
      errorCount = 0;
      clearTimer();
      if (inFlight) {
        rerunAfterFlight = true;
        return;
      }
      void tick();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    if (!isHidden()) {
      if (immediate) {
        void tick();
      } else {
        schedule(computeBackoffDelay(intervalMs, 0, maxBackoffMs));
      }
    }

    return () => {
      stopped = true;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, immediate, intervalMs, maxBackoffMs]);
}

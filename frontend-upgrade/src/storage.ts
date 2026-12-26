/** Minimal storage surface used by the safe helpers; kept narrow for testability. */
export type SafeStorage = {
  getItem(key: string): unknown;
  setItem(key: string, value: string): unknown;
  removeItem?(key: string): unknown;
};

function resolveStorage(storage?: SafeStorage | null): SafeStorage | null {
  if (storage !== undefined) return storage;
  try {
    // Accessing localStorage itself can throw SecurityError in restricted WebViews.
    return (globalThis.localStorage as SafeStorage | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads a string preference without letting unavailable, throwing or corrupt
 * storage break the UI. Returns null when storage cannot be used or the stored
 * value is not a string.
 */
export function safeGetItem(key: string, storage?: SafeStorage | null): string | null {
  if (typeof key !== 'string') return null;
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') return null;
    const value = target.getItem(key);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Persists a string preference and reports whether the write succeeded.
 * Quota, privacy-mode and restricted-WebView failures are swallowed so the
 * in-memory UI state can still update normally.
 */
export function safeSetItem(key: string, value: string, storage?: SafeStorage | null): boolean {
  if (typeof key !== 'string' || typeof value !== 'string') return false;
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') return false;
    target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Removes a string preference safely; restricted-WebView failures are swallowed. */
export function safeRemoveItem(key: string, storage?: SafeStorage | null): boolean {
  if (typeof key !== 'string') return false;
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.removeItem !== 'function') return false;
    target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

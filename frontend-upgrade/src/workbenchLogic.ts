export type WorkbenchTab = 'browser' | 'terminal' | 'computer' | 'files' | 'changes' | 'kits';

export type WorkbenchView = 'launcher' | 'diff' | WorkbenchTab;

export type WorkbenchWidthMode = 'dock' | 'wide';

export const WORKBENCH_TABS: ReadonlyArray<{ id: WorkbenchTab; label: string }> = [
  { id: 'kits', label: 'Kits' },
  { id: 'browser', label: 'Browser' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'computer', label: 'Computer' },
  { id: 'files', label: 'Files' },
  { id: 'changes', label: 'Changes' },
];

export const WORKBENCH_LAUNCHER_ITEMS: ReadonlyArray<{
  id: WorkbenchTab | 'diff';
  label: string;
  keys: readonly [string, string, string];
  keyCode: string;
}> = [
  { id: 'kits', label: 'Kits', keys: ['CTRL', 'ALT', 'K'], keyCode: 'k' },
  { id: 'changes', label: 'Review', keys: ['CTRL', 'ALT', 'R'], keyCode: 'r' },
  { id: 'diff', label: 'Diff', keys: ['CTRL', 'ALT', 'D'], keyCode: 'd' },
  { id: 'browser', label: 'Browser', keys: ['CTRL', 'ALT', 'B'], keyCode: 'b' },
  { id: 'terminal', label: 'Terminal', keys: ['CTRL', 'ALT', 'T'], keyCode: 't' },
  { id: 'files', label: 'Open file', keys: ['CTRL', 'ALT', 'P'], keyCode: 'p' },
  { id: 'computer', label: 'Computer', keys: ['CTRL', 'ALT', 'C'], keyCode: 'c' },
];

export const LOCAL_DEV_BOOKMARKS: ReadonlyArray<{ label: string; url: string }> = [
  { label: '5173', url: 'http://localhost:5173' },
  { label: '3000', url: 'http://localhost:3000' },
  { label: '8080', url: 'http://localhost:8080' },
];

const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/|$)/i;
const HOST_PORT_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d{1,5}(\/|$)/i;
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export type NormalizedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

/**
 * Validates and normalizes a URL for the built-in Browser pane.
 * Only http:// and https:// URLs without embedded credentials are permitted.
 */
export function normalizeBrowserUrl(raw: string): NormalizedUrlResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a URL such as localhost:3000 or https://example.com.' };
  }
  if (/[\s\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, error: 'URL cannot contain spaces or control characters.' };
  }

  let candidate = trimmed;
  if (LOOPBACK_HOST_RE.test(candidate) || HOST_PORT_RE.test(candidate)) {
    candidate = `http://${candidate}`;
  } else if (!HAS_SCHEME_RE.test(candidate)) {
    candidate = `https://${candidate}`;
  } else if (!/^https?:\/\//i.test(candidate)) {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are blocked.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'URL must include a hostname.' };
  }
  return { ok: true, url: parsed.toString() };
}

/** Prevents recursively embedding KOVA inside its own Browser iframe. */
export function isSelfFrameUrl(targetUrl: string, currentOrigin: string): boolean {
  if (!currentOrigin || currentOrigin === 'null') return false;
  try {
    return new URL(targetUrl).origin === new URL(currentOrigin).origin;
  } catch {
    return false;
  }
}

export function defaultShellForOs(os: string): { command: string; args: string[]; label: string } {
  const norm = os.toLowerCase();
  if (norm.includes('win')) {
    return { command: 'powershell.exe', args: ['-NoLogo'], label: 'PowerShell' };
  }
  if (norm.includes('mac') || norm.includes('darwin')) {
    return { command: '/bin/zsh', args: ['-l'], label: 'zsh' };
  }
  return { command: '/bin/bash', args: ['-l'], label: 'bash' };
}

// Strips ANSI CSI, OSC, and simple 2-byte escape sequences for clean <pre> terminal rendering.
const ANSI_ESCAPE_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
}

/** Formats draft byte usage compactly for the top-right context ring readout. */
export function formatCompactUsage(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 10 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function normalizePosixLike(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

/** Returns parent directory strictly within `root`, or null if already at/outside `root`. */
export function parentDirWithinRoot(current: string, root: string): string | null {
  const normCur = normalizePosixLike(current);
  const normRoot = normalizePosixLike(root);
  if (normCur === normRoot) return null;
  if (!normCur.startsWith(`${normRoot}/`)) return null;
  const idx = normCur.lastIndexOf('/');
  if (idx <= 0) return null;
  const parent = normCur.slice(0, idx);
  if (parent.length < normRoot.length) return normRoot;
  return parent === normRoot || parent.startsWith(`${normRoot}/`) ? parent : normRoot;
}

export function relativePathLabel(fullPath: string, root: string): string {
  const normCur = normalizePosixLike(fullPath);
  const normRoot = normalizePosixLike(root);
  if (normCur === normRoot) return '/';
  if (normCur.startsWith(`${normRoot}/`)) return normCur.slice(normRoot.length);
  return normCur;
}

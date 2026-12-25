/** Frontend contracts for terminal / PTY sessions (Issue #250, §21.1). */

export const PTY_MAX_ID_CHARS = 128;
export const PTY_ID_PATTERN = /^[A-Za-z0-9\-_:/]+$/;
export const PTY_MAX_COMMAND_CHARS = 1024;
export const PTY_MAX_ARGS = 64;
export const PTY_MAX_ARG_CHARS = 2048;
export const PTY_MAX_ENV_ENTRIES = 32;
export const PTY_MAX_ENV_VALUE_CHARS = 2048;
export const PTY_MAX_DIMENSION = 1000;
export const PTY_MAX_OUTPUT_CHARS = 200_000;
export const PTY_DEFAULT_COLS = 80;
export const PTY_DEFAULT_ROWS = 24;

const BLOCKED_ENV_PREFIXES = ['LD_', 'DYLD_', 'PYTHON', 'PERL5', 'GIT_'];
const BLOCKED_ENV_NAMES = new Set([
  'PATH',
  'BASH_ENV',
  'ENV',
  'IFS',
  'PROMPT_COMMAND',
  'NODE_OPTIONS',
  'RUBYOPT',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'RUSTC_WRAPPER',
  'SHELL',
  'ZDOTDIR',
  'HOME',
  'ELECTRON_RUN_AS_NODE',
  'GLIBC_TUNABLES',
  'SSL_CERT_FILE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
]);

export type PtySpawnOptions = {
  id: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  cols?: number;
  rows?: number;
};

export function isValidPtyId(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PTY_MAX_ID_CHARS &&
    PTY_ID_PATTERN.test(value);
}

/** Mirrors the backend `valid_pty_id` rule so bad IDs fail fast. */
export function validatePtyId(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Enter a terminal session ID.');
  const value = raw.trim();
  if (!value) throw new Error('Enter a terminal session ID.');
  if (!isValidPtyId(value)) {
    throw new Error('Session ID must be 1–128 characters using letters, numbers, -, _, : or /.');
  }
  return value;
}

export function validatePtyCommand(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Enter a command to run.');
  const value = raw.trim();
  if (!value) throw new Error('Enter a command to run.');
  if (value.length > PTY_MAX_COMMAND_CHARS || value.includes('\0')) {
    throw new Error(`Command must be ${PTY_MAX_COMMAND_CHARS} characters or fewer and contain no NUL.`);
  }
  return value;
}

/** Splits a command-line argument string with basic single/double quote and backslash support. */
export function parsePtyArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'string') throw new Error('Enter arguments as text.');
  if (raw.includes('\0')) throw new Error('Arguments must not contain NUL.');
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let tokenStarted = false;

  for (const ch of raw) {
    if (escaped) {
      current += ch;
      escaped = false;
      tokenStarted = true;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      tokenStarted = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      tokenStarted = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      tokenStarted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (tokenStarted) {
        args.push(current);
        current = '';
        tokenStarted = false;
      }
      continue;
    }
    current += ch;
    tokenStarted = true;
  }
  if (escaped) throw new Error('Arguments end with an unfinished escape character.');
  if (quote) throw new Error('Arguments contain an unclosed quote.');
  if (tokenStarted) args.push(current);

  if (args.length > PTY_MAX_ARGS) throw new Error(`Use ${PTY_MAX_ARGS} arguments or fewer.`);
  for (const arg of args) {
    if (arg.length > PTY_MAX_ARG_CHARS) {
      throw new Error(`Each argument must be ${PTY_MAX_ARG_CHARS} characters or fewer.`);
    }
    if (arg.includes('\0')) throw new Error('Arguments must not contain NUL.');
  }
  return args;
}

/** Optional working directory; blank means the backend process directory. */
export function validatePtyCwd(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new Error('Enter a valid working directory.');
  const value = raw.trim();
  if (!value) return undefined;
  if (value.length > 1024 || value.includes('\0')) {
    throw new Error('Enter a valid working directory of 1024 characters or fewer.');
  }
  return value;
}

function envKeyAllowed(key: string, value: string): boolean {
  if (!key || key.includes('\0') || value.includes('\0') || key.includes('=')) return false;
  const upper = key.toUpperCase();
  if (BLOCKED_ENV_NAMES.has(upper)) return false;
  return !BLOCKED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix));
}

/** Parses KEY=VALUE lines and mirrors the backend env blocklist for fast feedback. */
export function parsePtyEnv(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') throw new Error('Enter environment variables as KEY=VALUE lines.');
  const env: Record<string, string> = {};
  for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) throw new Error(`Environment line ${index + 1} must use KEY=VALUE.`);
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Environment line ${index + 1} has an invalid variable name.`);
    }
    if (value.length > PTY_MAX_ENV_VALUE_CHARS || value.includes('\0')) {
      throw new Error(`Environment value for ${key} is invalid or too long.`);
    }
    if (!envKeyAllowed(key, value)) {
      throw new Error(`${key} is blocked for renderer-supplied PTY environments.`);
    }
    env[key] = value;
    if (Object.keys(env).length > PTY_MAX_ENV_ENTRIES) {
      throw new Error(`Use ${PTY_MAX_ENV_ENTRIES} environment variables or fewer.`);
    }
  }
  return env;
}

export function validatePtyDimension(raw: unknown, label: string): number {
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > PTY_MAX_DIMENSION) {
    throw new Error(`${label} must be a whole number between 1 and ${PTY_MAX_DIMENSION}.`);
  }
  return value;
}

export function isPtySpawnResult(value: unknown): value is { ok: boolean; id: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.ok === 'boolean' && isValidPtyId(record.id);
}

export type PtyExitPayload = { id: string; exitCode: number | null };

export function parsePtyExitPayload(value: unknown): PtyExitPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isValidPtyId(record.id)) return null;
  const exitCode = record.exitCode;
  if (exitCode !== null && (typeof exitCode !== 'number' || !Number.isInteger(exitCode) || exitCode < 0)) {
    return null;
  }
  return { id: record.id, exitCode: exitCode as number | null };
}

export function parsePtySessionList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed PTY session list.');
  return [...new Set(value.filter(isValidPtyId))].sort();
}

/** Strips ANSI control sequences and non-printable C0 controls before rendering output as text. */
export function sanitizePtyOutput(chunk: unknown): string {
  if (typeof chunk !== 'string') return '';
  return chunk
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** Appends a sanitized chunk while retaining a bounded tail of terminal output. */
export function appendPtyOutput(
  current: unknown,
  chunk: unknown,
  maxChars = PTY_MAX_OUTPUT_CHARS,
): string {
  const existing = typeof current === 'string' ? current : '';
  const next = existing + sanitizePtyOutput(chunk);
  const cap = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : PTY_MAX_OUTPUT_CHARS;
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function ptyDataEventName(id: string): string {
  return `pty:data:${id}`;
}

export function ptyExitEventName(id: string): string {
  return `pty:exit:${id}`;
}

export type RelatedFilesResult = {
  target: string;
  imports: string[];
  importedBy: string[];
  transitive: string[];
};

export type OutlineResult = {
  path: string;
  totalLines: number;
  outlineLines: number;
  originalBytes: number;
  outlineBytes: number;
  savedPct: number;
  outline: string;
};

export type SyntaxIssue = {
  line: number;
  message: string;
};

export type SyntaxCheckResult = {
  ok: boolean;
  language: string;
  errors: SyntaxIssue[];
};

export const CONTEXT_MAX_PATH_CHARS = 512;
export const CONTEXT_MAX_REPO_CHARS = 1024;
export const CONTEXT_MAX_ITEMS = 200;
export const CONTEXT_MAX_RELATED_PATH_CHARS = 1024;
export const CONTEXT_MAX_OUTLINE_CHARS = 256 * 1024;
export const CONTEXT_MAX_SYNTAX_CHARS = 256 * 1024;
export const CONTEXT_MAX_PREVIEW_LINES = 400;

export const MALFORMED_RELATED_FILES = 'The backend returned malformed dependency data.';
export const MALFORMED_OUTLINE = 'The backend returned a malformed outline.';
export const MALFORMED_SYNTAX = 'The backend returned malformed syntax-check results.';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafeRelativePath(value: unknown, maxChars = CONTEXT_MAX_PATH_CHARS): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > maxChars) return false;
  if (value.includes('\0')) return false;
  if (value.startsWith('/') || value.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  return !value.split(/[\\/]/).some((part) => part === '..');
}

/** Validates a target path before it is sent to the context IPC commands. */
export function validateRelativePath(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Enter a relative file path.');
  }
  const value = raw.trim();
  if (value.length > CONTEXT_MAX_PATH_CHARS || value.includes('\0')) {
    throw new Error('Enter a valid relative file path.');
  }
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) {
    throw new Error('Use a relative path inside the repository; absolute paths are not allowed.');
  }
  if (value.split(/[\\/]/).some((part) => part === '..')) {
    throw new Error('Parent-directory traversal ("..") is not allowed.');
  }
  return value;
}

/** Optional repository root; blank means the backend working directory. */
export function validateRepoCwd(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('Enter a valid repository path.');
  const value = raw.trim();
  if (!value) return null;
  if (value.length > CONTEXT_MAX_REPO_CHARS || value.includes('\0')) {
    throw new Error('Enter a valid repository path.');
  }
  return value;
}

export function normalizeExtension(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Choose a file extension.');
  const value = raw.trim().replace(/^\.+/, '').toLowerCase();
  if (!/^[a-z0-9_+#-]{1,16}$/.test(value)) {
    throw new Error('Choose a valid file extension.');
  }
  return value;
}

export function validateSyntaxContent(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Paste code to check.');
  }
  if (raw.length > CONTEXT_MAX_SYNTAX_CHARS) {
    throw new Error('Content exceeds the 256 KB syntax-check limit.');
  }
  if (raw.includes('\0')) {
    throw new Error('Content contains a NUL character.');
  }
  return raw;
}

function parseRelativePathArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > CONTEXT_MAX_ITEMS) {
    throw new Error(`${MALFORMED_RELATED_FILES} Invalid ${field}.`);
  }
  return value.map((item) => {
    if (!isSafeRelativePath(item, CONTEXT_MAX_RELATED_PATH_CHARS)) {
      throw new Error(`${MALFORMED_RELATED_FILES} Invalid ${field} entry.`);
    }
    return item;
  });
}

export function parseRelatedFiles(value: unknown): RelatedFilesResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(MALFORMED_RELATED_FILES);
  }
  const record = value as Record<string, unknown>;
  if (!isSafeRelativePath(record.target, CONTEXT_MAX_RELATED_PATH_CHARS)) {
    throw new Error(MALFORMED_RELATED_FILES);
  }
  return {
    target: record.target,
    imports: parseRelativePathArray(record.imports, 'imports'),
    importedBy: parseRelativePathArray(record.importedBy, 'importedBy'),
    transitive: parseRelativePathArray(record.transitive, 'transitive'),
  };
}

export function parseOutline(value: unknown): OutlineResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(MALFORMED_OUTLINE);
  }
  const record = value as Record<string, unknown>;
  if (
    !isSafeRelativePath(record.path, CONTEXT_MAX_RELATED_PATH_CHARS) ||
    !isNonNegativeInteger(record.totalLines) ||
    !isNonNegativeInteger(record.outlineLines) ||
    !isNonNegativeInteger(record.originalBytes) ||
    !isNonNegativeInteger(record.outlineBytes) ||
    !isFiniteNumber(record.savedPct) ||
    record.savedPct < 0 ||
    record.savedPct > 100 ||
    typeof record.outline !== 'string' ||
    record.outline.length > CONTEXT_MAX_OUTLINE_CHARS ||
    record.outline.includes('\0')
  ) {
    throw new Error(MALFORMED_OUTLINE);
  }
  return {
    path: record.path,
    totalLines: record.totalLines,
    outlineLines: record.outlineLines,
    originalBytes: record.originalBytes,
    outlineBytes: record.outlineBytes,
    savedPct: record.savedPct,
    outline: record.outline,
  };
}

export function parseSyntaxCheck(value: unknown): SyntaxCheckResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(MALFORMED_SYNTAX);
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.ok !== 'boolean' ||
    typeof record.language !== 'string' ||
    !/^[A-Za-z0-9_+#.-]{1,32}$/.test(record.language) ||
    !Array.isArray(record.errors) ||
    record.errors.length > 1000
  ) {
    throw new Error(MALFORMED_SYNTAX);
  }
  const errors = record.errors.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(MALFORMED_SYNTAX);
    }
    const error = item as Record<string, unknown>;
    if (
      !isNonNegativeInteger(error.line) ||
      error.line < 1 ||
      typeof error.message !== 'string' ||
      !error.message.trim() ||
      error.message.length > 500 ||
      error.message.includes('\0')
    ) {
      throw new Error(MALFORMED_SYNTAX);
    }
    return { line: error.line, message: error.message.trim() };
  });
  if (record.ok !== (errors.length === 0)) {
    throw new Error(MALFORMED_SYNTAX);
  }
  return { ok: record.ok, language: record.language, errors };
}

/** Converts IPC failures into concise messages without leaking host paths. */
export function sanitizeContextError(error: unknown): string {
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : String(error ?? '');
  const message = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!message) return 'The context request failed. Try again.';
  const lower = message.toLowerCase();
  if (lower.includes('unknown command') || (lower.includes('command') && lower.includes('not found'))) {
    return 'This backend build does not expose the requested context command yet.';
  }
  if (lower.includes('repo_cwd') || lower.includes('canonicalize repo')) {
    return 'Repository path is invalid or unavailable.';
  }
  if (
    lower.includes('traversal') ||
    lower.includes('absolute') ||
    lower.includes('invalid relative path') ||
    lower.includes('escapes repository root')
  ) {
    return 'Path must be relative and stay inside the repository root.';
  }
  if (
    lower.includes('not found') ||
    lower.includes('no such file') ||
    lower.includes('does not exist') ||
    lower.includes('cannot find') ||
    lower.includes('failed resolving')
  ) {
    return 'The requested file could not be found inside the repository.';
  }
  if (lower.includes('malformed')) {
    return message.slice(0, 240);
  }
  const scrubbed = message
    .replace(/\b[A-Za-z]:\\[^\s)"'`,;]+/g, '[path]')
    .replace(/(^|[\s("'`])\/(?!\/)[^\s)"'`,;]+/g, '$1[path]');
  return scrubbed.slice(0, 240);
}

/** Formats the backend's exact savedPct value for the savings badge. */
export function formatSavedPct(pct: number): string {
  if (!Number.isFinite(pct)) return '0.00% saved';
  return `${Math.min(100, Math.max(0, pct)).toFixed(2)}% saved`;
}

export function outlineLines(outline: string): string[] {
  return outline.split(/\r?\n/).filter((line) => line.trim().length > 0);
}

export function syntaxErrorLines(result: SyntaxCheckResult): Set<number> {
  return new Set(result.errors.map((error) => error.line));
}

export function previewSyntaxLines(content: string, maxLines = CONTEXT_MAX_PREVIEW_LINES): {
  lines: string[];
  truncated: boolean;
} {
  const all = content.split(/\r?\n/);
  const limit = Math.max(1, Math.min(CONTEXT_MAX_PREVIEW_LINES, Math.floor(maxLines) || 1));
  return { lines: all.slice(0, limit), truncated: all.length > limit };
}

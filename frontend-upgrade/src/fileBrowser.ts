/** Frontend contracts for file browsing/editing and core config (Issue #250, §21.3). */

export const FS_MAX_PATH_CHARS = 1024;
export const FS_MAX_WRITE_BYTES = 10 * 1024 * 1024;
export const FS_DIR_DISPLAY_LIMIT = 500;
export const CONFIG_MAX_TEXT_CHARS = 256 * 1024;

export type DirEntryInfo = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
};

export type StatInfo = {
  exists: boolean;
  isDir: boolean;
  isFile: boolean;
  size: number;
  path: string;
};

const SECRET_KEY_SUBSTRINGS = [
  'apikey',
  'api_key',
  'access_key',
  'secret_key',
  'client_secret',
  'authorization',
  'token',
  'secret',
  'password',
  'credential',
  'privatekey',
  'private_key',
];

const SECRET_MARKERS = [
  'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'glpat-', 'nvapi-',
  'xox', 'aiza', 'akia', 'eyj', 'npm_', 'pypi-', 'kova_canary_', '-----begin',
  'beginprivatekey', 'beginrsaprivatekey', 'beginopensshprivatekey',
];

function normalizeForSecretScan(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .toLowerCase();
}

function hasSecretMarker(value: string): boolean {
  const compact = normalizeForSecretScan(value);
  const lowerRaw = Array.from(value)
    .filter(c => !/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/.test(c))
    .join('')
    .toLowerCase();
  // Token-boundary check for `sk-` / `sk_` so words like "task-runner" pass.
  const skPattern = /(^|[^a-z0-9])sk\s*[-_]/;
  if (skPattern.test(lowerRaw)) return true;
  if (/bearer/.test(lowerRaw) && lowerRaw.trim().split(/\s+/).length >= 2) return true;
  return SECRET_MARKERS.some(marker => compact.includes(marker));
}

function isForbiddenConfigKey(key: string): boolean {
  const lower = normalizeForSecretScan(key);
  return SECRET_KEY_SUBSTRINGS.some(bad => lower.includes(bad));
}

/** Mirrors the backend raw-config credential guard before an IPC write is attempted. */
export function guardConfigPatch(value: unknown): void {
  if (typeof value === 'string') {
    if (hasSecretMarker(value)) {
      throw new Error('Refusing to store a value that looks like a secret or API key in config.json. Save credentials in Vault instead.');
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) guardConfigPatch(item);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenConfigKey(key)) {
        throw new Error('Refusing to store a credential-named key in config.json. Save credentials in Vault instead.');
      }
      guardConfigPatch(item);
    }
  }
}

export function validateFsPath(raw: unknown, label = 'Path'): string {
  if (typeof raw !== 'string') throw new Error(`${label} is required.`);
  const value = raw.trim();
  if (!value) throw new Error(`${label} is required.`);
  if (value.length > FS_MAX_PATH_CHARS || value.includes('\0')) {
    throw new Error(`${label} must be ${FS_MAX_PATH_CHARS} characters or fewer and contain no NUL.`);
  }
  if (value.split(/[\\/]/).some(part => part === '..')) {
    throw new Error('Parent-directory traversal ("..") is not allowed.');
  }
  return value;
}

export function parseDirEntries(value: unknown): DirEntryInfo[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed directory listing.');
  const entries: DirEntryInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.name !== 'string' || !record.name ||
      typeof record.path !== 'string' || !record.path ||
      typeof record.isDir !== 'boolean' ||
      typeof record.size !== 'number' || !Number.isFinite(record.size) || record.size < 0
    ) {
      continue;
    }
    entries.push({
      name: record.name,
      path: record.path,
      isDir: record.isDir,
      size: record.size,
    });
  }
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function parseStatInfo(value: unknown): StatInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned malformed file metadata.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.exists !== 'boolean' ||
    typeof record.isDir !== 'boolean' ||
    typeof record.isFile !== 'boolean' ||
    typeof record.size !== 'number' || !Number.isFinite(record.size) || record.size < 0 ||
    typeof record.path !== 'string'
  ) {
    throw new Error('The backend returned malformed file metadata.');
  }
  return {
    exists: record.exists,
    isDir: record.isDir,
    isFile: record.isFile,
    size: record.size,
    path: record.path,
  };
}

export function validateFileWriteContent(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('File content must be text.');
  if (new TextEncoder().encode(raw).length > FS_MAX_WRITE_BYTES) {
    throw new Error('Content exceeds the 10 MB write limit.');
  }
  return raw;
}

export function parseConfigObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed config object.');
  }
  return value as Record<string, unknown>;
}

export function stringifyConfig(value: Record<string, unknown>): string {
  return JSON.stringify(value, null, 2);
}

/** Parses the raw config patch editor; rejects `settings` and credential-shaped keys/values. */
export function validateConfigPatchText(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('Enter a JSON config patch.');
  if (raw.length > CONFIG_MAX_TEXT_CHARS) throw new Error('Config patch is too large for the editor.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Config patch must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Config patch must be a JSON object.');
  }
  const object = parsed as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(object, 'settings')) {
    throw new Error('Use Workspace settings to modify the typed settings section.');
  }
  guardConfigPatch(object);
  return object;
}

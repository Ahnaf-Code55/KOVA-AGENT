/** Frontend contracts and validation for the unified Extensions registry (Issue #261). */

export const EXTENSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const EXTENSION_MAX_NAME_CHARS = 80;
export const EXTENSION_MAX_DESCRIPTION_CHARS = 500;
export const EXTENSION_MAX_COMMAND_CHARS = 64;
export const EXTENSION_MAX_ARGS = 32;
export const EXTENSION_MAX_ARG_CHARS = 512;
export const EXTENSION_MAX_URL_CHARS = 2048;
export const EXTENSION_MAX_SECRET_NAME_CHARS = 96;
export const EXTENSION_MAX_BUNDLE_PATH_CHARS = 1024;
export const EXTENSION_MAX_MANIFEST_CHARS = 16 * 1024;
export const EXTENSION_MAX_TOOLS = 256;
export const EXTENSION_MAX_TOOL_NAME_CHARS = 128;
export const EXTENSION_MAX_TOOL_DESCRIPTION_CHARS = 1024;
export const EXTENSION_MAX_BUNDLES = 200;

export type McpTransport = 'stdio' | 'https';

export type McpServer = {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  secretName: string | null;
  enabled: boolean;
};

export type McpToolMeta = {
  name: string;
  description: string;
};

export type McpServerInput = {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  secretName: string | null;
};

export type PluginKind = 'plugin' | 'skill';

export type PluginBundle = {
  id: string;
  name: string;
  kind: PluginKind;
  version: string | null;
  description: string;
  enabled: boolean;
  path: string;
  manifestFile: string;
};

export type PluginInspection = {
  id: string;
  kind: PluginKind;
  manifestFile: string;
  manifest: Record<string, unknown>;
};

const RAW_SECRET_MARKERS = [
  'ghp_', 'gho_', 'ghu_', 'ghs_', 'github_pat_', 'glpat-', 'nvapi-', 'xox',
  'aiza', 'akia', 'sk-live-', 'sk_live_', 'sk_test_', 'pypi-', '-----begin',
];

const SENSITIVE_KEY_SUBSTRINGS = ['token', 'secret', 'password', 'apikey', 'api_key', 'authorization', 'credential', 'privatekey', 'private_key'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  return /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(value);
}

function isSafeManifestFile(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 256 || hasControlChars(value)) return false;
  if (value === 'plugin.json' || value === 'SKILL.md') return true;
  if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/.test(value)) return false;
  const parts = value.split(/[\\/]/);
  if (parts.some(part => !part || part === '.' || part === '..')) return false;
  const leaf = parts[parts.length - 1];
  return leaf === 'plugin.json' || leaf === 'SKILL.md';
}

function looksLikeRawSecret(value: string): boolean {
  const compact = value.replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').toLowerCase();
  const lower = value.toLowerCase();
  if (/(^|[^a-z0-9])sk\s*[-_]/.test(lower)) return true;
  if (/bearer\s+\S+/.test(lower)) return true;
  return RAW_SECRET_MARKERS.some(marker => compact.includes(marker));
}

function validateText(raw: unknown, label: string, maxChars: number, required = true): string {
  if (typeof raw !== 'string') {
    if (!required) return '';
    throw new Error(`Enter ${label}.`);
  }
  const value = raw.trim();
  if (required && !value) throw new Error(`Enter ${label}.`);
  if (value.length > maxChars) throw new Error(`${label} must be ${maxChars} characters or fewer.`);
  if (hasControlChars(value)) throw new Error(`${label} must not contain control characters.`);
  return value;
}

export function isValidExtensionId(value: unknown): value is string {
  return typeof value === 'string' && EXTENSION_ID_PATTERN.test(value);
}

export function validateExtensionId(raw: unknown, label = 'ID'): string {
  if (typeof raw !== 'string') throw new Error(`Enter an ${label}.`);
  const value = raw.trim();
  if (!EXTENSION_ID_PATTERN.test(value)) {
    throw new Error(`${label} must be 1–64 characters using letters, numbers, ., _ or -, starting with a letter or number.`);
  }
  return value;
}

/** Binary names only: no paths, whitespace or shell metacharacters. */
export function validateMcpCommand(raw: unknown): string {
  const value = validateText(raw, 'a command binary name', EXTENSION_MAX_COMMAND_CHARS);
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value)) {
    throw new Error('Command must be a binary name only (letters, numbers, ., _, +, -); paths and shell characters are rejected.');
  }
  return value;
}

export function parseMcpArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const parts = Array.isArray(raw) ? raw : null;
  if (!parts) throw new Error('Arguments must be a list of text values.');
  if (parts.length > EXTENSION_MAX_ARGS) throw new Error(`Use ${EXTENSION_MAX_ARGS} arguments or fewer.`);
  const args: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string') throw new Error('Each argument must be text.');
    if (part.length > EXTENSION_MAX_ARG_CHARS) throw new Error(`Each argument must be ${EXTENSION_MAX_ARG_CHARS} characters or fewer.`);
    if (hasControlChars(part)) throw new Error('Arguments must not contain control characters.');
    args.push(part);
  }
  return args;
}

/** Splits a whitespace-separated argument string, honoring single/double quotes. */
export function parseMcpArgLine(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'string') throw new Error('Enter arguments as text.');
  if (hasControlChars(raw)) throw new Error('Arguments must not contain control characters.');
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      started = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        args.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote) throw new Error('Arguments contain an unclosed quote.');
  if (started) args.push(current);
  return parseMcpArgs(args);
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** HTTPS anywhere, plain HTTP only for loopback hosts; credentials embedded in URLs are rejected. */
export function validateMcpUrl(raw: unknown): string {
  const value = validateText(raw, 'a server URL', EXTENSION_MAX_URL_CHARS);
  if (/\s/.test(value)) throw new Error('Server URL must not contain spaces.');
  if (looksLikeRawSecret(value)) {
    throw new Error('Do not put raw API keys or tokens in the server URL. Save them in Vault and reference the key name instead.');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Enter a valid server URL.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Do not put credentials in the server URL. Reference a Vault key instead.');
  }
  if (parsed.protocol === 'https:') return parsed.toString();
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) return parsed.toString();
  throw new Error('Server URL must use https://, or http:// only for localhost/127.0.0.1/[::1].');
}

/** Vault key reference only; raw secret-shaped values are rejected. */
export function validateExtensionSecretName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('Secret reference must be a Vault key name.');
  const value = raw.trim();
  if (!value) return null;
  if (value.length > EXTENSION_MAX_SECRET_NAME_CHARS || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error('Secret reference must be a Vault key name (letters, numbers, ., _, -).');
  }
  if (looksLikeRawSecret(value)) {
    throw new Error('Do not paste a raw API key or token. Save it in Vault and reference the key name here.');
  }
  if ((value.includes('_') || value.includes('.')) === false) {
    throw new Error('Vault key names must contain an underscore or dot (for example provider_api_key).');
  }
  return value;
}

export function validateMcpServerInput(raw: {
  id: unknown;
  name: unknown;
  transport: unknown;
  command?: unknown;
  args?: unknown;
  url?: unknown;
  secretName?: unknown;
}): McpServerInput {
  const id = validateExtensionId(raw.id, 'server ID');
  const name = validateText(raw.name, 'a server name', EXTENSION_MAX_NAME_CHARS);
  if (raw.transport !== 'stdio' && raw.transport !== 'https') {
    throw new Error('Choose the stdio or https transport.');
  }
  const transport = raw.transport;
  const secretName = validateExtensionSecretName(raw.secretName);
  if (transport === 'stdio') {
    return {
      id,
      name,
      transport,
      command: validateMcpCommand(raw.command),
      args: parseMcpArgs(raw.args),
      url: null,
      secretName,
    };
  }
  if (raw.command !== undefined && raw.command !== null && String(raw.command).trim()) {
    throw new Error('HTTPS servers use a URL, not a command.');
  }
  return {
    id,
    name,
    transport,
    command: null,
    args: [],
    url: validateMcpUrl(raw.url),
    secretName,
  };
}

function parseMcpServerRecord(value: unknown): McpServer | null {
  if (!isRecord(value) || !isValidExtensionId(value.id)) return null;
  const name = typeof value.name === 'string' && value.name.trim() && value.name.trim().length <= EXTENSION_MAX_NAME_CHARS && !hasControlChars(value.name)
    ? value.name.trim()
    : null;
  if (!name) return null;
  if (value.transport !== 'stdio' && value.transport !== 'https') return null;
  let secretName: string | null = null;
  if (value.secretName !== null && value.secretName !== undefined) {
    try {
      secretName = validateExtensionSecretName(value.secretName);
    } catch {
      return null;
    }
  }
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : true;
  if (value.transport === 'stdio') {
    if (typeof value.command !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value.command)) return null;
    let args: string[] = [];
    if (value.args !== undefined) {
      if (!Array.isArray(value.args) || value.args.length > EXTENSION_MAX_ARGS || !value.args.every(item => typeof item === 'string' && item.length <= EXTENSION_MAX_ARG_CHARS && !hasControlChars(item))) {
        return null;
      }
      args = value.args as string[];
    }
    return { id: value.id, name, transport: 'stdio', command: value.command, args, url: null, secretName, enabled };
  }
  if (typeof value.url !== 'string' || value.url.length > EXTENSION_MAX_URL_CHARS) return null;
  if (hasControlChars(value.url) || /\s/.test(value.url) || looksLikeRawSecret(value.url)) return null;
  try {
    const parsedUrl = new URL(value.url);
    if (parsedUrl.username || parsedUrl.password) return null;
    if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && isLoopbackHost(parsedUrl.hostname))) {
      return null;
    }
  } catch {
    return null;
  }
  return { id: value.id, name, transport: 'https', command: null, args: [], url: value.url, secretName, enabled };
}

export function parseMcpServers(value: unknown): McpServer[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed MCP server list.');
  const servers: McpServer[] = [];
  for (const item of value) {
    const server = parseMcpServerRecord(item);
    if (server) servers.push(server);
  }
  return servers.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function parseMcpServer(value: unknown): McpServer {
  if (isRecord(value) && value.server !== undefined) return parseMcpServer(value.server);
  const server = parseMcpServerRecord(value);
  if (!server) throw new Error('The backend returned a malformed MCP server record.');
  return server;
}

export function parseMcpTools(value: unknown): McpToolMeta[] {
  if (!Array.isArray(value)) throw new Error('The backend returned malformed MCP tool metadata.');
  const tools: McpToolMeta[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || name.length > EXTENSION_MAX_TOOL_NAME_CHARS || hasControlChars(name)) continue;
    const description = typeof item.description === 'string'
      ? item.description.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ').trim().slice(0, EXTENSION_MAX_TOOL_DESCRIPTION_CHARS)
      : '';
    tools.push({ name, description });
    if (tools.length >= EXTENSION_MAX_TOOLS) break;
  }
  return tools.sort((a, b) => a.name.localeCompare(b.name));
}

function parsePlugin(value: unknown): PluginBundle | null {
  if (!isRecord(value) || !isValidExtensionId(value.id)) return null;
  const kind = value.kind === 'plugin' || value.kind === 'skill' ? value.kind : null;
  if (!kind) return null;
  const name = typeof value.name === 'string' && value.name.trim() && value.name.trim().length <= EXTENSION_MAX_NAME_CHARS && !hasControlChars(value.name)
    ? value.name.trim()
    : null;
  const path = typeof value.path === 'string' && value.path.trim() && value.path.trim().length <= EXTENSION_MAX_BUNDLE_PATH_CHARS && !hasControlChars(value.path)
    ? value.path.trim()
    : null;
  const manifestFile = isSafeManifestFile(value.manifestFile) ? value.manifestFile.trim() : null;
  if (!name || !path || !manifestFile) return null;
  const version = typeof value.version === 'string' && value.version.trim() && !hasControlChars(value.version)
    ? value.version.trim().slice(0, 64)
    : null;
  const description = typeof value.description === 'string'
    ? value.description.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ').trim().slice(0, EXTENSION_MAX_DESCRIPTION_CHARS)
    : '';
  return {
    id: value.id,
    name,
    kind,
    version,
    description,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    path,
    manifestFile,
  };
}

export function parsePluginBundles(value: unknown): PluginBundle[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed plugin list.');
  const bundles: PluginBundle[] = [];
  for (const item of value) {
    const bundle = parsePlugin(item);
    if (bundle) bundles.push(bundle);
    if (bundles.length >= EXTENSION_MAX_BUNDLES) break;
  }
  return bundles.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function parsePluginBundle(value: unknown): PluginBundle {
  if (isRecord(value) && value.bundle !== undefined) return parsePluginBundle(value.bundle);
  const bundle = parsePlugin(value);
  if (!bundle) throw new Error('The backend returned a malformed plugin bundle record.');
  return bundle;
}

export function parsePluginInspection(value: unknown): PluginInspection {
  if (!isRecord(value) || !isValidExtensionId(value.id)) {
    throw new Error('The backend returned a malformed plugin manifest.');
  }
  const kind = value.kind === 'plugin' || value.kind === 'skill' ? value.kind : null;
  if (!kind) throw new Error('The backend returned a malformed plugin manifest.');
  const manifestFile = isSafeManifestFile(value.manifestFile) ? value.manifestFile.trim() : null;
  if (!manifestFile) {
    throw new Error('The backend returned a malformed plugin manifest.');
  }
  if (!isRecord(value.manifest)) throw new Error('The backend returned a malformed plugin manifest.');
  return { id: value.id, kind, manifestFile, manifest: value.manifest };
}

/** Validates a local bundle directory path before asking the backend to inspect it. */
export function validateBundlePath(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Enter a local bundle path.');
  const value = raw.trim();
  if (!value) throw new Error('Enter a local bundle path.');
  if (value.length > EXTENSION_MAX_BUNDLE_PATH_CHARS) throw new Error('Bundle path must be 1024 characters or fewer.');
  if (hasControlChars(value)) throw new Error('Bundle path must not contain control characters.');
  if (value.split(/[\\/]/).some(part => part === '..')) {
    throw new Error('Parent-directory traversal ("..") is not allowed in bundle paths.');
  }
  return value;
}

function redactManifestValue(value: unknown, key: string): unknown {
  const lowerKey = key.toLowerCase();
  if (SENSITIVE_KEY_SUBSTRINGS.some(bad => lowerKey.includes(bad))) return '[redacted]';
  if (typeof value === 'string') {
    if (looksLikeRawSecret(value)) return '[redacted]';
    return value.length > 2000 ? `${value.slice(0, 1999)}…` : value;
  }
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactManifestValue(item, ''));
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value).slice(0, 100)) {
      output[childKey] = redactManifestValue(childValue, childKey);
    }
    return output;
  }
  return value;
}

/** Redacts credential-shaped keys/values and bounds the manifest preview text. */
export function formatManifestForDisplay(inspection: PluginInspection): string {
  let text: string;
  try {
    text = JSON.stringify(redactManifestValue(inspection.manifest, ''), null, 2);
  } catch {
    return '[manifest cannot be displayed]';
  }
  return text.length > EXTENSION_MAX_MANIFEST_CHARS
    ? `${text.slice(0, EXTENSION_MAX_MANIFEST_CHARS - 1)}…`
    : text;
}

export function extensionKindLabel(kind: PluginKind): string {
  return kind === 'plugin' ? 'Plugin' : 'Skill';
}

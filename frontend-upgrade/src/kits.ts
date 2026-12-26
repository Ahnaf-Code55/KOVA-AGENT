import { safeGetItem, safeSetItem } from './storage.ts';

export type KitKind = 'html' | 'svg' | 'markdown' | 'json' | 'csv' | 'mermaid' | 'code';

export type KitItem = {
  id: string;
  title: string;
  kind: KitKind;
  language: string;
  content: string;
  sourcePrompt?: string;
  createdAtMs: number;
  version: number;
};

export const MAX_KITS = 40;
export const MAX_KIT_CHARS = 200_000;

const KIND_LABELS: Record<KitKind, string> = {
  html: 'HTML',
  svg: 'SVG',
  markdown: 'Markdown',
  json: 'JSON',
  csv: 'CSV',
  mermaid: 'Diagram',
  code: 'Code',
};

const EXT_MAP: Record<string, string> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  md: 'md',
  markdown: 'md',
  json: 'json',
  csv: 'csv',
  mermaid: 'mmd',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  jsx: 'jsx',
  css: 'css',
  rs: 'rs',
  rust: 'rs',
  py: 'py',
  python: 'py',
  sh: 'sh',
  bash: 'sh',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  go: 'go',
  txt: 'txt',
};

export function kitKindLabel(kind: KitKind, language?: string): string {
  if (kind === 'code' && language) {
    const clean = language.trim().toLowerCase();
    if (clean === 'tsx' || clean === 'jsx' || clean === 'sql' || clean === 'css') return clean.toUpperCase();
    if (clean === 'ts' || clean === 'typescript') return 'TypeScript';
    if (clean === 'js' || clean === 'javascript') return 'JavaScript';
    if (clean === 'rs' || clean === 'rust') return 'Rust';
    if (clean === 'py' || clean === 'python') return 'Python';
    if (clean === 'sh' || clean === 'bash') return 'Shell';
    if (clean.length <= 12) return clean.charAt(0).toUpperCase() + clean.slice(1);
  }
  return KIND_LABELS[kind] ?? 'Code';
}

export function kitFileExtension(kind: KitKind, language?: string): string {
  const lang = (language ?? '').trim().toLowerCase();
  if (lang === 'javascript') return 'js';
  if (lang && EXT_MAP[lang]) return EXT_MAP[lang];
  if (kind === 'html') return 'html';
  if (kind === 'svg') return 'svg';
  if (kind === 'markdown') return 'md';
  if (kind === 'json') return 'json';
  if (kind === 'csv') return 'csv';
  if (kind === 'mermaid') return 'mmd';
  return 'txt';
}

export function classifyKitKind(language: string, content: string): KitKind {
  const lang = language.trim().toLowerCase();
  if (lang === 'html' || lang === 'htm') return 'html';
  if (lang === 'svg') return 'svg';
  if (lang === 'md' || lang === 'markdown') return 'markdown';
  if (lang === 'json') return 'json';
  if (lang === 'csv') return 'csv';
  if (lang === 'mermaid') return 'mermaid';
  const head = content.trimStart().slice(0, 200).toLowerCase();
  if (!lang && (head.startsWith('<!doctype html') || head.startsWith('<html'))) return 'html';
  if (!lang && head.startsWith('<svg')) return 'svg';
  return 'code';
}

function inferKitTitle(kind: KitKind, language: string, content: string, explicitTitle?: string): string {
  const cleanExplicit = explicitTitle?.replace(/[\r\n\0]/g, '').trim().slice(0, 64);
  if (cleanExplicit) return cleanExplicit;
  if (kind === 'html') {
    const titleMatch = content.match(/<title[^>]*>([^<]{1,64})<\/title>/i);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    const h1Match = content.match(/<h1[^>]*>([^<]{1,64})<\/h1>/i);
    if (h1Match?.[1]?.trim()) return h1Match[1].trim();
  }
  if (kind === 'markdown') {
    const heading = content.match(/^#{1,2}\s+(.{1,64})$/m);
    if (heading?.[1]?.trim()) return heading[1].trim();
  }
  if (kind === 'code') {
    const fnMatch = content.match(/(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|struct|enum|def|fn)\s+([A-Za-z_][A-Za-z0-9_]{0,40})/);
    if (fnMatch?.[1]) return fnMatch[1];
  }
  return `${kitKindLabel(kind, language)} Kit`;
}

/**
 * Extracts reusable Kit artifacts from fenced code blocks in an assistant response.
 * Rich formats (HTML, SVG, Markdown, JSON, CSV, Mermaid) are always captured;
 * generic code blocks require >= 4 lines so tiny one-liner examples don't spam Kits.
 */
export function extractKitsFromOutput(
  output: string,
  turnId: string,
  sourcePrompt?: string,
  nowMs = Date.now(),
): KitItem[] {
  if (!output || typeof output !== 'string') return [];
  const kits: KitItem[] = [];
  const re = /```([A-Za-z0-9_+-]*)(?:[ \t]+(?:title=["']([^"'\n]{1,64})["']|([^\n]{1,64})))?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(output)) !== null) {
    const rawLang = (match[1] ?? '').trim().toLowerCase();
    const explicitTitle = (match[2] ?? match[3] ?? '').trim() || undefined;
    const rawBody = (match[4] ?? '').replace(/\s+$/, '');
    if (!rawBody.trim()) continue;
    const kind = classifyKitKind(rawLang, rawBody);
    const lines = rawBody.split('\n').length;
    const isRich = kind !== 'code';
    if (!isRich && lines < 4) continue;
    if (rawBody.length > MAX_KIT_CHARS) continue;
    const id = `kit-${turnId}-${idx}`;
    idx += 1;
    kits.push({
      id,
      title: inferKitTitle(kind, rawLang, rawBody, explicitTitle),
      kind,
      language: rawLang || kind,
      content: rawBody,
      sourcePrompt: sourcePrompt?.slice(0, 160),
      createdAtMs: nowMs + idx,
      version: 1,
    });
    if (kits.length >= 12) break;
  }
  return kits;
}

/** Merges new Kits into the workspace list, bumping version when the same id or title/kind updates. */
export function mergeKits(existing: KitItem[], incoming: KitItem[]): KitItem[] {
  const map = new Map<string, KitItem>();
  for (const item of existing) map.set(item.id, item);
  for (const item of incoming) {
    const prev = map.get(item.id);
    if (prev) {
      map.set(item.id, {
        ...item,
        version: prev.content === item.content ? prev.version : prev.version + 1,
      });
    } else {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, MAX_KITS);
}

export function kitsStorageKey(scope: string): string {
  const safe = scope.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'company';
  return `kova-kits:${safe}`;
}

export function isKitItem(raw: unknown): raw is KitItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  const validKinds = new Set<KitKind>(['html', 'svg', 'markdown', 'json', 'csv', 'mermaid', 'code']);
  return typeof o.id === 'string' && o.id.length > 0 && o.id.length <= 128
    && typeof o.title === 'string' && o.title.length > 0 && o.title.length <= 80
    && typeof o.kind === 'string' && validKinds.has(o.kind as KitKind)
    && typeof o.language === 'string' && o.language.length <= 32
    && typeof o.content === 'string' && o.content.length <= MAX_KIT_CHARS
    && typeof o.createdAtMs === 'number' && Number.isFinite(o.createdAtMs)
    && typeof o.version === 'number' && Number.isFinite(o.version) && o.version >= 1;
}

export function loadKits(scope: string): KitItem[] {
  const raw = safeGetItem(kitsStorageKey(scope));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isKitItem).slice(0, MAX_KITS);
  } catch {
    return [];
  }
}

export function saveKits(scope: string, kits: KitItem[]): void {
  const bounded = kits.filter(isKitItem).slice(0, MAX_KITS);
  safeSetItem(kitsStorageKey(scope), JSON.stringify(bounded));
}

export function buildKitDownloadFilename(kit: KitItem): string {
  const slug = kit.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'kit';
  return `${slug}.${kitFileExtension(kit.kind, kit.language)}`;
}

/** Parses CSV text safely into rows (RFC-4180 style quotes supported, bounded). */
export function parseCsvRows(content: string, maxRows = 120): { headers: string[]; rows: string[][] } {
  const lines: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i += 1;
      row.push(field.trim());
      field = '';
      if (row.some(cell => cell.length > 0)) lines.push(row);
      row = [];
      if (lines.length > maxRows) break;
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some(cell => cell.length > 0) && lines.length <= maxRows) lines.push(row);
  }
  return { headers: lines[0] ?? [], rows: lines.slice(1) };
}

export function formatJsonKit(content: string): { ok: true; formatted: string } | { ok: false; error: string } {
  try {
    return { ok: true, formatted: JSON.stringify(JSON.parse(content), null, 2) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
}

export type MarkdownBlock =
  | { type: 'h'; level: 1 | 2 | 3; text: string }
  | { type: 'p'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'quote'; text: string }
  | { type: 'hr' };

/** Pure block parser for safe React Markdown rendering (zero HTML injection). */
export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let listBuf: string[] = [];
  const flushList = () => {
    if (listBuf.length) {
      blocks.push({ type: 'ul', items: listBuf });
      listBuf = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      flushList();
      blocks.push({ type: 'hr' });
      continue;
    }
    const h = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flushList();
      blocks.push({ type: 'h', level: h[1].length as 1 | 2 | 3, text: h[2] });
      continue;
    }
    const li = trimmed.match(/^[-*+]\s+(.*)$/);
    if (li) {
      listBuf.push(li[1]);
      continue;
    }
    const q = trimmed.match(/^>\s?(.*)$/);
    if (q) {
      flushList();
      blocks.push({ type: 'quote', text: q[1] });
      continue;
    }
    flushList();
    blocks.push({ type: 'p', text: trimmed });
  }
  flushList();
  return blocks;
}

/** Builds a safe data URI for SVG preview via `<img>` (isolated from scripts & DOM). */
export function svgDataUri(svgContent: string): string | null {
  const trimmed = svgContent.trim();
  if (!/<svg[\s>]/i.test(trimmed)) return null;
  if (/<script[\s>]/i.test(trimmed) || /foreignObject/i.test(trimmed) || /\bon[a-z]+\s*=/i.test(trimmed)) {
    return null;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

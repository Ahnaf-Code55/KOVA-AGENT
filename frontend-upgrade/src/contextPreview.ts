const INSTRUCTION_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.hermes.md', '.cursorrules', 'SOUL.md', 'OPENCODE_HANDOFF.md']);
export const MAX_REF_TEXT = 16_384;

export type DiscoveredFile = { path: string; bytes: number; truncated: boolean };
export type Discovery = { files: DiscoveredFile[]; totalBytes: number };
export type RefPreview = { token: string; ok: boolean; bytes: number; content: string };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Malformed context preview response.');
  return value as Record<string, unknown>;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function validateRefText(value: string): string {
  if (value.length > MAX_REF_TEXT || value.includes('\0')) throw new Error('Enter valid preview text within 16,384 characters.');
  return value;
}

export function parseDiscovery(value: unknown): Discovery {
  const data = record(value);
  if (!count(data.totalBytes) || data.totalBytes > 24 * 1024 || !Array.isArray(data.files) || data.files.length > INSTRUCTION_FILES.size) {
    throw new Error('Malformed context discovery response.');
  }
  const seen = new Set<string>();
  const files = data.files.map((item): DiscoveredFile => {
    const file = record(item);
    if (typeof file.path !== 'string' || !INSTRUCTION_FILES.has(file.path) || seen.has(file.path) ||
      !count(file.bytes) || typeof file.truncated !== 'boolean' || typeof file.content !== 'string' ||
      file.content.length > 24 * 1024 || file.content.includes('\0')) throw new Error('Malformed context discovery response.');
    seen.add(file.path);
    return { path: file.path, bytes: file.bytes, truncated: file.truncated };
  });
  if (files.reduce((sum, file) => sum + file.bytes, 0) !== data.totalBytes) throw new Error('Malformed context discovery response.');
  return { files, totalBytes: data.totalBytes };
}

export function parseRefPreviews(value: unknown): RefPreview[] {
  if (!Array.isArray(value) || value.length > 10) throw new Error('Malformed reference preview response.');
  return value.map((item): RefPreview => {
    const ref = record(item);
    if (typeof ref.token !== 'string' || !ref.token.startsWith('@') || ref.token.length > 1024 ||
      typeof ref.ok !== 'boolean' || !count(ref.bytes) || ref.bytes > 12 * 1024 ||
      typeof ref.content !== 'string' || (ref.ok && (ref.content.length > 12 * 1024 || ref.content.includes('\0')))) {
      throw new Error('Malformed reference preview response.');
    }
    // Failed responses can contain host paths. Keep only the reason category.
    const content = ref.ok ? ref.content : ref.content.slice(0, 100).toLowerCase().includes('blocked')
      ? 'Blocked. Use a relative path inside the repository.'
      : 'Reference unavailable or outside the repository.';
    return { token: ref.token, ok: ref.ok, bytes: ref.bytes, content };
  });
}

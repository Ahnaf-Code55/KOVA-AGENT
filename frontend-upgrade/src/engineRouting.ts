export type AutoRunTarget =
  | { mode: 'engine' }
  | { mode: 'cli'; providerId?: 'claude-sub' | 'codex-sub' | 'gemini-sub' | 'opencode-sub' };

const CLI_EXPLICIT_RE = /(?:^|\s)(?:\/cli|@cli)\b|\b(?:use|via|with|run|switch to|using)\s+(?:the\s+)?(?:(claude|codex|gemini|opencode)\s+)?cli\b/i;

const PROVIDER_MAP: Record<string, 'claude-sub' | 'codex-sub' | 'gemini-sub' | 'opencode-sub'> = {
  claude: 'claude-sub',
  codex: 'codex-sub',
  gemini: 'gemini-sub',
  opencode: 'opencode-sub',
};

/**
 * Routes prompts to KOVA's native Rust Engine by default, switching silently
 * to a local CLI only when the user explicitly asks to run via CLI.
 */
export function detectRunTarget(prompt: string): AutoRunTarget {
  const match = CLI_EXPLICIT_RE.exec(prompt);
  if (!match) return { mode: 'engine' };
  const named = match[1]?.toLowerCase();
  if (named && PROVIDER_MAP[named]) {
    return { mode: 'cli', providerId: PROVIDER_MAP[named] };
  }
  return { mode: 'cli' };
}

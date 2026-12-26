/** Pure helpers for PromptBar `/` slash commands and `@` context mentions. */

export type PromptToken = {
  kind: 'at' | 'slash';
  query: string;
  start: number;
  end: number;
};

/**
 * Finds an active `/` or `@` token ending at `caret` (defaults to end of `draft`).
 * Allows `:`, `.`, `-`, `_`, and alphanumerics so `@mcp:github` and `@skill:audit` match.
 */
export function parsePromptToken(draft: string, caret?: number | null): PromptToken | null {
  const end =
    typeof caret === 'number' && Number.isFinite(caret)
      ? Math.max(0, Math.min(draft.length, caret))
      : draft.length;
  const before = draft.slice(0, end);
  const m = /(^|\s)([@/])([\w:.-]*)$/.exec(before);
  if (!m) return null;
  const start = m.index + m[1].length;
  return {
    kind: m[2] === '@' ? 'at' : 'slash',
    query: m[3].toLowerCase(),
    start,
    end,
  };
}

/** Splits a submitted slash command like `/browser https://example.com` into `[cmd, rest]`. */
export function splitSlashCommand(text: string): { cmd: string; rest: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const m = /^(\/[A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), rest: (m[2] ?? '').trim() };
}

const MENTION_HINTS: ReadonlyArray<[RegExp, string]> = [
  [/(^|\s)@browser\b/i, 'Use browser tools (browser_tabs / browser_snapshot / browser_action) or web_fetch to inspect the referenced browser tab.'],
  [/(^|\s)@web\b/i, 'Use web_search and web_fetch to ground the answer in live web results.'],
  [/(^|\s)@git\b/i, 'Inspect git status and git diff in the trusted repo before answering.'],
  [/(^|\s)@code\b/i, 'Search and read the relevant source files in the trusted repo.'],
  [/(^|\s)@docs\b/i, 'Search and read project docs/markdown files in the trusted repo.'],
  [/(^|\s)@terminal\b/i, 'Use run_command / shell diagnostics carefully when relevant.'],
  [/(^|\s)@mcp\b(?!:)/i, 'Use mounted MCP server tools when relevant.'],
  [/(^|\s)@computer\b/i, 'Reference local desktop/workspace status if needed.'],
  [/(^|\s)@skills\b(?!:)/i, 'Check active workspace skills if applicable.'],
  [/(^|\s)@plugins\b(?!:)/i, 'Check active workspace plugin bundles if applicable.'],
  [/(^|\s)@tasks\b/i, 'Consider active workspace tasks in your response.'],
  [/(^|\s)@kits\b/i, 'Format reusable outputs cleanly so they can be saved as Kits.'],
];

const TRAILING_CONTEXT_HINTS_RE = /(?:(?:\r?\n){1,2}\[Workspace context hints:[^\r\n\]]*\])+\s*$/;

/**
 * Adds concise, deterministic tool-routing hints when the user includes `@` mentions
 * so both cloud and smaller/free models know which tools/sources to consult.
 * Replaces any trailing hint block so newly added `@` mentions are reflected.
 */
export function expandAtMentions(text: string): string {
  const base = text.replace(TRAILING_CONTEXT_HINTS_RE, '');
  const hints: string[] = [];
  for (const [pattern, hint] of MENTION_HINTS) {
    if (pattern.test(base)) hints.push(hint);
  }
  const dynamicMatches = base.matchAll(/(?:^|\s)@(mcp|skill|plugin):([A-Za-z0-9._-]+)/gi);
  for (const m of dynamicMatches) {
    const kind = m[1].toLowerCase();
    const id = m[2];
    if (kind === 'mcp') {
      hints.push(`Prefer enabled MCP server '${id}' tools for this request.`);
    } else {
      hints.push(`Apply enabled ${kind} '${id}' if relevant.`);
    }
  }
  if (hints.length === 0) return base;
  const unique = Array.from(new Set(hints));
  return `${base}\n\n[Workspace context hints: ${unique.join(' ')}]`;
}

/** Strips trailing internal `[Workspace context hints: ...]` blocks without altering mid-text logs. */
export function stripContextHints(text: string): string {
  return text.replace(TRAILING_CONTEXT_HINTS_RE, '').trim();
}

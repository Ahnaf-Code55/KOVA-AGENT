export type MdBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'hr' }
  | { kind: 'p'; text: string };

/**
 * Distinct KOVA craft/precision thinking verbs (avoids cliché novelty words).
 */
export const KOVA_THINKING_VERBS = [
  'Charting',
  'Scoping',
  'Mapping',
  'Threading',
  'Drafting',
  'Calibrating',
  'Weighing',
  'Assembling',
  'Aligning',
  'Refining',
  'Resolving',
  'Checking',
] as const;

export function pickThinkingVerb(tick: number): string {
  return KOVA_THINKING_VERBS[Math.abs(tick) % KOVA_THINKING_VERBS.length];
}

export function parseMarkdownBlocks(input: string): MdBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  const isBlockStart = (line: string): boolean => {
    const t = line.trimStart();
    return (
      /^```/.test(t) ||
      /^#{1,4}\s+/.test(t) ||
      /^[-*+]\s+/.test(t) ||
      /^\d+[.)]\s+/.test(t) ||
      /^>\s?/.test(t) ||
      /^(-{3,}|\*{3,}|_{3,})\s*$/.test(t)
    );
  };

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = raw.trimStart().match(/^```([A-Za-z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trimStart())) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: buf.join('\n') });
      continue;
    }

    const headingMatch = raw.trimStart().match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(raw.trimStart())) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trimStart())) {
        buf.push(lines[i].trimStart().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: buf.join('\n') });
      continue;
    }

    if (/^[-*+]\s+/.test(raw.trimStart())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trimStart())) {
        items.push(lines[i].trimStart().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+[.)]\s+/.test(raw.trimStart())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trimStart())) {
        items.push(lines[i].trimStart().replace(/^\d+[.)]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const pBuf: string[] = [raw];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      pBuf.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'p', text: pBuf.join('\n') });
  }

  return blocks;
}

export type PaletteGroup = 'Navigate' | 'Actions' | 'Theme';

export const PALETTE_GROUPS: readonly PaletteGroup[] = ['Navigate', 'Actions', 'Theme'];

export type PaletteEntryKind = 'navigate' | 'action';

export type PaletteIconKey =
  | 'home'
  | 'layers'
  | 'sparkle'
  | 'check-square'
  | 'calendar'
  | 'search'
  | 'users'
  | 'user'
  | 'board'
  | 'list'
  | 'check-circle'
  | 'message'
  | 'activity'
  | 'database'
  | 'play'
  | 'external'
  | 'shield'
  | 'file-text'
  | 'flask'
  | 'close'
  | 'branch'
  | 'folder'
  | 'gear';

export type PaletteEntry = {
  id: string;
  label: string;
  group: PaletteGroup;
  kind: PaletteEntryKind;
  description: string;
  section?: string;
  keywords?: string[];
  shortcut?: string;
  icon?: PaletteIconKey;
  destructive?: boolean;
  confirmTitle?: string;
  confirmMessage?: string;
  confirmLabel?: string;
};

export type PaletteActionId =
  | 'relay-start'
  | 'relay-stop'
  | 'view-refresh'
  | 'eval-run-context'
  | 'checkpoint-save'
  | 'shortcuts-open'
  | 'theme-toggle';

export type PaletteSelectionDecision =
  | { status: 'noop' }
  | { status: 'confirm'; entry: PaletteEntry }
  | { status: 'execute'; entry: PaletteEntry };

const QUICK_JUMP_KEYWORDS: Record<string, string[]> = {
  'relay chat': ['jump', 'jump to relay chat', 'quick jump', 'relay', 'chat'],
  governor: ['jump', 'jump to governor', 'quick jump', 'governor', 'policy', 'budget'],
};

const QUICK_ACTIONS: readonly PaletteEntry[] = [
  {
    id: 'relay-start',
    label: 'Start Relay',
    group: 'Actions',
    kind: 'action',
    description: 'Start the local relay server',
    keywords: ['relay', 'start', 'launch', 'server', 'connect'],
    icon: 'play',
  },
  {
    id: 'relay-stop',
    label: 'Stop Relay',
    group: 'Actions',
    kind: 'action',
    description: 'Stop the running relay server',
    keywords: ['relay', 'stop', 'halt', 'disconnect', 'shutdown'],
    icon: 'close',
    destructive: true,
    confirmTitle: 'Stop Relay?',
    confirmMessage: 'This halts the active relay server and pauses connected sessions until restarted.',
    confirmLabel: 'Confirm stop',
  },
  {
    id: 'view-refresh',
    label: 'Refresh View',
    group: 'Actions',
    kind: 'action',
    description: 'Reload data for the current view',
    keywords: ['refresh', 'reload', 'sync', 'update', 'view'],
    icon: 'activity',
  },
  {
    id: 'eval-run-context',
    label: 'Run Context Eval',
    group: 'Actions',
    kind: 'action',
    description: 'Run the context evaluation suite',
    keywords: ['eval', 'context', 'run', 'test', 'score', 'benchmark'],
    icon: 'flask',
  },
  {
    id: 'checkpoint-save',
    label: 'Save Checkpoint',
    group: 'Actions',
    kind: 'action',
    description: 'Save a snapshot of the current workspace',
    keywords: ['checkpoint', 'save', 'snapshot', 'backup', 'state'],
    icon: 'check-circle',
  },
  {
    id: 'shortcuts-open',
    label: 'Open Shortcuts Help',
    group: 'Actions',
    kind: 'action',
    description: 'Show the keyboard shortcuts overlay',
    keywords: ['shortcuts', 'help', 'keyboard', 'keys', 'hotkeys'],
    shortcut: '?',
    icon: 'list',
  },
  {
    id: 'theme-toggle',
    label: 'Toggle Dark/Light',
    group: 'Theme',
    kind: 'action',
    description: 'Switch between dark and light theme',
    keywords: ['theme', 'dark', 'light', 'mode', 'appearance', 'color'],
    icon: 'sparkle',
  },
];

export function buildDefaultPaletteEntries(sections: string[]): PaletteEntry[] {
  const seen = new Set<string>();
  const navigateEntries: PaletteEntry[] = [];

  for (const rawSection of sections) {
    const section = rawSection.trim();
    if (!section) continue;
    const key = section.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    navigateEntries.push({
      id: `nav:${section}`,
      label: section,
      group: 'Navigate',
      kind: 'navigate',
      section,
      description: 'Open view',
      keywords: QUICK_JUMP_KEYWORDS[key],
    });
  }

  if (!seen.has('relay chat')) {
    navigateEntries.push({
      id: 'jump-relay-chat',
      label: 'Jump to Relay chat',
      group: 'Navigate',
      kind: 'navigate',
      section: 'Relay chat',
      description: 'Quick jump',
      keywords: QUICK_JUMP_KEYWORDS['relay chat'],
      icon: 'message',
    });
  }

  if (!seen.has('governor')) {
    navigateEntries.push({
      id: 'jump-governor',
      label: 'Jump to Governor',
      group: 'Navigate',
      kind: 'navigate',
      section: 'Governor',
      description: 'Quick jump',
      keywords: QUICK_JUMP_KEYWORDS.governor,
      icon: 'shield',
    });
  }

  return [...navigateEntries, ...QUICK_ACTIONS.map(entry => ({ ...entry, keywords: entry.keywords ? [...entry.keywords] : undefined }))];
}

export function filterPaletteEntries(entries: PaletteEntry[], query: string): PaletteEntry[] {
  const term = query.trim().toLowerCase();
  if (!term) return entries.slice();
  const tokens = term.split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    const haystack = [
      entry.label,
      entry.description,
      entry.group,
      entry.section ?? '',
      ...(entry.keywords ?? []),
    ].join(' ').toLowerCase();
    return haystack.includes(term) || tokens.every(token => haystack.includes(token));
  });
}

export function groupPaletteEntries(entries: PaletteEntry[]): Array<{ group: PaletteGroup; items: PaletteEntry[] }> {
  const buckets = new Map<PaletteGroup, PaletteEntry[]>();
  for (const group of PALETTE_GROUPS) buckets.set(group, []);
  for (const entry of entries) {
    const bucket = buckets.get(entry.group);
    if (bucket) bucket.push(entry);
  }
  return PALETTE_GROUPS
    .map(group => ({ group, items: buckets.get(group) ?? [] }))
    .filter(section => section.items.length > 0);
}

export function clampPaletteIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  if (!Number.isFinite(index) || index < 0) return 0;
  if (index >= count) return count - 1;
  return Math.trunc(index);
}

export function resolvePaletteSelection(
  entry: PaletteEntry | undefined,
  pendingConfirmId: string | null,
): PaletteSelectionDecision {
  if (!entry) return { status: 'noop' };
  if (entry.destructive && pendingConfirmId !== entry.id) {
    return { status: 'confirm', entry };
  }
  return { status: 'execute', entry };
}

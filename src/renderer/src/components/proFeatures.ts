export type AccentSkin = 'amber' | 'blue' | 'violet' | 'emerald' | 'rose';

export const ACCENT_SKINS: Array<{ key: AccentSkin; label: string; swatch: string }> = [
  { key: 'amber', label: 'Solar Amber', swatch: '#f5b727' },
  { key: 'blue', label: 'Studio Blue', swatch: '#3b82f6' },
  { key: 'violet', label: 'Night Violet', swatch: '#8b5cf6' },
  { key: 'emerald', label: 'Terminal Green', swatch: '#10b981' },
  { key: 'rose', label: 'Coral Rose', swatch: '#f43f5e' }
];

export interface SquadPreset {
  id: string;
  name: string;
  desc: string;
  badge: string;
  members: Array<{ role: string; modelHint: string }>;
  kickoffPrompt: string;
}

export const SQUAD_PRESETS: SquadPreset[] = [
  {
    id: 'code-team',
    name: 'Code Team',
    desc: 'Architect plans, Coder ships, Reviewer verifies tests & diffs.',
    badge: '3 roles',
    members: [
      { role: 'Architect', modelHint: 'Flagship reasoning' },
      { role: 'Builder', modelHint: 'Fast coding model' },
      { role: 'Reviewer', modelHint: 'Critic & tests' }
    ],
    kickoffPrompt: 'Form a Code Team workflow (Architect → Builder → Reviewer). Break down the next task, implement it cleanly, and verify with typecheck & tests.'
  },
  {
    id: 'desktop-ops',
    name: 'Desktop Operator',
    desc: 'Uses DeskDive MCP to inspect the screen, click, and automate apps.',
    badge: 'DeskDive',
    members: [
      { role: 'Operator', modelHint: 'Vision + tool calling' },
      { role: 'Safety Check', modelHint: 'Double-Esc stop ready' }
    ],
    kickoffPrompt: 'Switch to Desktop Operator mode (confirm before destructive clicks; remember double-Esc emergency stop). Describe what is on screen and await instructions.'
  },
  {
    id: 'research-squad',
    name: 'Research Squad',
    desc: 'Deep web research, comparison matrix, and crisp executive summary.',
    badge: '2 roles',
    members: [
      { role: 'Scout', modelHint: 'Fast search' },
      { role: 'Analyst', modelHint: 'Synthesis & citations' }
    ],
    kickoffPrompt: 'Start a Research Squad brief: gather sources, cross-check claims, and produce a concise comparison table with links.'
  },
  {
    id: 'launch-crew',
    name: 'Launch & Marketing',
    desc: 'Turns features into changelogs, release posts, and landing-page copy.',
    badge: '2 roles',
    members: [
      { role: 'Copywriter', modelHint: 'Creative tone' },
      { role: 'Editor', modelHint: 'Plain-word polish' }
    ],
    kickoffPrompt: 'Prepare launch assets from recent git changes: changelog bullets, social post draft, and a sharp 1-line headline.'
  }
];

export interface RouteDecision {
  tier: 'fast' | 'balanced' | 'flagship';
  label: string;
  reason: string;
}

/** Lightweight client-side Smart Model Router heuristic. */
export function routePromptComplexity(text: string): RouteDecision {
  const t = text.trim().toLowerCase();
  const len = t.length;
  const hardHints = /\b(architect|refactor|security|audit|debug|race condition|migration|optimize|rewrite|database|rust|kernel)\b/;
  const easyHints = /\b(summarize|typo|rename|hello|hi|status|format|list|explain briefly|translate)\b/;

  if (hardHints.test(t) || len > 260) {
    return { tier: 'flagship', label: 'Flagship', reason: 'complex engineering prompt' };
  }
  if (easyHints.test(t) || len < 45) {
    return { tier: 'fast', label: 'Fast / Free', reason: 'quick low-complexity task' };
  }
  return { tier: 'balanced', label: 'Balanced', reason: 'standard multi-step task' };
}

export interface RoutineItem {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  lastRun?: string;
}

export interface ReplayEvent {
  id: string;
  at: string;
  agentName: string;
  kind: 'prompt' | 'steer' | 'review' | 'race' | 'squad' | 'desktop';
  text: string;
}

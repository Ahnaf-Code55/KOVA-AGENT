import type { WorkIconName } from './screens/work-icons';

export type ShellNavItem = {
  label: string;
  icon: WorkIconName;
  hint: string;
};

export type ShellNavGroup = {
  id: string;
  label: string;
  items: ShellNavItem[];
};

/** Canonical KOVA v1.0 navigation map used by the sidebar and command palette. */
export const NAV_GROUPS: ShellNavGroup[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    items: [
      { label: 'Overview', icon: 'home', hint: 'Workspace overview and live summary' },
      { label: 'Workspaces', icon: 'layers', hint: 'Departments, channels and team structure' },
      { label: 'AI Team', icon: 'sparkle', hint: 'Agents, settings and assigned tasks' },
      { label: 'Tasks', icon: 'check-square', hint: 'Workspace task board and list' },
      { label: 'Meetings', icon: 'calendar', hint: 'Meeting notes and participants' },
      { label: 'People', icon: 'users', hint: 'Contacts and direct messages' },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { label: 'Relay chat', icon: 'message', hint: 'Shared office rooms and messages' },
      { label: 'Live dashboard', icon: 'activity', hint: 'Harness stream, leases and handoffs' },
      { label: 'Governor', icon: 'shield', hint: 'Breakers, budgets and reflections' },
      { label: 'Evals', icon: 'flask', hint: 'Eval runs, comparisons and benchmarks' },
    ],
  },
  {
    id: 'system',
    label: 'System',
    items: [
      { label: 'Diagnostics', icon: 'database', hint: 'Usage, audit log and harness state' },
      { label: 'Checkpoints', icon: 'branch', hint: 'Git snapshots and restore' },
      { label: 'Vault', icon: 'wallet', hint: 'Secrets and context cache' },
      { label: 'Workspace settings', icon: 'gear', hint: 'Switch or create workspaces' },
    ],
  },
];

export const sections = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.label));

const byLabel = new Map(NAV_GROUPS.flatMap((group) => group.items.map((item) => [item.label, item] as const)));

export function navItemFor(label: string): ShellNavItem | undefined {
  return byLabel.get(label);
}

export type TeamControlLevel = 'observer' | 'task-requests' | 'manage-members';
export type TeamPresenceState = 'live' | 'offline' | 'unknown';

export type TeamMemberRecord = {
  workspaceId: string;
  id: string;
  displayName: string;
  controlLevel: TeamControlLevel;
  pinnedAt: number;
};

export type TeamActivityRecord = {
  id: number;
  workspaceId: string;
  action: string;
  actor: string;
  subjectId: string;
  summary: string;
  createdAt: number;
};

export type TeamPresenceRecord = {
  workspaceId: string;
  memberId: string;
  kind: 'person' | 'agent';
  state: TeamPresenceState;
  source: string;
  observedAtMs: number | null;
};

export type TeamDisplayMember = {
  id: string;
  name: string;
  kind: 'person' | 'agent';
  controlLevel?: TeamControlLevel;
  presenceState: TeamPresenceState;
  presenceSource: string;
  online: boolean;
  isAgent: boolean;
};

export const TEAM_CONTROL_LEVELS: readonly TeamControlLevel[] = [
  'observer',
  'task-requests',
  'manage-members',
];

const ID_RE = /^[A-Za-z0-9._@-]{1,96}$/;
const CONTROL_SET = new Set<string>(TEAM_CONTROL_LEVELS);
const PRESENCE_SET = new Set<string>(['live', 'offline', 'unknown']);

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

export function isTeamMemberRecord(value: unknown): value is TeamMemberRecord {
  if (!isObj(value)) return false;
  return (
    typeof value.workspaceId === 'string' && value.workspaceId.length > 0 &&
    typeof value.id === 'string' && ID_RE.test(value.id) &&
    typeof value.displayName === 'string' && value.displayName.trim().length > 0 && value.displayName.length <= 80 &&
    typeof value.controlLevel === 'string' && CONTROL_SET.has(value.controlLevel) &&
    isFiniteInt(value.pinnedAt)
  );
}

export function isTeamActivityRecord(value: unknown): value is TeamActivityRecord {
  if (!isObj(value)) return false;
  return (
    isFiniteInt(value.id) &&
    typeof value.workspaceId === 'string' && value.workspaceId.length > 0 &&
    typeof value.action === 'string' && value.action.trim().length > 0 &&
    typeof value.actor === 'string' && value.actor.trim().length > 0 &&
    typeof value.subjectId === 'string' && value.subjectId.trim().length > 0 &&
    typeof value.summary === 'string' &&
    isFiniteInt(value.createdAt)
  );
}

export function isTeamPresenceRecord(value: unknown): value is TeamPresenceRecord {
  if (!isObj(value)) return false;
  return (
    typeof value.workspaceId === 'string' && value.workspaceId.length > 0 &&
    typeof value.memberId === 'string' && ID_RE.test(value.memberId) &&
    (value.kind === 'person' || value.kind === 'agent') &&
    typeof value.state === 'string' && PRESENCE_SET.has(value.state) &&
    typeof value.source === 'string' &&
    (value.observedAtMs === null || isFiniteInt(value.observedAtMs))
  );
}

export function parseTeamMembers(raw: unknown, workspaceId: string): TeamMemberRecord[] {
  if (!Array.isArray(raw)) throw new Error('Invalid team member payload.');
  return raw
    .filter(isTeamMemberRecord)
    .filter(row => row.workspaceId === workspaceId)
    .sort((a, b) => b.pinnedAt - a.pinnedAt || a.displayName.localeCompare(b.displayName));
}

export function parseTeamActivity(raw: unknown, workspaceId: string): TeamActivityRecord[] {
  if (!Array.isArray(raw)) throw new Error('Invalid team activity payload.');
  return raw
    .filter(isTeamActivityRecord)
    .filter(row => row.workspaceId === workspaceId)
    .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
}

export function parseTeamPresence(raw: unknown, workspaceId: string): TeamPresenceRecord[] {
  if (!Array.isArray(raw)) throw new Error('Invalid team presence payload.');
  return raw
    .filter(isTeamPresenceRecord)
    .filter(row => row.workspaceId === workspaceId);
}

export function formatPresenceLabel(state: TeamPresenceState): string {
  if (state === 'live') return 'Live';
  if (state === 'offline') return 'Offline';
  return 'Status unknown';
}

export function formatControlLevelLabel(level: TeamControlLevel): string {
  if (level === 'observer') return 'Observer';
  if (level === 'manage-members') return 'Manage members';
  return 'Task requests';
}

export function slugMemberId(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'member';
}

/**
 * Merges workspace-scoped members and AI agents with honest runtime presence.
 * Static agent `online` config flags are intentionally ignored: only
 * `team_presence_list` entries with `state === 'live'` count as live.
 */
export function mergeTeamDisplayMembers(
  members: TeamMemberRecord[],
  agents: Array<{ id: string; name: string }>,
  presence: TeamPresenceRecord[],
): TeamDisplayMember[] {
  const byKey = new Map<string, TeamPresenceRecord>();
  for (const entry of presence) {
    byKey.set(`${entry.kind}:${entry.memberId}`, entry);
  }
  const peopleRows: TeamDisplayMember[] = members.map(member => {
    const p = byKey.get(`person:${member.id}`);
    const state: TeamPresenceState = p?.state ?? 'unknown';
    return {
      id: member.id,
      name: member.displayName,
      kind: 'person',
      controlLevel: member.controlLevel,
      presenceState: state,
      presenceSource: p?.source ?? 'no_heartbeat_source',
      online: state === 'live',
      isAgent: false,
    };
  });
  const agentRows: TeamDisplayMember[] = agents.map(agent => {
    const p = byKey.get(`agent:${agent.id}`);
    const state: TeamPresenceState = p?.state ?? 'unknown';
    return {
      id: agent.id,
      name: agent.name,
      kind: 'agent',
      presenceState: state,
      presenceSource: p?.source ?? 'config_flag_only',
      online: state === 'live',
      isAgent: true,
    };
  });
  return [...peopleRows, ...agentRows];
}

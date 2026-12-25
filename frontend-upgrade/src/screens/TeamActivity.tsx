import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { extractWorkspaceAgents } from '../aiTeam';
import { isPersonRecord, type PersonRecord } from '../comms';
import {
  TEAM_CONTROL_LEVELS,
  formatControlLevelLabel,
  formatPresenceLabel,
  isTeamMemberRecord,
  mergeTeamDisplayMembers,
  parseTeamActivity,
  parseTeamMembers,
  parseTeamPresence,
  slugMemberId,
  type TeamActivityRecord,
  type TeamControlLevel,
  type TeamMemberRecord,
  type TeamPresenceRecord,
} from '../teamActivityLogic';
import CommunicationActions from './CommunicationActions';
import './team-activity.css';

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

export default function TeamActivity({
  workspaceId,
  onNavigate,
}: {
  workspaceId: string | null;
  onNavigate: (page: string) => void;
}) {
  const desktop = isTauri();
  const [members, setMembers] = useState<TeamMemberRecord[]>([]);
  const [people, setPeople] = useState<PersonRecord[]>([]);
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [presence, setPresence] = useState<TeamPresenceRecord[]>([]);
  const [history, setHistory] = useState<TeamActivityRecord[]>([]);
  const [panel, setPanel] = useState<'members' | 'add' | 'history' | null>('members');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [selectedPersonId, setSelectedPersonId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [controlLevel, setControlLevel] = useState<TeamControlLevel>('task-requests');

  const loadAll = useCallback(async () => {
    if (!desktop || !workspaceId) return;
    setLoading(true);
    setError('');
    try {
      const [rawMembers, rawPeople, rawAgents, rawActivity, rawPresence] = await Promise.all([
        invoke<unknown>('team_list_members', { workspaceId }),
        invoke<unknown>('people_list', { workspaceId }),
        invoke<unknown>('ai_team_list', { workspaceId }),
        invoke<unknown>('team_activity_list', { workspaceId, limit: 50 }),
        invoke<unknown>('team_presence_list', { workspaceId }),
      ]);
      const parsedPeople = Array.isArray(rawPeople)
        ? rawPeople.filter(isPersonRecord).filter(p => p.workspaceId === workspaceId)
        : [];
      const parsedAgents = extractWorkspaceAgents(rawAgents, workspaceId).map(a => ({ id: a.id, name: a.name }));
      setMembers(parseTeamMembers(rawMembers, workspaceId));
      setPeople(parsedPeople);
      setAgents(parsedAgents);
      setHistory(parseTeamActivity(rawActivity, workspaceId));
      setPresence(parseTeamPresence(rawPresence, workspaceId));
    } catch (reason) {
      setError(`Could not load team activity: ${String(reason)}`);
    } finally {
      setLoading(false);
    }
  }, [desktop, workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!desktop) {
    return (
      <main className="team-activity">
        <header>
          <div><h1>Team Activity</h1><p>Workspace-scoped team membership and activity</p></div>
        </header>
        <p role="status" className="team-preview-note">Open the desktop app to view and manage workspace team activity.</p>
      </main>
    );
  }

  if (!workspaceId) {
    return (
      <main className="team-activity">
        <header>
          <div><h1>Team Activity</h1><p>Workspace-scoped team membership and activity</p></div>
        </header>
        <p role="status" className="team-preview-note">Select a workspace in Workspace settings to view team activity.</p>
      </main>
    );
  }

  const displayMembers = mergeTeamDisplayMembers(members, agents, presence);
  const availablePeople = people.filter(p => !members.some(m => m.id === p.id));

  function handleSelectPerson(id: string) {
    setSelectedPersonId(id);
    const match = people.find(p => p.id === id);
    if (match) {
      setMemberId(match.id);
      setDisplayName(match.name);
    }
  }

  async function handleAddMember(event: FormEvent) {
    event.preventDefault();
    if (!workspaceId || busy) return;
    const cleanName = displayName.trim();
    const cleanId = (memberId.trim() || slugMemberId(cleanName));
    if (!cleanName) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await invoke<unknown>('team_member_add', {
        workspaceId,
        id: cleanId,
        displayName: cleanName,
        controlLevel,
      });
      if (!isTeamMemberRecord(saved)) {
        throw new Error('Unexpected response from team_member_add.');
      }
      setSelectedPersonId('');
      setMemberId('');
      setDisplayName('');
      setControlLevel('task-requests');
      setNotice(`Saved ${saved.displayName}.`);
      setPanel('members');
      await loadAll();
    } catch (reason) {
      setError(`Could not add collaborator: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(member: TeamMemberRecord) {
    if (!workspaceId || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await invoke<unknown>('team_member_remove', { workspaceId, id: member.id });
      setNotice(`Removed ${member.displayName}.`);
      await loadAll();
    } catch (reason) {
      setError(`Could not remove collaborator: ${String(reason)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="team-activity">
      <header>
        <div>
          <h1>Team Activity</h1>
          <p>Workspace-scoped collaboration roster and activity history</p>
        </div>
        <CommunicationActions
          members={displayMembers}
          menuLabel="Team settings"
          onContext={() => setPanel(panel === 'members' ? null : 'members')}
          contextExpanded={panel === 'members'}
          onAdd={() => { setError(''); setNotice(''); setPanel(panel === 'add' ? null : 'add'); }}
          addLabel="Add collaborator"
          onHistory={() => setPanel(panel === 'history' ? null : 'history')}
          actions={[
            { label: 'Manage members', run: () => setPanel('members') },
            { label: 'Refresh team', run: () => void loadAll() },
            { label: 'Team preferences', run: () => onNavigate('Workspace settings') },
            { label: 'Open dashboard', run: () => onNavigate('Live dashboard') },
          ]}
        />
      </header>

      <p className="team-preview-note">
        Workspace: <strong>{workspaceId}</strong> · Live presence reports <em>Status unknown</em> until a peer heartbeat source is connected.
      </p>

      {error && (
        <div role="alert" className="team-feedback team-error">
          <span>{error}</span>{' '}
          <button type="button" onClick={() => void loadAll()} disabled={loading || busy}>Retry</button>
        </div>
      )}
      {notice && <p role="status" className="team-feedback">{notice}</p>}
      {loading && <p role="status" className="team-preview-note">Loading workspace team data…</p>}

      {panel && (
        <section
          className="team-preview-panel"
          aria-label={panel === 'add' ? 'Add collaborator' : panel === 'history' ? 'Activity history' : 'Team members'}
        >
          <div className="team-panel-head">
            <h2>{panel === 'add' ? 'Add collaborator' : panel === 'history' ? 'Activity history' : 'Team members'}</h2>
            <button type="button" onClick={() => setPanel(null)} aria-label="Close panel">×</button>
          </div>

          {panel === 'members' && (
            displayMembers.length ? (
              <ul>
                {displayMembers.map(member => (
                  <li key={`${member.kind}:${member.id}`}>
                    <span>{member.name}{member.isAgent ? ' · Agent' : ''}</span>
                    <small>
                      {member.controlLevel ? `${formatControlLevelLabel(member.controlLevel)} · ` : ''}
                      {formatPresenceLabel(member.presenceState)}
                    </small>
                    {!member.isAgent && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const record = members.find(m => m.id === member.id);
                          if (record) void handleRemoveMember(record);
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="team-preview-note">No team members or AI agents recorded in this workspace yet.</p>
            )
          )}

          {panel === 'add' && (
            <form onSubmit={event => void handleAddMember(event)}>
              {availablePeople.length > 0 && (
                <label>
                  From workspace directory
                  <select value={selectedPersonId} onChange={event => handleSelectPerson(event.target.value)} disabled={busy}>
                    <option value="">Choose a contact (optional)</option>
                    {availablePeople.map(person => (
                      <option key={person.id} value={person.id}>{person.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Display name
                <input
                  required
                  maxLength={80}
                  value={displayName}
                  onChange={event => setDisplayName(event.target.value)}
                  placeholder="e.g. Rahat"
                  disabled={busy}
                />
              </label>
              <label>
                Member ID
                <input
                  value={memberId}
                  onChange={event => setMemberId(event.target.value)}
                  placeholder="auto from name"
                  pattern="[A-Za-z0-9._@-]{1,96}"
                  disabled={busy}
                />
              </label>
              <label>
                Role
                <select
                  value={controlLevel}
                  onChange={event => setControlLevel(event.target.value as TeamControlLevel)}
                  disabled={busy}
                >
                  {TEAM_CONTROL_LEVELS.map(level => (
                    <option key={level} value={level}>{formatControlLevelLabel(level)}</option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy || !displayName.trim()}>
                {busy ? 'Saving…' : 'Add collaborator'}
              </button>
            </form>
          )}

          {panel === 'history' && (
            history.length ? (
              <ul>
                {history.map(entry => (
                  <li key={entry.id}>
                    <span>{entry.summary}</span>
                    <small>{entry.actor} · {formatTimestamp(entry.createdAt)}</small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="team-preview-note">No team activity recorded in this workspace yet.</p>
            )
          )}
        </section>
      )}
    </main>
  );
}

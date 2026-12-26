import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { extractWorkspaceAgents } from '../aiTeam';
import { isPersonRecord } from '../comms';
import { GROUP_PREFIX, parseSharedGroup, parseGroups, type Group, type GroupMember } from '../groups';
import { safeGetItem, safeSetItem } from '../storage';
import { demoGroupMembers, type Workspace } from './People';
import { demoGroupAgents } from './AiTeam';
import RelayChat from './RelayChat';
import CommunicationActions from './CommunicationActions';
import { Icon } from './work-icons';
import './groups.css';

const memberKey = (member: GroupMember) => member.kind + ':' + member.id;
const GROUP_TEMPLATES = ['Release squad', 'Bug triage', 'Design review'] as const;

function MemberAvatars({ members }: { members: GroupMember[] }) {
  const shown = members.slice(0, 3);
  const extra = Math.max(0, members.length - shown.length);
  return (
    <span className="group-avatar-stack" aria-hidden="true">
      {shown.map(m => (
        <span key={memberKey(m)} className="group-avatar-dot" data-kind={m.kind}>
          {m.name.trim().slice(0, 1).toUpperCase()}
        </span>
      ))}
      {extra > 0 && <span className="group-avatar-dot group-avatar-more">+{extra}</span>}
    </span>
  );
}

export default function Groups({ workspaceId, workspace }: { workspaceId: string | null; workspace: Workspace }) {
  const desktop = isTauri();
  const scope = workspaceId ?? (desktop ? null : workspace);
  const storageKey = `kova-groups:preview:${scope}`;
  const [groups, setGroups] = useState<Group[]>(() => desktop ? [] : parseGroups(safeGetItem(storageKey)));
  const [members, setMembers] = useState<GroupMember[]>(() => desktop ? [] : [...demoGroupMembers(workspace), ...demoGroupAgents(workspace)]);
  const [selected, setSelected] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(!desktop);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState('');
  const pendingRoom = useRef<string | null>(null);

  useEffect(() => {
    if (!desktop || !workspaceId) return;
    let active = true;
    void Promise.all([
      invoke<unknown>('people_list', { workspaceId }),
      invoke<unknown>('ai_team_list', { workspaceId }),
      invoke<unknown>('groups_list', { workspaceId }),
    ]).then(([people, agents, records]) => {
      if (!active) return;
      if (!Array.isArray(people) || !Array.isArray(records)) throw new Error('Invalid group data.');
      const directory = [
        ...people.filter(isPersonRecord).filter(p => p.workspaceId === workspaceId).map(p => ({ id: p.id, name: p.name, kind: 'person' as const })),
        ...extractWorkspaceAgents(agents, workspaceId).map(a => ({ id: a.id, name: a.name, kind: 'agent' as const })),
      ];
      setGroups(records.map(record => parseSharedGroup(record, workspaceId, directory)));
      setMembers(directory);
      setReady(true);
    }).catch(reason => { if (active) setNotice('Could not load groups or members. ' + String(reason)); });
    return () => { active = false; };
  }, [desktop, workspaceId, storageKey, revision]);

  function save(next: Group[]) {
    setGroups(next);
    if (!safeSetItem(storageKey, JSON.stringify(next))) setNotice('Local group details could not be saved on this device.');
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scope || busy || !name.trim() || !chosen.length || chosen.length > 64) return;
    setBusy(true);
    setNotice('');
    try {
      const selectedMembers = members.filter(member => chosen.includes(memberKey(member)));
      let group: Group;
      if (editing && current) {
        if (desktop && workspaceId) {
          const record = await invoke('groups_update', {
            workspaceId, id: current.id, name: name.trim(),
            members: selectedMembers.map(({ kind, id }) => ({ kind, id })),
          });
          group = parseSharedGroup(record, workspaceId, members);
        } else {
          group = { ...current, name: name.trim(), members: selectedMembers };
        }
        const next = groups.map(item => item.id === group.id ? group : item);
        if (desktop) setGroups(next); else save(next);
      } else if (desktop && workspaceId) {
        const roomId = pendingRoom.current ??= GROUP_PREFIX + crypto.randomUUID();
        await invoke('relay_create_room', { workspaceId, roomId });
        const record = await invoke('groups_create', {
          workspaceId, name: name.trim(), roomId,
          members: selectedMembers.map(({ kind, id }) => ({ kind, id })),
        });
        group = parseSharedGroup(record, workspaceId, members);
        setGroups(previous => [group, ...previous]);
        pendingRoom.current = null;
      } else {
        group = { id: GROUP_PREFIX + crypto.randomUUID(), name: name.trim(), members: selectedMembers, messages: [] };
        save([...groups, group]);
      }
      setSelected(group.id);
      setCreating(false);
      setEditing(false);
      setName('');
      setChosen([]);
      setMessage('');
    } catch (reason) { setNotice('Could not save group. ' + String(reason)); }
    finally { setBusy(false); }
  }

  const current = groups.find(group => group.id === selected);
  function sendPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || !message.trim()) return;
    save(groups.map(group => group.id === current.id
      ? { ...group, messages: [...group.messages, message.trim()].slice(-200) } : group));
    setMessage('');
  }

  return <main className="groups-screen">
    <header className="groups-heading"><div><h1>Groups</h1><p>Conversations with people and AI agents.</p></div>
      <button type="button" onClick={() => { if (creating) pendingRoom.current = null; setCreating(!creating); setEditing(false); setName(''); setChosen([]); setNotice(''); }} disabled={!scope || !ready || busy}>
        {creating ? 'Cancel' : <><Icon name="plus" size={12} strokeWidth={2.2} /> Create group</>}
      </button>
    </header>
    {!scope && <p role="status">Connect a workspace in Workspace settings to create groups.</p>}
    {notice && <p role="alert">{notice}</p>}
    {scope && !ready && (notice
      ? <button type="button" onClick={() => { setNotice(''); setRevision(value => value + 1); }}>Retry loading groups</button>
      : <p role="status">Loading groups and members…</p>)}
    {creating && <form className="group-create" onSubmit={event => void create(event)}>
      <label>Group name <input value={name} onChange={event => setName(event.target.value)} maxLength={64} required /></label>
      <fieldset><legend>Members</legend>
        {(['person', 'agent'] as const).map(kind => <div key={kind}><strong>{kind === 'person' ? 'People' : 'Agents'}</strong>
          {members.filter(member => member.kind === kind).map(member => <label key={memberKey(member)}>
            <input type="checkbox" checked={chosen.includes(memberKey(member))} onChange={event => setChosen(previous =>
              event.target.checked ? [...previous, memberKey(member)] : previous.filter(id => id !== memberKey(member)))} />
            {member.name}
          </label>)}
          {!members.some(member => member.kind === kind) && <p>No {kind === 'person' ? 'people' : 'agents'} available.</p>}
        </div>)}
      </fieldset>
      {chosen.length > 64 && <p role="alert">Choose up to 64 members.</p>}
      <button type="submit" disabled={busy || !name.trim() || !chosen.length || chosen.length > 64}>{busy ? 'Saving…' : editing ? 'Save group' : 'Create group'}</button>
    </form>}
    <div className="groups-layout">
      <aside className="groups-list" aria-label="Groups">
        <div className="groups-list-head">
          <span>Channels</span>
          <span className="groups-count-pill">{groups.length}</span>
        </div>
        {groups.map((group, idx) => (
          <button
            key={group.id}
            type="button"
            className="groups-list-item"
            style={{ animationDelay: `${Math.min(idx * 45, 280)}ms` }}
            aria-current={selected === group.id ? 'true' : undefined}
            onClick={() => { setSelected(group.id); setMessage(''); setCreating(false); setEditing(false); }}
          >
            <MemberAvatars members={group.members} />
            <span className="groups-list-meta">
              <strong>{group.name}</strong>
              <small>{group.members.length} member{group.members.length === 1 ? '' : 's'}</small>
            </span>
          </button>
        ))}
        {!groups.length && (
          <div className="groups-list-empty">
            <span className="groups-empty-glyph" aria-hidden="true"><Icon name="users" size={15} strokeWidth={1.7} /></span>
            <p>No groups yet</p>
            <button
              type="button"
              className="groups-ghost-btn"
              disabled={!scope || !ready || busy}
              onClick={() => { setCreating(true); setEditing(false); setName(''); setChosen([]); setNotice(''); }}
            >
              New group
            </button>
          </div>
        )}
      </aside>
      <section className="group-conversation">
        {current ? <>
          <header className="group-conversation-head">
            <div className="group-head-identity">
              <MemberAvatars members={current.members} />
              <div>
                <h2>{current.name}</h2>
                <p>{current.members.length} participant{current.members.length === 1 ? '' : 's'} · {current.members.filter(m => m.kind === 'agent').length} AI</p>
              </div>
            </div>
            <CommunicationActions context="Members" members={current.members.map(member => ({ name: member.name, isAgent: member.kind === 'agent' }))}
              actions={[{ label: 'Edit group', run: () => {
                setName(current.name); setChosen(current.members.map(memberKey));
                setEditing(true); setCreating(true); setNotice('');
              } }]} />
          </header>
          {desktop ? <RelayChat key={current.id} workspaceId={workspaceId} fixedRoom={current.roomId} /> : <>
            <div className="group-messages" role="log" aria-label="Preview messages">
              {current.messages.map((text, index) => (
                <div key={index} className="group-msg-bubble">
                  <span className="group-msg-author">You</span>
                  <p>{text}</p>
                </div>
              ))}
              {!current.messages.length && (
                <div className="group-empty-thread">
                  <span className="groups-empty-ring" aria-hidden="true"><Icon name="message" size={16} strokeWidth={1.65} /></span>
                  <strong>Start the conversation</strong>
                  <p>Send a message to {current.name}.</p>
                </div>
              )}
            </div>
            <form className="group-compose" onSubmit={sendPreview}>
              <input aria-label="Group message" placeholder={`Message ${current.name}…`} value={message}
                onChange={event => setMessage(event.target.value)} maxLength={8192} />
              <button disabled={!message.trim()} type="submit" aria-label="Send message">Send</button>
            </form>
          </>}
        </> : (
          <div className="groups-empty-stage">
            <span className="groups-empty-ring" aria-hidden="true">
              <Icon name="users" size={20} strokeWidth={1.6} />
            </span>
            <h2>Start a group conversation</h2>
            <p>Bring teammates and AI agents into one shared thread.</p>
            <div className="groups-template-row">
              {GROUP_TEMPLATES.map(label => (
                <button
                  key={label}
                  type="button"
                  className="groups-chip"
                  disabled={!scope || !ready || busy}
                  onClick={() => { setCreating(true); setEditing(false); setName(label); setChosen([]); setNotice(''); }}
                >
                  + {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
    <p className="groups-note">{desktop
      ? 'Rooms are visible to the workspace. The member list identifies participants.'
      : 'Preview only. Groups and messages are saved on this device.'}</p>
  </main>;
}

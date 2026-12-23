import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  COMMS_CHANNELS,
  COMMS_MAX_BODY,
  channelLabel,
  contactIdFromName,
  deliveryLabel,
  formatCommsTime,
  isCommsChannel,
  isMessageRecord,
  isPersonRecord,
  mergePersonMessages,
  messageUtf8Bytes,
  personInitials,
} from '../comms';
import type { CommsChannel, MessageRecord, PersonRecord } from '../comms';
import { createRequestGate } from '../governorEvals';
import {
  bumpContactsRevision,
  bumpMessagesRevision,
  initialPeopleRevisions,
} from '../peopleRevisions';
import type { PeopleRevisions } from '../peopleRevisions';
import './people.css';
import './people-v1.css';

type Workspace = 'company' | 'personal';
type Drafts = Record<string, string>;
type MessageState = {
  key: string;
  items: MessageRecord[] | null;
  loading: boolean;
  error: string;
};
type SendStatus = { sending: boolean; error: string };
const HISTORY_LIMIT = 200;

function recordKey(workspaceId: string, personId: string): string {
  return `${workspaceId}:${personId}`;
}

/** Tauri-backed People & Messages screen. Browser preview uses the demo screen. */
export default function PeopleBackend({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const [people, setPeople] = useState<PersonRecord[] | null>(null);
  const [peopleLoading, setPeopleLoading] = useState(false);
  const [peopleError, setPeopleError] = useState('');
  const [revisions, setRevisions] = useState<PeopleRevisions>(initialPeopleRevisions);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');

  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newChannel, setNewChannel] = useState<CommsChannel>('internal');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState('');

  const [messageState, setMessageState] = useState<MessageState>({
    key: '',
    items: null,
    loading: false,
    error: '',
  });
  const [drafts, setDrafts] = useState<Drafts>({});
  const [sendStates, setSendStates] = useState<Record<string, SendStatus>>({});

  const peopleGate = useRef(createRequestGate());
  const messageGate = useRef(createRequestGate());
  const addGate = useRef(createRequestGate());
  const selectAfterLoadRef = useRef<{ workspaceId: string; id: string } | null>(null);

  // Scope every record to the active workspace even before the next effect runs.
  const scopedPeople = useMemo(
    () => (people ? people.filter((person) => person.workspaceId === workspaceId) : null),
    [people, workspaceId],
  );
  const active = useMemo(
    () => scopedPeople?.find((person) => person.id === selectedId) ?? scopedPeople?.[0],
    [scopedPeople, selectedId],
  );
  const activeKey = workspaceId && active ? recordKey(workspaceId, active.id) : '';
  const draft = activeKey ? drafts[activeKey] ?? '' : '';
  const messages = activeKey && messageState.key === activeKey ? messageState.items : null;
  const messagesLoading = activeKey
    ? messageState.key !== activeKey || messageState.loading
    : false;
  const messagesError = activeKey && messageState.key === activeKey ? messageState.error : '';
  const sendStatus = activeKey ? sendStates[activeKey] : undefined;
  const sending = !!sendStatus?.sending;
  const sendError = sendStatus?.error ?? '';
  function setSendStatus(key: string, status: SendStatus | null) {
    setSendStates((current) => {
      if (status === null) {
        if (!(key in current)) return current;
        const next = { ...current };
        delete next[key];
        return next;
      }
      return { ...current, [key]: status };
    });
  }
  const filtered = useMemo(() => {
    const list = scopedPeople ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((person) =>
      person.name.toLowerCase().includes(term) ||
      person.role.toLowerCase().includes(term) ||
      person.email.toLowerCase().includes(term) ||
      channelLabel(person.channel).toLowerCase().includes(term) ||
      person.id.toLowerCase().includes(term));
  }, [scopedPeople, query]);

  useEffect(() => {
    addGate.current.invalidate();
    selectAfterLoadRef.current = null;
    setAdding(false);
    setAddBusy(false);
    setAddError('');
    setNewName('');
    setNewRole('');
    setNewEmail('');
    setNewChannel('internal');
    setNotice('');
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) {
      setPeople(null);
      setPeopleError('');
      setPeopleLoading(false);
      return;
    }
    const gate = peopleGate.current;
    const token = gate.next();
    const preferred = selectAfterLoadRef.current;
    selectAfterLoadRef.current = null;
    setPeople(null);
    setPeopleLoading(true);
    setPeopleError('');
    setSelectedId('');
    setAddError('');
    invoke<unknown>('people_list', { workspaceId }).then((result) => {
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(result)) throw new Error('The backend returned a malformed contact list.');
      const valid = result
        .filter(isPersonRecord)
        .filter((person) => person.workspaceId === workspaceId)
        .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
      setPeople(valid);
      setSelectedId(preferred?.workspaceId === workspaceId && valid.some((person) => person.id === preferred.id)
        ? preferred.id
        : valid[0]?.id ?? '');
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setPeople([]);
      setPeopleError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setPeopleLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, revisions.contacts]);

  useEffect(() => {
    if (!workspaceId || !activeKey || !active) {
      setMessageState({ key: '', items: null, loading: false, error: '' });
      return;
    }
    const gate = messageGate.current;
    const token = gate.next();
    const personId = active.id;
    setMessageState({ key: activeKey, items: null, loading: true, error: '' });
    invoke<unknown>('messages_list', {
      workspaceId,
      personId,
      limit: HISTORY_LIMIT,
    }).then((result) => {
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(result)) throw new Error('The backend returned malformed message history.');
      const valid = result
        .filter(isMessageRecord)
        .filter((message) =>
          message.workspaceId === workspaceId && message.personId === personId);
      setMessageState((current) => current.key === activeKey
        ? { key: activeKey, items: mergePersonMessages(valid, [], HISTORY_LIMIT), loading: false, error: '' }
        : current);
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setMessageState((current) => current.key === activeKey
        ? { ...current, items: null, loading: false, error: String(reason) }
        : current);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, activeKey, active, revisions.messages]);

  useEffect(() => () => {
    peopleGate.current.invalidate();
    messageGate.current.invalidate();
    addGate.current.invalidate();
  }, []);

  function refresh() {
    setNotice('');
    setRevisions(bumpContactsRevision);
  }

  function retryThreadMessages() {
    setRevisions(bumpMessagesRevision);
  }

  async function addPerson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || addBusy) return;
    const name = newName.trim();
    if (!name) {
      setAddError('Enter a contact name.');
      return;
    }
    if (name.length > 256) {
      setAddError('Contact name must be 256 characters or fewer.');
      return;
    }
    const id = contactIdFromName(name, (scopedPeople ?? []).map((person) => person.id));
    const args: Record<string, unknown> = {
      workspaceId,
      id,
      name,
      role: newRole.trim(),
      email: newEmail.trim(),
      channel: newChannel,
    };
    const gate = addGate.current;
    const token = gate.next();
    setAddBusy(true);
    setAddError('');
    setNotice('');
    try {
      const result = await invoke<unknown>('people_upsert', args);
      if (!gate.isCurrent(token)) return;
      if (!isPersonRecord(result) || result.workspaceId !== workspaceId) {
        throw new Error('The backend returned a malformed contact.');
      }
      // Ignore any already-pending people_list response: it predates this
      // upsert and must not erase the new contact or move selection back.
      peopleGate.current.invalidate();
      selectAfterLoadRef.current = { workspaceId, id: result.id };
      setPeople((current) => {
        const rest = (current ?? []).filter((person) => person.id !== result.id);
        return [result, ...rest].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
      });
      setSelectedId(result.id);
      setPeopleError('');
      setAdding(false);
      setNewName('');
      setNewRole('');
      setNewEmail('');
      setNewChannel('internal');
      setNotice(`Added ${result.name}.`);
      setRevisions(bumpContactsRevision);
    } catch (reason) {
      if (gate.isCurrent(token)) setAddError(String(reason));
    } finally {
      if (gate.isCurrent(token)) setAddBusy(false);
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || !active || !activeKey || sending || messages === null) return;
    const key = activeKey;
    const body = draft.trim();
    if (!body) return;
    if (messageUtf8Bytes(body) > COMMS_MAX_BODY) {
      setSendStatus(key, { sending: false, error: 'Message must be 16384 bytes or fewer.' });
      return;
    }
    const rawDraft = drafts[key] ?? '';
    const personId = active.id;
    const channel = isCommsChannel(active.channel) ? active.channel : 'internal';
    setSendStatus(key, { sending: true, error: '' });
    setNotice('');
    try {
      const result = await invoke<unknown>('messages_send', {
        workspaceId,
        personId,
        channel,
        body,
      });
      if (!isMessageRecord(result) || result.workspaceId !== workspaceId || result.personId !== personId) {
        throw new Error('The backend returned a malformed message.');
      }
      setMessageState((current) => current.key === key && current.items
        ? { ...current, items: mergePersonMessages(current.items, [result], HISTORY_LIMIT) }
        : current);
      setDrafts((current) => current[key] === rawDraft ? { ...current, [key]: '' } : current);
      setSendStatus(key, null);
    } catch (reason) {
      setSendStatus(key, { sending: false, error: String(reason) });
    }
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load people and messages.</p>
    </main>;
  }

  const selected = active;

  return <div className="people-screen people-v1 people-people" data-screen="people">
    <aside className="people-side" aria-label="People and contacts">
      <div>
        <h2 className="people-side-title">People &amp; messages</h2>
        <p className="people-side-sub">
          {workspace === 'company' ? 'Company workspace' : 'Personal workspace'} · {workspaceId}
        </p>
      </div>

      <label className="people-search">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search contacts…"
          aria-label="Search contacts"
        />
      </label>

      {peopleError && (
        <div className="pv-error" role="alert">
          <span>Could not load contacts. {peopleError}</span>
          <button type="button" className="people-btn full" onClick={refresh} disabled={peopleLoading}>Retry contacts</button>
        </div>
      )}
      <div className="people-conv-list" role="list">
        {peopleLoading && scopedPeople === null && (
          <div className="pv-loading" role="status">
            <span className="pv-loading-label">Loading contacts…</span>
            <div className="pv-skeleton-stack" aria-hidden="true">
              <span className="pv-skeleton pv-skeleton--row" />
              <span className="pv-skeleton pv-skeleton--row" />
              <span className="pv-skeleton pv-skeleton--row" />
            </div>
          </div>
        )}
        {scopedPeople !== null && filtered.length === 0 && !peopleLoading && !peopleError && (
          <div className="pv-side-empty">
            {query.trim() ? 'No matching contacts.' : 'No contacts yet. Add a person below.'}
          </div>
        )}
        {filtered.map((person) => <button
          type="button"
          key={person.id}
          className={`people-conv-item ${selected?.id === person.id ? 'active' : ''}`}
          onClick={() => { setSelectedId(person.id); setNotice(''); }}
          aria-current={selected?.id === person.id ? 'true' : undefined}
        >
          <span className="people-avatar" aria-hidden="true">{personInitials(person.name)}</span>
          <span className="people-conv-body">
            <span className="people-conv-top">
              <span className="people-conv-name">{person.name}</span>
              <span className="people-conv-time">{channelLabel(person.channel)}</span>
            </span>
            <span className="people-conv-bottom">
              <span className="people-conv-preview">{person.role || person.email || person.id}</span>
            </span>
          </span>
        </button>)}
      </div>

      <button type="button" className="people-btn" onClick={() => { setAdding((value) => !value); setAddError(''); }}>
        {adding ? 'Cancel add person' : 'Add person'}
      </button>
      {adding && <form className="people-backend-form" onSubmit={addPerson}>
        <label>Name <input required maxLength={256} value={newName} onChange={(event) => setNewName(event.target.value)} /></label>
        <label>Role <input maxLength={256} value={newRole} onChange={(event) => setNewRole(event.target.value)} /></label>
        <label>Email <input type="email" maxLength={256} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label>
        <label>Channel <select value={newChannel} onChange={(event) => setNewChannel(event.target.value as CommsChannel)}>
          {COMMS_CHANNELS.map((channel) => <option key={channel} value={channel}>{channelLabel(channel)}</option>)}
        </select></label>
        <button type="submit" className="people-btn primary" disabled={addBusy || !newName.trim()}>
          {addBusy ? 'Saving…' : 'Save contact'}
        </button>
        {addError && <p className="people-empty" role="alert">{addError}</p>}
      </form>}

      <p className="people-demo-note" style={{ marginTop: 'auto' }}>
        Workspace-scoped Rust backend · {scopedPeople?.length ?? 0} contacts
      </p>
    </aside>

    <section className="people-chat-main" aria-label={selected ? `Conversation with ${selected.name}` : 'Conversation'}>
      {notice && <div className="people-demo-banner" role="status">
        <span>{notice}</span>
        <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}>×</button>
      </div>}
      {selected ? <>
        <header className="people-chat-head">
          <div className="people-chat-identity">
            <span className="people-avatar" aria-hidden="true">{personInitials(selected.name)}</span>
            <div>
              <h2>{selected.name}</h2>
              <div className="people-chat-meta">
                <span>{selected.role || 'Contact'}</span>
                <span>·</span>
                <span>{channelLabel(selected.channel)}</span>
              </div>
            </div>
          </div>
          <div className="people-chat-actions">
            <button type="button" className="people-btn" onClick={refresh} disabled={peopleLoading}>Refresh</button>
          </div>
        </header>

        <div className="people-thread" role="log" aria-live="polite">
          <div className="people-day-pill">{selected.email || selected.id}</div>
          {messagesError ? <div className="pv-error" role="alert">
            <span>Could not load messages. {messagesError}</span>
            <button type="button" className="people-btn primary" onClick={retryThreadMessages} disabled={peopleLoading}>Retry messages</button>
          </div>
            : messagesLoading || messages === null ? <div className="pv-thread-loading" role="status">
              <span className="pv-loading-label">Loading messages…</span>
              <div className="pv-skeleton-stack" aria-hidden="true">
                <span className="pv-skeleton pv-skeleton--bubble" />
                <span className="pv-skeleton pv-skeleton--bubble pv-skeleton--self" />
                <span className="pv-skeleton pv-skeleton--bubble" />
              </div>
            </div>
            : messages.length === 0 ? <div className="pv-empty-state">
              <strong>No messages yet</strong>
              <p>Send the first message to {selected.name} below.</p>
            </div>
            : messages.map((message) => {
              const outbound = message.direction === 'outbound';
              return <div key={message.id} className={`people-msg ${outbound ? 'self' : ''}`}>
                {!outbound && <span className="people-avatar sm" aria-hidden="true">{personInitials(selected.name)}</span>}
                <div className="people-msg-col">
                  <div className="people-bubble">{message.body}</div>
                  <span className="people-msg-time">
                    {formatCommsTime(message.createdAt)} · {channelLabel(message.channel)} · {deliveryLabel(message.deliveryStatus)}
                  </span>
                </div>
              </div>;
            })}
        </div>

        <div className="people-composer-wrap">
          <form className="people-composer" onSubmit={sendMessage}>
            <input
              type="text"
              value={draft}
              maxLength={COMMS_MAX_BODY}
              disabled={sending}
              onChange={(event) => {
                const value = event.target.value;
                const key = activeKey;
                setDrafts((current) => ({ ...current, [key]: value }));
                if (sendError) setSendStatus(key, null);
              }}
              placeholder={`Message ${selected.name}…`}
              aria-label={`Message ${selected.name}`}
            />
            <button
              type="submit"
              className="people-btn primary icon-only"
              aria-label="Send message"
              disabled={sending || !draft.trim() || messages === null}
            >
              {sending ? '…' : '➤'}
            </button>
          </form>
          {sendError && <p className="people-empty" role="alert">{sendError}</p>}
          <p className="people-demo-note">
            {isCommsChannel(selected.channel) && selected.channel === 'email'
              ? 'Email is sent through SMTP credentials in the Vault when configured; otherwise queued by the backend.'
              : 'Messages are stored in the workspace-scoped backend database.'}
          </p>
        </div>
      </> : peopleLoading ? (
        <div className="pv-detail-loading" role="status">
          <span className="pv-loading-label">Loading conversation…</span>
          <span className="pv-skeleton pv-skeleton--hero" aria-hidden="true" />
          <span className="pv-skeleton pv-skeleton--panel" aria-hidden="true" />
        </div>
      ) : (
        <div className="pv-empty-state">
          <strong>Select or add a contact</strong>
          <p>Choose a contact from the list to view messages, or add someone new.</p>
        </div>
      )}
    </section>

    <aside className="people-inspector" aria-label="Contact details">
      <div>
        <h2 className="people-side-title">Contact details</h2>
        <p className="people-side-sub">Workspace-scoped record</p>
      </div>
      {selected ? <>
        <div className="people-profile-card">
          <span className="people-avatar lg" aria-hidden="true">{personInitials(selected.name)}</span>
          <div>
            <h3>{selected.name}</h3>
            <p>{selected.role || 'Contact'}</p>
            <span className="people-badge neutral">{channelLabel(selected.channel)}</span>
          </div>
        </div>
        <hr className="people-divider" />
        <div className="people-info-row"><span className="people-info-label">Email</span><span className="people-info-value">{selected.email || 'Not set'}</span></div>
        <div className="people-info-row"><span className="people-info-label">Channel</span><span className="people-badge neutral">{channelLabel(selected.channel)}</span></div>
        <div className="people-info-row"><span className="people-info-label">Workspace</span><span className="people-info-value">{selected.workspaceId}</span></div>
        <div className="people-info-row"><span className="people-info-label">Updated</span><span className="people-info-value">{formatCommsTime(selected.updatedAt)}</span></div>
      </> : <p className="people-demo-note">Select a contact to inspect details.</p>}
    </aside>
  </div>;
}

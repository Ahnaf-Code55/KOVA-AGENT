import { useEffect, useState, useMemo, useRef, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  COMMS_CHANNELS,
  COMMS_MAX_BODY,
  channelLabel,
  deliveryLabel,
  formatCommsTime,
  isCommsChannel,
  personInitials,
} from '../comms';
import type { CommsChannel } from '../comms';
import { createPeopleController, recordKey } from '../peopleController';
import CommunicationActions from './CommunicationActions';
import './people.css';
import './people-v1.css';

type Workspace = 'company' | 'personal';

function SmtpReadiness() {
  const [status, setStatus] = useState<{ configured: boolean; hostPresent: boolean; userPresent: boolean; passPresent: boolean } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void invoke<NonNullable<typeof status>>('smtp_status').then(
      result => { if (active) setStatus(result); },
      reason => { if (active) setError(String(reason)); },
    );
    return () => { active = false; };
  }, []);
  if (error) return <p role="alert">SMTP status unavailable: {error}</p>;
  if (!status) return <p role="status">Checking SMTP configuration…</p>;
  return <p className="people-demo-note" role="status">{status.configured
    ? 'SMTP configured in Vault.'
    : 'SMTP needs ' + [!status.hostPresent && 'SMTP_HOST', !status.userPresent && 'SMTP_USER', !status.passPresent && 'SMTP_PASS'].filter(Boolean).join(', ') + ' in Vault.'}</p>;
}

/** Tauri-backed People & Messages screen. Browser preview uses the demo screen. */
export default function PeopleBackend({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const [profileKey, setProfileKey] = useState<string | null>(null);
  const controllerRef = useRef<ReturnType<typeof createPeopleController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createPeopleController({
      invoke: (command, args) => invoke<unknown>(command, args),
    });
  }
  const controller = controllerRef.current;
  const state = useSyncExternalStore(controller.subscribe, controller.getState);

  useEffect(() => {
    void controller.setWorkspace(workspaceId);
    return () => { controller.cancelPending(); };
  }, [controller, workspaceId]);

  const {
    people,
    peopleLoading,
    peopleError,
    selectedId,
    query,
    notice,
    adding,
    newName,
    newRole,
    newEmail,
    newChannel,
    addBusy,
    addError,
    messageState,
    drafts,
    sendStates,
  } = state;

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

  function handleAddPerson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void controller.addPerson();
  }

  function handleSendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void controller.sendMessage();
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load people and messages.</p>
    </main>;
  }

  const selected = active;
  const profileOpen = !!selected && profileKey === recordKey(selected.workspaceId, selected.id);

  return <div className={`people-screen people-v1 people-people ${profileOpen ? 'profile-open' : ''}`} data-screen="people">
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
          onChange={(event) => controller.setQuery(event.target.value)}
          placeholder="Search contacts…"
          aria-label="Search contacts"
        />
      </label>

      {peopleError && (
        <div className="pv-error" role="alert">
          <span>Could not load contacts. {peopleError}</span>
          <button type="button" className="people-btn full" onClick={() => void controller.refreshContacts()} disabled={peopleLoading}>Retry contacts</button>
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
          onClick={() => { void controller.selectPerson(person.id); }}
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

      <button type="button" className="people-btn" onClick={() => controller.toggleAdding()}>
        {adding ? 'Cancel add person' : 'Add person'}
      </button>
      {adding && <form className="people-backend-form" onSubmit={handleAddPerson}>
        <label>Name <input required maxLength={256} value={newName} onChange={(event) => controller.updateAddForm({ newName: event.target.value })} /></label>
        <label>Role <input maxLength={256} value={newRole} onChange={(event) => controller.updateAddForm({ newRole: event.target.value })} /></label>
        <label>Email <input type="email" maxLength={256} value={newEmail} onChange={(event) => controller.updateAddForm({ newEmail: event.target.value })} /></label>
        <label>Channel <select value={newChannel} onChange={(event) => controller.updateAddForm({ newChannel: event.target.value as CommsChannel })}>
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
        <button type="button" aria-label="Dismiss notice" onClick={() => controller.dismissNotice()}>×</button>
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
          <CommunicationActions context="Profile" members={[selected]}
            contextExpanded={profileOpen} onContext={() => setProfileKey(profileOpen ? null : recordKey(selected.workspaceId, selected.id))}
            onAdd={() => { if (!adding) controller.toggleAdding(); }}
            actions={[{ label: 'Refresh contacts', run: () => { if (!peopleLoading) void controller.refreshContacts(); } }]}
          />
        </header>

        <div className="people-thread" role="log" aria-live="polite">
          <div className="people-day-pill">{selected.email || selected.id}</div>
          {messagesError ? <div className="pv-error" role="alert">
            <span>Could not load messages. {messagesError}</span>
            <button type="button" className="people-btn primary" onClick={() => void controller.retryThreadMessages()} disabled={peopleLoading}>Retry messages</button>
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
          <form className="people-composer" onSubmit={handleSendMessage}>
            <input
              type="text"
              value={draft}
              maxLength={COMMS_MAX_BODY}
              disabled={sending}
              onChange={(event) => controller.updateDraft(event.target.value)}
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
          {isCommsChannel(selected.channel) && selected.channel === 'email'
            ? <SmtpReadiness />
            : <p className="people-demo-note">Messages are stored in the workspace-scoped backend database.</p>}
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

    {profileOpen && <aside className="people-inspector" aria-label="Contact details">
      <button className="profile-close" onClick={() => setProfileKey(null)} aria-label="Close profile details">×</button>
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
    </aside>}
  </div>;
}

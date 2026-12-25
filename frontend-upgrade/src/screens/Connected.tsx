import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { COMMS_CHANNELS, channelLabel, isPersonRecord, personInitials, type CommsChannel, type PersonRecord } from '../comms';
import { demoConnectedPeople, type Workspace } from './People';
import './connected.css';
import { readPreviewContacts, savePreviewContacts } from '../previewContacts';
import { previewAvatars } from '../previewAvatars';

function Lanyard({ person, image }: { person: PersonRecord; image?: string }) {
  const [flipped, setFlipped] = useState(false);
  const [pull, setPull] = useState(0);
  const start = useRef<number | null>(null);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (start.current !== null) setPull(Math.max(-38, Math.min(38, (event.clientX - start.current) / 3)));
  }
  function release() { start.current = null; setPull(0); }

  return <article className="connected-lanyard">
    <div className="lanyard-hanger" style={{ transform: `rotate(${pull}deg)` }}
      onPointerDown={event => {
        if ((event.target as HTMLElement).closest('button')) return;
        start.current = event.clientX;
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <div className="lanyard-strap" aria-hidden="true"><i /><i /></div>
      <div className="lanyard-clip" aria-hidden="true" />
      <div className="lanyard-card">
        <div className="lanyard-card-top"><span>KOVA</span><span>WORKSPACE ID</span></div>
        {flipped ? <div className="lanyard-details">
          <strong>{person.name}</strong><span>{person.role || 'Workspace contact'}</span>
          <span>{person.email || 'No email provided'}</span><span>Channel · {person.channel}</span>
        </div> : <>
          <div className="lanyard-avatar" aria-hidden="true">{image ? <img src={image} alt="" /> : personInitials(person.name)}</div>
          <h2>{person.name}</h2><p>{person.role || 'Workspace contact'}</p>
        </>}
        <button type="button" className="lanyard-info" aria-label={flipped ? `Show front of ${person.name}'s card` : `View ${person.name}'s profile info`}
          aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v2"/>
          </svg>
        </button>
      </div>
    </div>
  </article>;
}

export default function Connected({ workspaceId, workspace }: { workspaceId: string | null; workspace: Workspace }) {
  const desktop = isTauri();
  const [people, setPeople] = useState<PersonRecord[]>(() => desktop ? [] : readPreviewContacts(workspaceId ?? workspace, demoConnectedPeople(workspace).map(person => ({ ...person, workspaceId: workspaceId ?? workspace }))));
  const [loading, setLoading] = useState(desktop && !!workspaceId);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [email, setEmail] = useState('');
  const [channel, setChannel] = useState<CommsChannel>('internal');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!desktop || !workspaceId) return;
    let active = true;
    setLoading(true); setError(''); setPeople([]);
    void invoke<unknown>('people_list', { workspaceId }).then(raw => {
      if (!Array.isArray(raw)) throw new Error('Invalid contact list.');
      if (active) setPeople(raw.filter(isPersonRecord).filter(person => person.workspaceId === workspaceId));
    }).catch(reason => { if (active) setError(String(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [desktop, workspaceId, revision]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy || loading || (desktop && !workspaceId)) return;
    const scope = workspaceId ?? workspace;
    const id = `contact-${crypto.randomUUID()}`;
    setBusy(true); setError('');
    try {
      const person = desktop ? await invoke<unknown>('people_upsert', {
        workspaceId: scope, id, name: name.trim(), role: role.trim(), email: email.trim(), channel,
      }) : { workspaceId: scope, id, name: name.trim(), role: role.trim(), email: email.trim(), channel, updatedAt: Date.now() };
      if (!isPersonRecord(person) || person.workspaceId !== scope) throw new Error('Invalid contact response.');
      const next = [person, ...people];
      if (!desktop && !savePreviewContacts(scope, next)) throw new Error('Could not save this preview contact on this device.');
      setPeople(next);
      setName(''); setRole(''); setEmail(''); setChannel('internal'); setAdding(false);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <main className="connected-page">
    <header><div><h1>Connected</h1><p>People in your workspace directory.</p></div>
      <button type="button" onClick={() => setAdding(!adding)} disabled={busy || loading || (desktop && !workspaceId)}>{adding ? 'Cancel' : 'Add contact'}</button>
    </header>
    {!desktop && <p className="connected-note">Preview contacts · Saved on this device.</p>}
    {desktop && !workspaceId && <p role="status">Connect a workspace in Settings to view contacts.</p>}
    {error && <p role="alert">{error} {desktop && <button disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Reload contacts</button>}</p>}
    {adding && <form className="connected-form" onSubmit={event => void add(event)}>
      <label>Name <input required maxLength={256} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Role <input maxLength={256} value={role} onChange={event => setRole(event.target.value)} /></label>
      <label>Email <input type="email" maxLength={256} value={email} onChange={event => setEmail(event.target.value)} /></label>
      <label>Channel <select value={channel} onChange={event => setChannel(event.target.value as CommsChannel)}>
        {COMMS_CHANNELS.map(value => <option key={value} value={value}>{channelLabel(value)}</option>)}
      </select></label>
      <button disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save contact'}</button>
    </form>}
    {loading ? <p role="status">Loading contacts…</p> : people.length
      ? <div className="connected-grid">{people.map(person => <Lanyard key={person.id} person={person} image={!desktop ? previewAvatars[person.id] : undefined} />)}</div>
      : !error && !(desktop && !workspaceId) && <p role="status">No contacts in this workspace yet.</p>}
  </main>;
}

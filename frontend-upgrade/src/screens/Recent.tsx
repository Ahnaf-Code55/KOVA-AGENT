import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { COMMS_MAX_BODY, channelLabel, formatCommsTime, messageUtf8Bytes, personInitials, type MessageRecord, type PersonRecord } from '../comms';
import { activePersonFor, createPeopleController, recordKey } from '../peopleController';
import { demoConnectedPeople, demoRecentMessages, type Workspace } from './People';
import RelayChat from './RelayChat';
import './recent.css';
import { readPreviewContacts } from '../previewContacts';
import { previewAvatars } from '../previewAvatars';

type IconName = 'audio' | 'video' | 'attach' | 'send' | 'relay' | 'close' | 'refresh';
const paths: Record<IconName, string> = {
  audio: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7l.5 2.9a2 2 0 0 1-.6 1.7L7.7 9.6a16 16 0 0 0 6.7 6.7l1.3-1.3a2 2 0 0 1 1.7-.6l2.9.5a2 2 0 0 1 1.7 2z',
  video: 'M3 6h12v12H3z M15 10l6-4v12l-6-4',
  attach: 'M21 11l-8.8 8.8a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  send: 'M22 2 9 15 M22 2l-7 20-6-7-7-6z',
  relay: 'M4 5h16v12H9l-5 4z',
  close: 'M6 6l12 12M18 6 6 18',
  refresh: 'M20 7v5h-5 M4 17v-5h5 M5 9a8 8 0 0 1 14-2l1 5 M4 12l1 5a8 8 0 0 0 14-2',
};
function Glyph({ name }: { name: IconName }) {
  return <svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

type Attachment = { id: string; name: string; url: string; image: boolean };
type LocalMessage = MessageRecord & { files?: Attachment[] };

export default function Recent({ workspaceId, workspace, incomingDraft, onDraftImported, openRelaySignal = 0 }: {
  workspaceId: string | null; workspace: Workspace; incomingDraft: string; onDraftImported: () => void; openRelaySignal?: number;
}) {
  const desktop = isTauri();
  const [controller] = useState(() => createPeopleController({ invoke: (command, args) => invoke(command, args) }));
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const [previewPeople] = useState(() => readPreviewContacts(workspaceId ?? workspace, demoConnectedPeople(workspace).map(person => ({ ...person, workspaceId: workspaceId ?? workspace }))));
  const [previewMessages, setPreviewMessages] = useState<Record<string, LocalMessage[]>>({});
  const [previewSelected, setPreviewSelected] = useState(previewPeople[0]?.id ?? '');
  const [previewDrafts, setPreviewDrafts] = useState<Record<string, string>>({});
  const [shared, setShared] = useState(!!incomingDraft);
  const [call, setCall] = useState<'audio' | 'video' | null>(null);
  const [files, setFiles] = useState<Record<string, Attachment[]>>({});
  const [fileError, setFileError] = useState('');
  const urls = useRef(new Set<string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const previousThread = useRef('');

  useEffect(() => {
    if (!desktop) return;
    void controller.setWorkspace(workspaceId);
    return () => controller.cancelPending();
  }, [desktop, controller, workspaceId]);
  useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);
  useEffect(() => { if (incomingDraft) setShared(true); }, [incomingDraft]);
  useEffect(() => { if (openRelaySignal > 0) setShared(true); }, [openRelaySignal]);

  const people = desktop ? (state.people ?? []).filter(person => person.workspaceId === workspaceId) : previewPeople;
  const selected = desktop ? (state.workspaceId === workspaceId ? activePersonFor(state) : undefined)
    : people.find(person => person.id === previewSelected);
  const scope = workspaceId ?? workspace;
  const key = selected ? recordKey(scope, selected.id) : '';
  const messages = desktop
    ? state.messageState.key === key ? state.messageState.items : null
    : selected ? previewMessages[selected.id] ?? demoRecentMessages(workspace, selected.id) : [];
  const draft = desktop ? state.drafts[key] ?? '' : previewDrafts[key] ?? '';
  const pending = files[key] ?? [];
  const sending = !!state.sendStates[key]?.sending;
  const sendError = state.sendStates[key]?.error;
  const messageError = desktop && state.messageState.key === key ? state.messageState.error : '';
  const lastMessageId = messages?.[messages.length - 1]?.id;

  useLayoutEffect(() => {
    if (previousThread.current !== key) {
      previousThread.current = key;
      stickToBottom.current = true;
    }
    if (!shared && stickToBottom.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [key, lastMessageId, shared]);

  function setDraft(value: string) {
    if (desktop) controller.updateDraft(value);
    else setPreviewDrafts(current => ({ ...current, [key]: value }));
  }
  function selectPerson(person: PersonRecord) {
    setShared(false); setCall(null); setFileError('');
    if (desktop) void controller.selectPerson(person.id); else setPreviewSelected(person.id);
  }
  function attach(list: FileList | null) {
    if (!list || !key) return;
    const incoming = Array.from(list);
    if (incoming.some(file => file.size > 20 * 1024 * 1024)) {
      setFileError('Each attachment must be 20 MB or smaller.'); return;
    }
    const additions = incoming.map(file => {
      const url = URL.createObjectURL(file); urls.current.add(url);
      return { id: crypto.randomUUID(), name: file.name, url, image: file.type.startsWith('image/') };
    });
    setFiles(current => ({ ...current, [key]: [...(current[key] ?? []), ...additions] }));
    setFileError('');
  }
  function removeFile(id: string) {
    const item = pending.find(file => file.id === id);
    if (item) { URL.revokeObjectURL(item.url); urls.current.delete(item.url); }
    setFiles(current => ({ ...current, [key]: (current[key] ?? []).filter(file => file.id !== id) }));
  }
  function send(event: FormEvent) {
    event.preventDefault();
    if (!selected || sending || (!draft.trim() && !pending.length)) return;
    stickToBottom.current = true;
    if (desktop) {
      if (pending.length) { setFileError('File sending requires a backend upload service. Remove attachments to send text.'); return; }
      void controller.sendMessage(); return;
    }
    if (messageUtf8Bytes(draft) > COMMS_MAX_BODY) { setFileError('Message is too long.'); return; }
    const current = previewMessages[selected.id] ?? demoRecentMessages(workspace, selected.id);
    const message: LocalMessage = {
      id: crypto.randomUUID(), workspaceId: scope, personId: selected.id, channel: 'internal',
      direction: 'outbound', body: draft.trim(), deliveryStatus: 'sent', createdAt: Date.now(), files: pending,
    };
    setPreviewMessages(previous => ({ ...previous, [selected.id]: [...current, message] }));
    setPreviewDrafts(previous => ({ ...previous, [key]: '' }));
    setFiles(previous => ({ ...previous, [key]: [] })); setFileError('');
  }

  return <main className="recent-workspace">
    <nav className="recent-rail" aria-label="Contact conversations">
      <span className="recent-rail-label">Chats</span>
      {desktop && <button type="button" aria-label="Refresh contacts" title="Refresh contacts"
        disabled={state.peopleLoading || Object.values(state.sendStates).some(status => status.sending)}
        onClick={() => void controller.refreshContacts()}><Glyph name="refresh" /></button>}
      {people.map(person => <button key={person.id} type="button" title={person.name}
        aria-label={`Open chat with ${person.name}`} aria-current={!shared && selected?.id === person.id ? 'true' : undefined}
        onClick={() => selectPerson(person)}><span>{!desktop && previewAvatars[person.id]
          ? <img src={previewAvatars[person.id]} alt="" /> : personInitials(person.name)}</span></button>)}
      <button type="button" className="recent-shared" title="Shared relay" aria-label="Shared relay"
        aria-current={shared ? 'true' : undefined} onClick={() => { setShared(true); setCall(null); }}><Glyph name="relay" /></button>
    </nav>
    <section className={`recent-panel ${shared ? 'recent-panel-shared' : ''}`} aria-label={shared ? 'Shared relay' : 'Conversation'}>
      {shared ? <RelayChat workspaceId={workspaceId} incomingDraft={incomingDraft} onDraftImported={onDraftImported} /> : <>
        {selected ? <>
          <header className="recent-header"><span className="recent-avatar" aria-hidden="true">{!desktop && previewAvatars[selected.id]
            ? <img src={previewAvatars[selected.id]} alt="" /> : personInitials(selected.name)}</span>
            <div><h1>{selected.name}</h1><p>{selected.role || 'Workspace contact'} · {channelLabel(selected.channel)}</p></div>
            <div className="recent-call-actions">
              {desktop && <button type="button" aria-label="Refresh messages" title="Refresh messages"
                disabled={messages === null || sending} onClick={() => void controller.retryThreadMessages()}><Glyph name="refresh" /></button>}
              <button type="button" aria-label="Audio call" title="Audio call" onClick={() => setCall('audio')}><Glyph name="audio" /></button>
              <button type="button" aria-label="Video call" title="Video call" onClick={() => setCall('video')}><Glyph name="video" /></button>
            </div>
          </header>
          {call && <div className="recent-call-notice" role="status">
            {call === 'audio' ? 'Audio' : 'Video'} calls need a connected calling service. No call was started.
            <button type="button" aria-label="Close call notice" onClick={() => setCall(null)}><Glyph name="close" /></button>
          </div>}
          <div ref={log} className="recent-messages" role="log" aria-live="polite" onScroll={event => {
            const el = event.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}>
            {!desktop && <p className="recent-preview-label">Local preview</p>}
            {messageError ? <p role="alert">{messageError} <button onClick={() => void controller.retryThreadMessages()}>Retry</button></p>
              : messages === null ? <p role="status">Loading conversation…</p>
              : !messages.length ? <p>No messages yet.</p> : (messages as LocalMessage[]).map(message =>
                <div key={message.id} className={`recent-message ${message.direction === 'outbound' ? 'outbound' : ''}`}>
                  <div>{message.body && <p>{message.body}</p>}
                    {message.files?.map(file => <div key={file.id} className="recent-file">
                      {file.image && <img src={file.url} alt={file.name} />}<a href={file.url} download={file.name}>{file.name}</a>
                    </div>)}</div>
                  <small>{formatCommsTime(message.createdAt)}{message.deliveryStatus !== 'sent' && ` · ${message.deliveryStatus}`}</small>
                </div>)}
          </div>
          <form className="recent-compose" onSubmit={send}>
            {pending.length > 0 && <div className="recent-attachments">{pending.map(file => <span key={file.id}>
              {file.image && <img src={file.url} alt="" />}{file.name}
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => removeFile(file.id)}>×</button>
            </span>)}</div>}
            <div className="recent-compose-row">
              <input ref={fileInput} type="file" multiple hidden onChange={event => { attach(event.target.files); event.target.value = ''; }} />
              <button type="button" aria-label="Attach files or pictures" title="Attach files or pictures" onClick={() => fileInput.current?.click()}><Glyph name="attach" /></button>
              <input aria-label="Message" placeholder={`Message ${selected.name}…`} value={draft} onChange={event => setDraft(event.target.value)} />
              <button type="submit" aria-label={`Send via ${channelLabel(selected.channel)}`} title={`Send via ${channelLabel(selected.channel)}`} disabled={sending || (desktop && messages === null) || (!draft.trim() && !pending.length)}><Glyph name="send" /></button>
            </div>
            {(fileError || sendError) && <p role="alert">{fileError || sendError}</p>}
            {desktop && pending.length > 0 && <p role="status">Attachments are local previews until an upload service is connected.</p>}
          </form>
        </> : <div className="recent-empty">
          {desktop && state.peopleError ? <p role="alert">{state.peopleError} <button onClick={() => void controller.refreshContacts()}>Retry</button></p>
            : desktop && state.peopleLoading ? <p role="status">Loading contacts…</p>
            : <p>{desktop && !workspaceId ? 'Connect a workspace in Settings to view conversations.' : 'Add contacts in Connected to start a conversation.'}</p>}
        </div>}
      </>}
    </section>
  </main>;
}

import { useEffect, useReducer, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, UIEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  belongsToWorkspace,
  createRelayChatState,
  formatRelayTime,
  isRelayMessage,
  isRelayStatus,
  isRoomMessage,
  isValidRoomId,
  relayChatReducer,
  relayDateTime,
  relayRoomKey,
  RELAY_MAX_BODY,
  RELAY_MAX_MESSAGES,
  RELAY_MAX_SENDER,
} from '../relayChat';
import type { RelayStatus } from '../relayChat';
import { personInitials } from '../comms';
import { Icon } from './work-icons';
import './diagnostics.css';
import './relay.css';
import './relay-v1.css';

const SENDER_KEY = 'kova-relay-sender';
const ROOM_ID_HELP = 'Room IDs must be 1–64 characters using letters, numbers, hyphens or underscores.';

function readSavedSender(): string {
  try {
    return localStorage.getItem(SENDER_KEY)?.slice(0, RELAY_MAX_SENDER) ?? '';
  } catch {
    return '';
  }
}

type StatusAction = 'start' | 'stop';

export default function RelayChat({ workspaceId }: { workspaceId: string | null }) {
  const available = isTauri();
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [statusLoadError, setStatusLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [statusAction, setStatusAction] = useState<StatusAction | null>(null);
  const [revision, setRevision] = useState(0);

  const [chat, dispatch] = useReducer(relayChatReducer, undefined, () => createRelayChatState(workspaceId));
  const [roomInput, setRoomInput] = useState('');
  const [roomError, setRoomError] = useState('');
  const [listenerError, setListenerError] = useState('');
  const [sender, setSender] = useState(readSavedSender);

  const logRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // Derived from the current workspace prop so a workspace change never renders or
  // fetches a room from the previous workspace before the reset effect runs.
  const selectedRoom = chat.workspaceId === workspaceId ? chat.selectedRoom : '';
  const workspaceRooms = workspaceId ? chat.roomsByWorkspace[workspaceId] : undefined;
  const rooms = workspaceRooms?.rooms ?? [];
  const roomsStatus = workspaceRooms?.status ?? 'idle';
  const roomKey = workspaceId && selectedRoom ? relayRoomKey(workspaceId, selectedRoom) : '';
  const roomMessages = roomKey ? chat.messagesByRoom[roomKey] : undefined;
  const visibleMessages = roomMessages?.items ?? [];
  const messagesPhase = roomMessages?.phase ?? 'idle';
  const messagesLoaded = messagesPhase === 'loaded';
  const sending = roomKey ? !!chat.sending[roomKey] : false;
  const sendError = roomKey ? chat.sendErrors[roomKey] ?? '' : '';
  const body = roomKey ? chat.drafts[roomKey] ?? '' : '';

  // UI-only state resets when the active workspace changes; per-room caches and
  // drafts stay keyed by (workspace, room) inside the reducer.
  useEffect(() => {
    dispatch({ type: 'workspace_changed', workspaceId });
    setRoomInput('');
    setRoomError('');
    setListenerError('');
    setActionMessage('');
    setActionError('');
    stickToBottom.current = true;
  }, [workspaceId]);

  useEffect(() => {
    if (!available) return;
    let active = true;
    setStatus(null);
    setStatusLoadError('');
    invoke<unknown>('relay_status').then(result => {
      if (!active) return;
      if (!isRelayStatus(result)) {
        setStatusLoadError('The relay status response was malformed.');
        return;
      }
      setStatus(result);
    }, reason => {
      if (active) setStatusLoadError(String(reason));
    });
    return () => { active = false; };
  }, [available, revision]);

  useEffect(() => {
    if (!available || !workspaceId) return;
    let active = true;
    dispatch({ type: 'rooms_load_started', workspaceId });
    invoke<unknown>('relay_list_rooms', { workspaceId }).then(result => {
      if (!active) return;
      const fetchedRooms = Array.isArray(result)
        ? [...new Set(result.filter((item): item is string => typeof item === 'string' && isValidRoomId(item)))].sort()
        : [];
      dispatch({ type: 'rooms_loaded', workspaceId, rooms: fetchedRooms });
    }, reason => {
      if (active) dispatch({ type: 'rooms_load_failed', workspaceId, error: String(reason) });
    });
    return () => { active = false; };
  }, [available, workspaceId, revision]);

  useEffect(() => {
    if (!available || !workspaceId || !selectedRoom) return;
    let active = true;
    dispatch({ type: 'history_load_started', workspaceId, roomId: selectedRoom });
    invoke<unknown>('relay_list_messages', {
      workspaceId,
      roomId: selectedRoom,
      limit: RELAY_MAX_MESSAGES,
    }).then(result => {
      if (!active) return;
      const messages = Array.isArray(result) ? result.filter(isRelayMessage) : [];
      dispatch({ type: 'history_loaded', workspaceId, roomId: selectedRoom, messages });
    }, reason => {
      if (active) dispatch({ type: 'history_load_failed', workspaceId, roomId: selectedRoom, error: String(reason) });
    });
    return () => { active = false; };
  }, [available, workspaceId, selectedRoom, revision]);

  // Live updates come from the workspace-scoped Tauri event and are re-validated here.
  useEffect(() => {
    if (!available || !workspaceId) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    setListenerError('');
    const onRelayMessage = (event: { payload: unknown }) => {
      if (disposed) return;
      const payload = event.payload;
      if (!isRelayMessage(payload) || !belongsToWorkspace(payload, workspaceId)) return;
      dispatch({ type: 'live_message', message: payload });
    };
    listen<unknown>(`relay:message:${workspaceId}`, onRelayMessage).then(stop => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(reason => {
      if (!disposed) setListenerError(String(reason));
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [available, workspaceId]);

  useEffect(() => {
    stickToBottom.current = true;
  }, [workspaceId, selectedRoom]);

  useEffect(() => {
    const element = logRef.current;
    if (!element || !stickToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }, [visibleMessages.length, selectedRoom, workspaceId]);

  function handleLogScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
  }

  function refresh() {
    setActionMessage('');
    setActionError('');
    setRevision(value => value + 1);
  }

  async function toggleRelay() {
    if (!available || !status || statusAction) return;
    const action: StatusAction = status.running ? 'stop' : 'start';
    setStatusAction(action);
    setActionMessage('');
    setActionError('');
    try {
      const result = await invoke<unknown>(action === 'start' ? 'relay_start' : 'relay_stop');
      if (!isRelayStatus(result)) throw new Error('The relay returned a malformed status.');
      setStatus(result);
      setActionMessage(action === 'start' ? `Relay started at ${result.url}.` : 'Relay stopped.');
    } catch (reason) {
      setActionError(action === 'start'
        ? `Could not start the relay: ${String(reason)}`
        : `Could not stop the relay: ${String(reason)}`);
      setRevision(value => value + 1);
    } finally {
      setStatusAction(null);
    }
  }

  function selectRoom(room: string) {
    dispatch({ type: 'room_selected', room });
    setRoomError('');
  }

  function openRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId) return;
    const id = roomInput.trim();
    if (!isValidRoomId(id)) {
      setRoomError(ROOM_ID_HELP);
      return;
    }
    setRoomError('');
    dispatch({ type: 'room_opened', workspaceId, room: id });
    setRoomInput('');
  }

  function updateDraft(value: string) {
    if (!workspaceId || !selectedRoom) return;
    dispatch({ type: 'draft_changed', workspaceId, roomId: selectedRoom, value });
  }

  function onSenderChange(value: string) {
    setSender(value);
    if (workspaceId && selectedRoom) {
      dispatch({ type: 'send_error_cleared', workspaceId, roomId: selectedRoom });
    }
  }

  function onBodyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!available || !workspaceId || !selectedRoom || sending) return;
    const workspace = workspaceId;
    const roomId = selectedRoom;
    const key = relayRoomKey(workspace, roomId);
    const rawBody = chat.drafts[key] ?? '';
    const cleanSender = sender.trim();
    const cleanBody = rawBody.trim();
    if (!isValidRoomId(roomId)) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: 'Select a valid room before sending.' });
      return;
    }
    if (!cleanSender) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: 'Enter a sender name.' });
      return;
    }
    if (!cleanBody) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: 'Write a message before sending.' });
      return;
    }
    dispatch({ type: 'send_started', workspaceId: workspace, roomId });
    setActionMessage('');
    try {
      const result = await invoke<unknown>('relay_send_message', {
        workspaceId: workspace,
        roomId,
        sender: cleanSender,
        body: cleanBody,
      });
      if (!isRelayMessage(result) || !isRoomMessage(result, workspace, roomId)) {
        throw new Error('The relay returned a malformed message.');
      }
      dispatch({ type: 'send_succeeded', workspaceId: workspace, roomId, message: result, sentRawBody: rawBody });
      try { localStorage.setItem(SENDER_KEY, cleanSender); } catch { /* storage unavailable */ }
    } catch (reason) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: String(reason) });
    } finally {
      dispatch({ type: 'send_finished', workspaceId: workspace, roomId });
    }
  }

  return <main className="kova-diagnostics relay-chat relay-v1">
    <header>
      <div>
        <span className="relay-eyebrow">Operations · Shared office</span>
        <h1>Shared office relay</h1>
        <p>Workspace-scoped chat for people and agents on the local relay.</p>
      </div>
      <div className="relay-head-actions">
        <button type="button" className="relay-btn" disabled={!available} onClick={refresh}>
          <Icon name="activity" size={15} />
          Refresh
        </button>
      </div>
    </header>
    {!available ? <p role="status" className="relay-notice">Open the Tauri desktop app to connect to the shared office relay.</p> : <>
      <section className="relay-panel relay-status" aria-labelledby="relay-status-heading">
        <div className="relay-status-top">
          <div className="relay-status-title">
            <span className="relay-icon-tile" aria-hidden="true"><Icon name="activity" size={18} /></span>
            <div>
              <h2 id="relay-status-heading">Relay status</h2>
              <p className="relay-meta">
                <span>{status ? status.url : 'Checking local relay endpoint'}</span>
                {status && <span>{status.authEnabled ? 'Vault relay_token active' : 'No relay token · loopback only'}</span>}
              </p>
            </div>
          </div>
          <span className="relay-badge" data-state={status ? (status.running ? 'running' : 'stopped') : 'unknown'}>
            {status ? (status.running ? 'Running' : 'Stopped') : 'Checking'}
          </span>
        </div>
        {statusLoadError && <div className="relay-alert" role="alert">
          <span>Could not load relay status. {statusLoadError}</span>
          <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry status</button>
        </div>}
        {!status && !statusLoadError && <div className="relay-status-skeleton" role="status">
          <span className="relay-loading-label">Checking relay status…</span>
          <div className="relay-skeleton-stack" aria-hidden="true">
            <span className="relay-skeleton relay-skeleton--line" />
            <span className="relay-skeleton relay-skeleton--line" />
          </div>
        </div>}
        {status && <div className="relay-stats">
          <div className="relay-stat"><span>Endpoint</span><strong>{status.url}</strong></div>
          <div className="relay-stat"><span>Rooms</span><strong>{status.rooms} {status.rooms === 1 ? 'room' : 'rooms'}</strong></div>
          <div className="relay-stat"><span>Messages</span><strong>{status.totalMessages} {status.totalMessages === 1 ? 'message' : 'messages'}</strong></div>
          <div className="relay-stat"><span>Access</span><strong>{status.authEnabled ? 'Vault relay_token' : 'Loopback only'}</strong></div>
        </div>}
        <div className="relay-toolbar">
          <button type="button" className={status?.running ? 'relay-btn' : 'relay-btn relay-primary'}
            disabled={!status || statusAction !== null} onClick={() => void toggleRelay()}>
            <Icon name={status?.running ? 'close' : 'play'} size={15} />
            {statusAction === 'start' ? 'Starting…' : statusAction === 'stop' ? 'Stopping…' : status?.running ? 'Stop relay' : 'Start relay'}
          </button>
          <span className="relay-hint">Starts on loopback using the backend default (127.0.0.1:48120). Non-loopback binds require the relay_token vault secret.</span>
        </div>
        {actionError && <p className="relay-alert" role="alert">{actionError}</p>}
        {actionMessage && <p className="relay-success" role="status">{actionMessage}</p>}
      </section>

      {!workspaceId
        ? <div className="relay-panel">
          <div className="relay-empty-state" role="status">
            <span className="relay-empty-icon" aria-hidden="true"><Icon name="laptop" size={20} /></span>
            <strong>Connect a workspace</strong>
            <p>Connect a workspace in Workspace settings to load relay rooms and messages.</p>
          </div>
        </div>
        : <div className="relay-grid">
          <section className="relay-panel relay-rooms-panel" aria-labelledby="relay-rooms-heading">
            <div className="relay-panel-head">
              <div>
                <h2 id="relay-rooms-heading">Rooms</h2>
                <p className="relay-meta"><span>Workspace: {workspaceId}</span></p>
              </div>
              {roomsStatus === 'loaded' && <span className="relay-count">{rooms.length} {rooms.length === 1 ? 'room' : 'rooms'}</span>}
            </div>
            {roomsStatus === 'error' ? <div className="relay-alert" role="alert">
              <span>Could not load rooms. {workspaceRooms?.error}</span>
              <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry rooms</button>
            </div>
              : roomsStatus === 'loaded' && rooms.length ? <ul className="relay-rooms">{rooms.map(room => <li key={room}>
                <button type="button" aria-current={selectedRoom === room ? 'true' : undefined} onClick={() => selectRoom(room)}>
                  <span aria-hidden="true">#</span> {room}
                </button>
              </li>)}</ul>
              : roomsStatus === 'loaded' ? <p className="relay-empty-state-text">No rooms in this workspace yet. Send the first message or open a room by ID.</p>
              : <div role="status">
                <span className="relay-loading-label">Loading rooms…</span>
                <div className="relay-skeleton-stack" aria-hidden="true">
                  <span className="relay-skeleton relay-skeleton--row" />
                  <span className="relay-skeleton relay-skeleton--row" />
                  <span className="relay-skeleton relay-skeleton--row" />
                </div>
              </div>}
            <form className="relay-open-room" onSubmit={openRoom} noValidate>
              <label htmlFor="relay-room-input">Open room</label>
              <div className="relay-inline">
                <input id="relay-room-input" value={roomInput} maxLength={64} placeholder="general"
                  onChange={event => { setRoomInput(event.target.value); setRoomError(''); }} />
                <button type="submit" disabled={!roomInput.trim()}>Open</button>
              </div>
            </form>
            {roomError && <p className="relay-alert" role="alert">{roomError}</p>}
          </section>

          <section className="relay-panel relay-conversation" aria-labelledby="relay-room-heading">
            <div className="relay-room-head">
              <div>
                <span className="relay-eyebrow">Conversation</span>
                <h2 id="relay-room-heading">{selectedRoom ? `# ${selectedRoom}` : 'No room selected'}</h2>
                <p className="relay-meta">{selectedRoom
                  ? `${visibleMessages.length} shown · workspace ${workspaceId}`
                  : 'Pick an existing room or open one by ID.'}</p>
              </div>
              {selectedRoom && messagesLoaded && <span className="relay-count">
                {visibleMessages.length} {visibleMessages.length === 1 ? 'message' : 'messages'}
              </span>}
            </div>
            {listenerError && <div className="relay-alert" role="alert">
              <span>Live updates unavailable. {listenerError}</span>
            </div>}
            {!selectedRoom ? <div className="relay-empty-state">
              <span className="relay-empty-icon" aria-hidden="true"><Icon name="message" size={20} /></span>
              <strong>Choose a room</strong>
              <p>Select a room from the list or open one by ID to load its message history.</p>
            </div> : <>
              {messagesPhase === 'error' ? <div className="relay-alert" role="alert">
                <span>Could not load messages. {roomMessages?.error}</span>
                <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry messages</button>
              </div>
                : !messagesLoaded ? <div className="relay-log relay-log--loading" role="status">
                  <span className="relay-loading-label">Loading messages…</span>
                  <div className="relay-skeleton-stack" aria-hidden="true">
                    <span className="relay-skeleton relay-skeleton--bubble" />
                    <span className="relay-skeleton relay-skeleton--bubble relay-skeleton--short" />
                    <span className="relay-skeleton relay-skeleton--bubble" />
                  </div>
                </div>
                : visibleMessages.length ? <div className="relay-log" ref={logRef} role="log" aria-live="polite"
                  aria-label={`Messages in ${selectedRoom}`} onScroll={handleLogScroll}>
                  {visibleMessages.map(message => <article key={message.id} className="relay-message">
                    <span className="relay-avatar" aria-hidden="true">{personInitials(message.sender)}</span>
                    <div className="relay-message-body">
                      <header>
                        <strong>{message.sender}</strong>
                        <time dateTime={relayDateTime(message.sentAt)}>{formatRelayTime(message.sentAt)}</time>
                      </header>
                      <p>{message.body}</p>
                    </div>
                  </article>)}
                </div>
                : <div className="relay-empty-state">
                  <span className="relay-empty-icon" aria-hidden="true"><Icon name="message" size={20} /></span>
                  <strong>No messages in #{selectedRoom} yet</strong>
                  <p>Start the conversation below. Messages stay scoped to workspace {workspaceId}.</p>
                </div>}
              <form className="relay-composer" onSubmit={sendMessage} noValidate>
                <label htmlFor="relay-sender-input">Sender</label>
                <div className="relay-inline">
                  <input id="relay-sender-input" value={sender} maxLength={RELAY_MAX_SENDER} placeholder="Your name"
                    autoComplete="off" onChange={event => onSenderChange(event.target.value)} />
                </div>
                <label htmlFor="relay-body-input">Message</label>
                <textarea id="relay-body-input" value={body} maxLength={RELAY_MAX_BODY} rows={3}
                  placeholder={`Message #${selectedRoom}…`}
                  onChange={event => updateDraft(event.target.value)} onKeyDown={onBodyKeyDown} />
                <div className="relay-toolbar">
                  <button type="submit" className="relay-btn relay-primary" disabled={sending || !sender.trim() || !body.trim()}>
                    <Icon name="send" size={14} />
                    {sending ? 'Sending…' : 'Send message'}
                  </button>
                  <span className="relay-hint">Enter sends · Shift+Enter adds a new line · {body.length}/{RELAY_MAX_BODY}</span>
                </div>
                {sendError && <p className="relay-alert" role="alert">{sendError}</p>}
              </form>
            </>}
          </section>
        </div>}
    </>}
  </main>;
}

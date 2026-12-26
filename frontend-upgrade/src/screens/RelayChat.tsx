import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, UIEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  belongsToWorkspace,
  createRelayChatState,
  filterRooms,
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
  searchRelayMessages,
  unreadCountFor,
} from '../relayChat';
import type { RelayStatus } from '../relayChat';
import { personInitials } from '../comms';
import { EmptyState, LoadingSkeleton } from '../UiStates';
import { formatSafetyNumber, isEncryptedEnvelope, trustBadgeLabel } from '../relayFederation';
import type { EncryptedEnvelope, PeerTrustState } from '../relayFederation';
import {
  RELAY_E2E_DEFAULT_KEY_ID,
  RELAY_ENVELOPE_LIMIT,
  addEnvelopeEntry,
  belongsToEnvelopeScope,
  buildEncryptArgs,
  envelopeId,
  parseDecryptedEnvelope,
  parseEnvelopeForwardResult,
  parseEnvelopeList,
  upsertEnvelopeEntry,
  validateEncryptedPlaintext,
} from '../relayEnvelopeFlow';
import type { EnvelopeEntry } from '../relayEnvelopeFlow';
import { Icon } from './work-icons';
import { safeGetItem, safeSetItem } from '../storage';
import './diagnostics.css';
import './relay.css';
import './relay-v1.css';
import './page2.css';

const SENDER_KEY = 'kova-relay-sender';
const ROOM_ID_HELP = 'Room IDs must be 1–64 characters using letters, numbers, hyphens or underscores.';

function readSavedSender(): string {
  return (safeGetItem(SENDER_KEY) ?? '').slice(0, RELAY_MAX_SENDER);
}

type StatusAction = 'start' | 'stop';

export default function RelayChat({ workspaceId, incomingDraft = '', onDraftImported, fixedRoom }: { workspaceId: string | null; incomingDraft?: string; onDraftImported?: () => void; fixedRoom?: string }) {
  const available = isTauri();
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [statusLoadError, setStatusLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [statusAction, setStatusAction] = useState<StatusAction | null>(null);
  const [revision, setRevision] = useState(0);

  const [chat, dispatch] = useReducer(relayChatReducer, undefined, () => createRelayChatState(workspaceId));
  const [roomInput, setRoomInput] = useState('');
  const [roomFilter, setRoomFilter] = useState('');
  const [messageQuery, setMessageQuery] = useState('');
  const [roomError, setRoomError] = useState('');
  const [listenerError, setListenerError] = useState('');
  const [sender, setSender] = useState(readSavedSender);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [peerDigest, setPeerDigest] = useState('');
  const [peerTrust, setPeerTrust] = useState<PeerTrustState>('unverified');
  const [keyBusy, setKeyBusy] = useState(false);
  const [encryptedMode, setEncryptedMode] = useState(false);
  const [envelopeEntries, setEnvelopeEntries] = useState<Record<string, EnvelopeEntry[]>>({});
  const [envelopePhase, setEnvelopePhase] = useState<Record<string, { phase: 'idle' | 'loading' | 'loaded' | 'error'; error: string }>>({});
  const [envelopeListenerError, setEnvelopeListenerError] = useState('');
  const formattedSafety = formatSafetyNumber(peerDigest);

  const logRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const envelopeEntriesRef = useRef(envelopeEntries);
  envelopeEntriesRef.current = envelopeEntries;
  const keyOpSeqRef = useRef(0);

  // Derived from the current workspace prop so a workspace change never renders or
  // fetches a room from the previous workspace before the reset effect runs.
  const selectedRoom = chat.workspaceId === workspaceId ? chat.selectedRoom : '';
  const workspaceRooms = workspaceId ? chat.roomsByWorkspace[workspaceId] : undefined;
  const rooms = workspaceRooms?.rooms ?? [];
  const filteredRooms = useMemo(() => filterRooms(workspaceRooms?.rooms ?? [], roomFilter), [workspaceRooms?.rooms, roomFilter]);
  const roomsStatus = workspaceRooms?.status ?? 'idle';
  const roomKey = workspaceId && selectedRoom ? relayRoomKey(workspaceId, selectedRoom) : '';
  const roomMessages = roomKey ? chat.messagesByRoom[roomKey] : undefined;
  const activeScopeRef = useRef({ workspaceId, selectedRoom });
  activeScopeRef.current = { workspaceId, selectedRoom };
  const visibleMessages = useMemo(
    () => searchRelayMessages(roomMessages?.items ?? [], messageQuery),
    [roomMessages?.items, messageQuery],
  );
  const messagesPhase = roomMessages?.phase ?? 'idle';
  const messagesLoaded = messagesPhase === 'loaded';
  const sending = roomKey ? !!chat.sending[roomKey] : false;
  const sendError = roomKey ? chat.sendErrors[roomKey] ?? '' : '';
  const body = roomKey ? chat.drafts[roomKey] ?? '' : '';
  const envelopeList = roomKey ? envelopeEntries[roomKey] ?? [] : [];
  const currentEnvelopePhase = roomKey ? envelopePhase[roomKey] ?? { phase: 'idle' as const, error: '' } : { phase: 'idle' as const, error: '' };

  // UI-only state resets when the active workspace changes; per-room caches and
  // drafts stay keyed by (workspace, room) inside the reducer.
  useEffect(() => {
    keyOpSeqRef.current += 1;
    setKeyBusy(false);
    dispatch({ type: 'workspace_changed', workspaceId });
    setRoomInput('');
    setRoomFilter('');
    setMessageQuery('');
    setRoomError('');
    setListenerError('');
    setActionMessage('');
    setActionError('');
    setPeerDigest('');
    setPeerTrust('unverified');
    setEncryptedMode(false);
    setEnvelopeEntries({});
    setEnvelopePhase({});
    setEnvelopeListenerError('');
    stickToBottom.current = true;
  }, [workspaceId]);

  useEffect(() => {
    keyOpSeqRef.current += 1;
    setKeyBusy(false);
    setPeerDigest('');
    setPeerTrust('unverified');
  }, [workspaceId, selectedRoom]);

  useEffect(() => {
    if (workspaceId && fixedRoom && isValidRoomId(fixedRoom)) {
      dispatch({ type: 'room_opened', workspaceId, room: fixedRoom });
    }
  }, [workspaceId, fixedRoom]);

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

  // Encrypted room history: list opaque envelopes, then decrypt each one through the backend.
  useEffect(() => {
    if (!available || !workspaceId || !selectedRoom || !encryptedMode) return;
    const workspace = workspaceId;
    const roomId = selectedRoom;
    const key = relayRoomKey(workspace, roomId);
    let cancelled = false;
    setEnvelopePhase(previous => ({ ...previous, [key]: { phase: 'loading', error: '' } }));
    invoke<unknown>('relay_list_envelopes', {
      workspaceId: workspace,
      roomId,
      limit: RELAY_ENVELOPE_LIMIT,
    }).then(async raw => {
      if (cancelled) return;
      let list: EncryptedEnvelope[];
      try {
        list = parseEnvelopeList(raw, {
          workspaceId: workspace,
          roomId,
          keyId: RELAY_E2E_DEFAULT_KEY_ID,
        }, RELAY_ENVELOPE_LIMIT);
      } catch (reason) {
        setEnvelopePhase(previous => ({ ...previous, [key]: { phase: 'error', error: String(reason) } }));
        return;
      }
      const existing = new Map(
        (envelopeEntriesRef.current[key] ?? []).map(entry => [envelopeId(entry.envelope), entry]),
      );
      setEnvelopeEntries(previous => {
        let next = previous[key] ?? [];
        for (const envelope of list) {
          next = addEnvelopeEntry(next, envelope, RELAY_ENVELOPE_LIMIT);
        }
        return { ...previous, [key]: next };
      });
      for (const envelope of list) {
        if (cancelled) return;
        const id = envelopeId(envelope);
        const prior = existing.get(id);
        if (prior && (prior.status === 'ready' || prior.status === 'error')) continue;
        try {
          const decrypted = parseDecryptedEnvelope(
            await invoke<unknown>('relay_e2e_decrypt', { envelope }),
            envelope,
          );
          if (cancelled) return;
          setEnvelopeEntries(previous => ({
            ...previous,
            [key]: upsertEnvelopeEntry(previous[key] ?? [], envelope, {
              status: 'ready',
              plaintext: decrypted.plaintext,
            }),
          }));
        } catch (reason) {
          if (cancelled) return;
          setEnvelopeEntries(previous => ({
            ...previous,
            [key]: upsertEnvelopeEntry(previous[key] ?? [], envelope, {
              status: 'error',
              error: String(reason),
            }),
          }));
        }
      }
      if (!cancelled) setEnvelopePhase(previous => ({ ...previous, [key]: { phase: 'loaded', error: '' } }));
    }, reason => {
      if (!cancelled) setEnvelopePhase(previous => ({ ...previous, [key]: { phase: 'error', error: String(reason) } }));
    });
    return () => { cancelled = true; };
  }, [available, workspaceId, selectedRoom, encryptedMode, revision]);

  // Live encrypted envelopes arrive on relay:envelope:<workspaceId> and are decrypted in place.
  useEffect(() => {
    if (!available || !workspaceId || !selectedRoom || !encryptedMode) return;
    const workspace = workspaceId;
    const roomId = selectedRoom;
    const key = relayRoomKey(workspace, roomId);
    const scope = { workspaceId: workspace, roomId, keyId: RELAY_E2E_DEFAULT_KEY_ID };
    let disposed = false;
    let unlisten: (() => void) | undefined;
    setEnvelopeListenerError('');
    const onEnvelope = (event: { payload: unknown }) => {
      if (disposed) return;
      const payload = event.payload;
      if (!belongsToEnvelopeScope(payload, scope)) return;
      const id = envelopeId(payload);
      const known = (envelopeEntriesRef.current[key] ?? []).find(entry => envelopeId(entry.envelope) === id);
      if (known && (known.status === 'ready' || known.status === 'error')) return;
      setEnvelopeEntries(previous => ({
        ...previous,
        [key]: addEnvelopeEntry(previous[key] ?? [], payload),
      }));
      void invoke<unknown>('relay_e2e_decrypt', { envelope: payload }).then(raw => {
        if (disposed) return;
        const decrypted = parseDecryptedEnvelope(raw, payload);
        setEnvelopeEntries(previous => ({
          ...previous,
          [key]: upsertEnvelopeEntry(previous[key] ?? [], payload, {
            status: 'ready',
            plaintext: decrypted.plaintext,
          }),
        }));
      }, reason => {
        if (disposed) return;
        setEnvelopeEntries(previous => ({
          ...previous,
          [key]: upsertEnvelopeEntry(previous[key] ?? [], payload, {
            status: 'error',
            error: String(reason),
          }),
        }));
      });
    };
    listen<unknown>(`relay:envelope:${workspace}`, onEnvelope).then(stop => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(reason => {
      if (!disposed) setEnvelopeListenerError(String(reason));
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [available, workspaceId, selectedRoom, encryptedMode]);

  useEffect(() => {
    stickToBottom.current = true;
  }, [workspaceId, selectedRoom]);

  useEffect(() => {
    const element = logRef.current;
    if (!element || !stickToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }, [visibleMessages.length, envelopeList.length, selectedRoom, workspaceId, encryptedMode]);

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
    setMessageQuery('');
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
    setMessageQuery('');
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

  async function sendEncryptedMessage(
    workspace: string,
    roomId: string,
    key: string,
    rawBody: string,
    cleanSender: string,
    cleanBody: string,
  ) {
    dispatch({ type: 'send_started', workspaceId: workspace, roomId });
    setActionMessage('');
    try {
      const plaintext = validateEncryptedPlaintext(cleanBody);
      const rawEnvelope = await invoke<unknown>(
        'relay_e2e_encrypt',
        buildEncryptArgs(workspace, roomId, RELAY_E2E_DEFAULT_KEY_ID, plaintext),
      );
      const scope = { workspaceId: workspace, roomId, keyId: RELAY_E2E_DEFAULT_KEY_ID };
      if (!isEncryptedEnvelope(rawEnvelope) || !belongsToEnvelopeScope(rawEnvelope, scope)) {
        throw new Error('The backend returned a malformed encrypted envelope.');
      }
      if (activeScopeRef.current.workspaceId !== workspace || activeScopeRef.current.selectedRoom !== roomId) {
        return;
      }
      // The full envelope (with metadata) is sent opaque; plaintext never goes through relay_send_message.
      const receipt = parseEnvelopeForwardResult(
        await invoke<unknown>('relay_send_envelope', { envelope: rawEnvelope }),
        rawEnvelope,
      );
      if (receipt.workspaceId !== workspace || receipt.roomId !== roomId || receipt.keyId !== RELAY_E2E_DEFAULT_KEY_ID) {
        throw new Error('The relay returned a mismatched envelope receipt.');
      }
      if (activeScopeRef.current.workspaceId === workspace) {
        setEnvelopeEntries(previous => ({
          ...previous,
          [key]: upsertEnvelopeEntry(previous[key] ?? [], rawEnvelope, { status: 'ready', plaintext }),
        }));
      }
      dispatch({ type: 'draft_cleared_if_unchanged', workspaceId: workspace, roomId, sentRawBody: rawBody });
      safeSetItem(SENDER_KEY, cleanSender);
    } catch (reason) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: String(reason) });
    } finally {
      dispatch({ type: 'send_finished', workspaceId: workspace, roomId });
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
    if (encryptedMode) {
      await sendEncryptedMessage(workspace, roomId, key, rawBody, cleanSender, cleanBody);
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
      if (activeScopeRef.current.workspaceId !== workspace) return;
      dispatch({ type: 'send_succeeded', workspaceId: workspace, roomId, message: result, sentRawBody: rawBody });
      safeSetItem(SENDER_KEY, cleanSender);
    } catch (reason) {
      dispatch({ type: 'send_failed', workspaceId: workspace, roomId, error: String(reason) });
    } finally {
      dispatch({ type: 'send_finished', workspaceId: workspace, roomId });
    }
  }

  return <main className="kova-diagnostics relay-chat relay-v1">
    {!fixedRoom && <header>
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
    </header>}
    {!available ? <p role="status" className="relay-notice">Open the Tauri desktop app to connect to the shared office relay.</p> : <>
      {!fixedRoom && <section className="relay-panel relay-status" aria-labelledby="relay-status-heading">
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
        {!status && !statusLoadError && <LoadingSkeleton
          className="relay-status-skeleton" label="Checking relay status…" count={2} variant="line"
        />}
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
      </section>}

      {!workspaceId
        ? <div className="relay-panel">
          <EmptyState
            className="relay-empty-state"
            title="Connect a workspace"
            description="Connect a workspace in Workspace settings to load relay rooms and messages."
            icon={<Icon name="laptop" size={20} />}
          />
        </div>
        : <div className={fixedRoom ? "relay-group-grid" : "relay-grid"}>
          {!fixedRoom && <section className="relay-panel relay-rooms-panel" aria-labelledby="relay-rooms-heading">
            <div className="relay-panel-head">
              <div>
                <h2 id="relay-rooms-heading">Rooms</h2>
                <p className="relay-meta"><span>Workspace: {workspaceId}</span></p>
              </div>
              {roomsStatus === 'loaded' && <span className="relay-count">{rooms.length} {rooms.length === 1 ? 'room' : 'rooms'}</span>}
            </div>
            {roomsStatus === 'loaded' && rooms.length > 3 && <div className="relay-room-filter">
              <label htmlFor="relay-room-filter-input" className="relay-sr-only">Filter rooms</label>
              <input id="relay-room-filter-input" type="search" value={roomFilter} maxLength={64}
                placeholder="Filter rooms…" onChange={event => setRoomFilter(event.target.value)} />
            </div>}
            {roomsStatus === 'error' ? <div className="relay-alert" role="alert">
              <span>Could not load rooms. {workspaceRooms?.error}</span>
              <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry rooms</button>
            </div>
              : roomsStatus === 'loaded' && rooms.length ? filteredRooms.length ? <ul className="relay-rooms">
                {filteredRooms.map(room => {
                  const unread = unreadCountFor(chat, workspaceId, room);
                  return <li key={room}>
                    <button type="button" aria-current={selectedRoom === room ? 'true' : undefined} onClick={() => selectRoom(room)}>
                      <span aria-hidden="true">#</span> {room}
                      {unread > 0 && <span className="relay-unread" aria-label={`${unread} unread`}>
                        {unread > 99 ? '99+' : unread}
                      </span>}
                    </button>
                  </li>;
                })}
              </ul> : <p className="relay-meta" role="status">No rooms match “{roomFilter.trim()}”.</p>
              : roomsStatus === 'loaded' ? <EmptyState
                className="relay-empty-state"
                title="No rooms yet"
                description="Send the first message or open a room by ID."
              />
              : <LoadingSkeleton label="Loading rooms…" count={3} variant="row" />}
            <form className="relay-open-room" onSubmit={openRoom} noValidate>
              <label htmlFor="relay-room-input">Open room</label>
              <div className="relay-inline">
                <input id="relay-room-input" value={roomInput} maxLength={64} placeholder="general"
                  onChange={event => { setRoomInput(event.target.value); setRoomError(''); }} />
                <button type="submit" disabled={!roomInput.trim()}>Open</button>
              </div>
            </form>
            {roomError && <p className="relay-alert" role="alert">{roomError}</p>}
          </section>}

          <section className="relay-panel relay-conversation" aria-labelledby="relay-room-heading">
            <div className="relay-room-head">
              <div>
                <span className="relay-eyebrow">Conversation</span>
                <h2 id="relay-room-heading">{selectedRoom ? `# ${selectedRoom}` : 'No room selected'}</h2>
                <p className="relay-meta">{selectedRoom
                  ? `${encryptedMode ? envelopeList.length : visibleMessages.length} shown · ${encryptedMode ? 'E2E encrypted · ' : ''}workspace ${workspaceId}`
                  : 'Pick an existing room or open one by ID.'}</p>
              </div>
              {selectedRoom && (encryptedMode ? (currentEnvelopePhase.phase === 'loaded' || envelopeList.length > 0) : messagesLoaded) && <span className="relay-count">
                {encryptedMode
                  ? `${envelopeList.length} encrypted ${envelopeList.length === 1 ? 'message' : 'messages'}`
                  : `${visibleMessages.length} ${visibleMessages.length === 1 ? 'message' : 'messages'}`}
              </span>}
            </div>
            {selectedRoom && messagesLoaded && !encryptedMode && <div className="relay-message-search">
              <label htmlFor="relay-message-search-input" className="relay-sr-only">Search messages in #{selectedRoom}</label>
              <input id="relay-message-search-input" type="search" value={messageQuery} maxLength={200}
                placeholder={`Search #${selectedRoom} messages…`}
                onChange={event => setMessageQuery(event.target.value)} />
              {messageQuery && <button type="button" className="relay-btn relay-btn--sm"
                onClick={() => setMessageQuery('')}>Clear search</button>}
            </div>}
            {listenerError && <div className="relay-alert" role="alert">
              <span>Live updates unavailable. {listenerError}</span>
            </div>}
            {!selectedRoom ? <EmptyState
              className="relay-empty-state"
              title="Choose a room"
              description="Select a room from the list or open one by ID to load its message history."
              icon={<Icon name="message" size={20} />}
            /> : <>
              <div className="relay-toolbar" role="group" aria-label="Message transport">
                <label className="relay-hint">
                  <input type="checkbox" checked={encryptedMode} onChange={event => {
                    setEncryptedMode(event.target.checked);
                    setActionError('');
                    setEnvelopeListenerError('');
                  }} /> Encrypted room (E2E)
                </label>
                <span className="relay-hint">{encryptedMode
                  ? 'Uses relay_e2e_encrypt → relay_send_envelope and decrypts incoming envelopes.'
                  : 'Plaintext relay messages. Enable encrypted mode to send and read E2E envelopes.'}</span>
              </div>
              {encryptedMode ? <>
                {envelopeListenerError && <div className="relay-alert" role="alert">
                  <span>Live encrypted updates unavailable. {envelopeListenerError}</span>
                </div>}
                {currentEnvelopePhase.phase === 'error' ? <div className="relay-alert" role="alert">
                  <span>Could not load encrypted messages. {currentEnvelopePhase.error}</span>
                  <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry encrypted history</button>
                </div>
                  : currentEnvelopePhase.phase !== 'loaded' && !envelopeList.length ? <LoadingSkeleton
                    className="relay-log relay-log--loading" label="Loading encrypted envelopes…" count={3} variant="bubble"
                  />
                  : envelopeList.length ? <div className="relay-log" ref={logRef} role="log" aria-live="polite"
                    aria-label={`Encrypted messages in ${selectedRoom}`} onScroll={handleLogScroll}>
                    {envelopeList.map(entry => <article key={envelopeId(entry.envelope)} className="relay-message">
                      <span className="relay-avatar" aria-hidden="true"><Icon name="shield" size={16} /></span>
                      <div className="relay-message-body">
                        <header>
                          <strong>Encrypted envelope</strong>
                          <time dateTime={relayDateTime(entry.envelope.sentAt)}>{formatRelayTime(entry.envelope.sentAt)}</time>
                        </header>
                        {entry.status === 'ready' ? <p>{entry.plaintext}</p>
                          : entry.status === 'error' ? <p role="alert">Could not decrypt this envelope: {entry.error}</p>
                          : <p>Decrypting…</p>}
                        <small className="relay-hint">key {entry.envelope.keyId} · nonce {entry.envelope.nonce.slice(0, 12)}…</small>
                      </div>
                    </article>)}
                  </div>
                  : <EmptyState
                    className="relay-empty-state"
                    title={`No encrypted messages in #${selectedRoom} yet`}
                    description="Generate the room key in the safety-number panel, then send an encrypted message below."
                    icon={<Icon name="shield" size={20} />}
                  />}
              </> : (messagesPhase === 'error' ? <div className="relay-alert" role="alert">
                <span>Could not load messages. {roomMessages?.error}</span>
                <button type="button" className="relay-btn relay-btn--sm" onClick={refresh}>Retry messages</button>
              </div>
                : !messagesLoaded ? <LoadingSkeleton
                  className="relay-log relay-log--loading" label="Loading messages…" count={3} variant="bubble"
                />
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
                : messageQuery.trim() && (roomMessages?.items.length ?? 0) > 0
                  ? <EmptyState
                    className="relay-empty-state"
                    title="No matching messages"
                    description={`Nothing in #${selectedRoom} matches “${messageQuery.trim()}”.`}
                    icon={<Icon name="search" size={20} />}
                  />
                  : <EmptyState
                    className="relay-empty-state"
                    title={`No messages in #${selectedRoom} yet`}
                    description={`Start the conversation below. Messages stay scoped to workspace ${workspaceId}.`}
                    icon={<Icon name="message" size={20} />}
                  />)}
              <form className="relay-composer" onSubmit={sendMessage} noValidate>
                {incomingDraft && <div className="relay-toolbar">
                  <button type="button" className="relay-btn" disabled={!!body}
                    onClick={() => {
                      if (!workspaceId || !selectedRoom || chat.workspaceId !== workspaceId || body) return;
                      updateDraft(incomingDraft);
                      onDraftImported?.();
                    }}>Copy KOVA draft to #{selectedRoom}</button>
                  {!!body && <span className="relay-hint">Clear the room draft first to copy the KOVA draft.</span>}
                </div>}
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
                    {sending ? 'Sending…' : encryptedMode ? 'Send encrypted' : 'Send message'}
                  </button>
                  <button type="button" className="relay-btn" onClick={() => setPairingOpen(v => !v)}>
                    <Icon name="shield" size={14} />
                    {trustBadgeLabel(peerTrust)}
                  </button>
                  {encryptedMode && <span className="relay-hint">XChaCha20-Poly1305 · key {RELAY_E2E_DEFAULT_KEY_ID}</span>}
                  <span className="relay-hint">Enter sends · Shift+Enter adds a new line · {body.length}/{RELAY_MAX_BODY}</span>
                </div>
                {pairingOpen && (
                  <div className="kova-ops-panel" role="region" aria-label="Peer safety-number verification">
                    <p className="relay-hint">Compare 16-block SHA-256 safety numbers out-of-band before marking a peer verified. Room keys are generated with <code>XChaCha20-Poly1305</code> and stay inside the OS keychain / <code>0o600</code> vault (never returned to the UI).</p>
                    {available && workspaceId && selectedRoom && (
                      <div className="relay-toolbar">
                        <button type="button" className="relay-btn" disabled={keyBusy} onClick={() => {
                          if (keyBusy) return;
                          const targetWs = workspaceId;
                          const targetRoom = selectedRoom;
                          const opSeq = ++keyOpSeqRef.current;
                          setKeyBusy(true);
                          setActionError('');
                          void invoke<{ safetyNumber?: string }>('relay_e2e_generate_key', {
                            workspaceId: targetWs,
                            roomId: targetRoom,
                            keyId: RELAY_E2E_DEFAULT_KEY_ID,
                          }).then(res => {
                            if (opSeq !== keyOpSeqRef.current || activeScopeRef.current.workspaceId !== targetWs || activeScopeRef.current.selectedRoom !== targetRoom) return;
                            if (res.safetyNumber) {
                              setPeerDigest(res.safetyNumber.replaceAll(' ', ''));
                              setPeerTrust('pending');
                            }
                            setRevision(value => value + 1);
                          }).catch(reason => {
                            if (opSeq !== keyOpSeqRef.current || activeScopeRef.current.workspaceId !== targetWs || activeScopeRef.current.selectedRoom !== targetRoom) return;
                            setActionError(String(reason));
                          }).finally(() => {
                            if (opSeq === keyOpSeqRef.current) setKeyBusy(false);
                          });
                        }}>{keyBusy ? 'Working…' : 'Generate room key'}</button>
                        <button type="button" className="relay-btn" disabled={keyBusy} onClick={() => {
                          if (keyBusy) return;
                          const targetWs = workspaceId;
                          const targetRoom = selectedRoom;
                          const opSeq = ++keyOpSeqRef.current;
                          setKeyBusy(true);
                          setActionError('');
                          void invoke<{ safetyNumber?: string }>('relay_e2e_safety_number', {
                            workspaceId: targetWs,
                            roomId: targetRoom,
                            keyId: RELAY_E2E_DEFAULT_KEY_ID,
                          }).then(res => {
                            if (opSeq !== keyOpSeqRef.current || activeScopeRef.current.workspaceId !== targetWs || activeScopeRef.current.selectedRoom !== targetRoom) return;
                            if (res.safetyNumber) setPeerDigest(res.safetyNumber.replaceAll(' ', ''));
                          }).catch(reason => {
                            if (opSeq !== keyOpSeqRef.current || activeScopeRef.current.workspaceId !== targetWs || activeScopeRef.current.selectedRoom !== targetRoom) return;
                            setActionError(String(reason));
                          }).finally(() => {
                            if (opSeq === keyOpSeqRef.current) setKeyBusy(false);
                          });
                        }}>Show safety number</button>
                      </div>
                    )}
                    <input aria-label="Peer SHA-256 fingerprint" value={peerDigest} placeholder="64 hex chars…" onChange={e => { setPeerDigest(e.target.value); setPeerTrust('pending'); }} />
                    {formattedSafety && <p className="p2-safety-grid">{formattedSafety}</p>}
                    <div className="relay-toolbar">
                      <button type="button" className="relay-btn" disabled={!formattedSafety} onClick={() => setPeerTrust('verified')}>Mark verified</button>
                      <button type="button" className="relay-btn" onClick={() => { setPeerTrust('unverified'); setPeerDigest(''); }}>Reset</button>
                    </div>
                  </div>
                )}
                {sendError && <p className="relay-alert" role="alert">{sendError}</p>}
              </form>
            </>}
          </section>
        </div>}
    </>}
  </main>;
}

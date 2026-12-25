import {
  COMMS_MAX_BODY,
  contactIdFromName,
  isCommsChannel,
  isMessageRecord,
  isPersonRecord,
  mergePersonMessages,
  messageUtf8Bytes,
} from './comms.ts';
import type { CommsChannel, MessageRecord, PersonRecord } from './comms.ts';
import { createRequestGate } from './governorEvals.ts';
import {
  bumpContactsRevision,
  bumpMessagesRevision,
  initialPeopleRevisions,
} from './peopleRevisions.ts';
import type { PeopleRevisions } from './peopleRevisions.ts';

export const HISTORY_LIMIT = 200;

export type PeopleMessageState = {
  key: string;
  items: MessageRecord[] | null;
  loading: boolean;
  error: string;
};

export type PeopleSendStatus = {
  sending: boolean;
  error: string;
};

export type PeopleAddFormState = {
  adding: boolean;
  newName: string;
  newRole: string;
  newEmail: string;
  newChannel: CommsChannel;
  addBusy: boolean;
  addError: string;
};

export type PeopleControllerState = {
  workspaceId: string | null;
  people: PersonRecord[] | null;
  peopleLoading: boolean;
  peopleError: string;
  selectedId: string;
  query: string;
  notice: string;
  adding: boolean;
  newName: string;
  newRole: string;
  newEmail: string;
  newChannel: CommsChannel;
  addBusy: boolean;
  addError: string;
  messageState: PeopleMessageState;
  drafts: Record<string, string>;
  sendStates: Record<string, PeopleSendStatus>;
};

export type PeopleInvoker = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export type PeopleController = {
  getState(): PeopleControllerState;
  subscribe(listener: () => void): () => void;
  setWorkspace(workspaceId: string | null): Promise<void>;
  cancelPending(): void;
  refreshContacts(): Promise<void>;
  retryThreadMessages(): Promise<void>;
  selectPerson(personId: string): Promise<void>;
  setQuery(query: string): void;
  dismissNotice(): void;
  toggleAdding(): void;
  updateAddForm(patch: Partial<Pick<PeopleAddFormState, 'newName' | 'newRole' | 'newEmail' | 'newChannel'>>): void;
  addPerson(): Promise<boolean>;
  updateDraft(value: string): void;
  sendMessage(): Promise<void>;
  dismissSendError(): void;
};

export function recordKey(workspaceId: string, personId: string): string {
  return `${workspaceId}:${personId}`;
}

function emptyMessages(): PeopleMessageState {
  return { key: '', items: null, loading: false, error: '' };
}

function scopedPeopleFor(state: PeopleControllerState): PersonRecord[] | null {
  return state.people
    ? state.people.filter((person) => person.workspaceId === state.workspaceId)
    : null;
}

export function activePersonFor(state: PeopleControllerState): PersonRecord | undefined {
  const scoped = scopedPeopleFor(state);
  return scoped?.find((person) => person.id === state.selectedId) ?? scoped?.[0];
}

/**
 * Controller for the Tauri-backed People & Messages screen. Owns the people,
 * message-thread and add-contact request gates plus per-conversation drafts
 * and send state so async races and retries can be tested directly in Node.
 */
export function createPeopleController({ invoke }: { invoke: PeopleInvoker }): PeopleController {
  let state: PeopleControllerState = {
    workspaceId: null,
    people: null,
    peopleLoading: false,
    peopleError: '',
    selectedId: '',
    query: '',
    notice: '',
    adding: false,
    newName: '',
    newRole: '',
    newEmail: '',
    newChannel: 'internal',
    addBusy: false,
    addError: '',
    messageState: emptyMessages(),
    drafts: {},
    sendStates: {},
  };
  let revisions: PeopleRevisions = initialPeopleRevisions;
  const listeners = new Set<() => void>();
  const peopleGate = createRequestGate();
  const messageGate = createRequestGate();
  const addGate = createRequestGate();
  let selectAfterLoad: { workspaceId: string; id: string } | null = null;

  function update(
    patch: Partial<PeopleControllerState> | ((current: PeopleControllerState) => Partial<PeopleControllerState>),
  ) {
    const resolved = typeof patch === 'function' ? patch(state) : patch;
    state = { ...state, ...resolved };
    for (const listener of [...listeners]) listener();
  }

  function setSendStatus(key: string, status: PeopleSendStatus | null) {
    update((current) => {
      if (status === null) {
        if (!(key in current.sendStates)) return {};
        const next = { ...current.sendStates };
        delete next[key];
        return { sendStates: next };
      }
      return { sendStates: { ...current.sendStates, [key]: status } };
    });
  }

  async function loadMessagesFor(workspaceId: string, person: PersonRecord): Promise<void> {
    const gate = messageGate;
    const token = gate.next();
    const key = recordKey(workspaceId, person.id);
    update({ messageState: { key, items: null, loading: true, error: '' } });
    try {
      const result = await invoke('messages_list', {
        workspaceId,
        personId: person.id,
        limit: HISTORY_LIMIT,
      });
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(result)) throw new Error('The backend returned malformed message history.');
      const valid = result
        .filter(isMessageRecord)
        .filter((message) => message.workspaceId === workspaceId && message.personId === person.id);
      update((current) => current.messageState.key === key
        ? {
          messageState: {
            key,
            items: mergePersonMessages(valid, [], HISTORY_LIMIT),
            loading: false,
            error: '',
          },
        }
        : {});
    } catch (reason) {
      if (!gate.isCurrent(token)) return;
      update((current) => current.messageState.key === key
        ? { messageState: { ...current.messageState, items: null, loading: false, error: String(reason) } }
        : {});
    }
  }

  async function loadPeople(): Promise<void> {
    const workspaceId = state.workspaceId;
    if (!workspaceId) {
      peopleGate.invalidate();
      messageGate.invalidate();
      update({
        people: null,
        peopleLoading: false,
        peopleError: '',
        selectedId: '',
        messageState: emptyMessages(),
      });
      return;
    }
    const gate = peopleGate;
    const token = gate.next();
    const preferred = selectAfterLoad;
    selectAfterLoad = null;
    messageGate.invalidate();
    update({
      people: null,
      peopleLoading: true,
      peopleError: '',
      selectedId: '',
      addError: '',
      messageState: emptyMessages(),
    });
    try {
      const result = await invoke('people_list', { workspaceId });
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(result)) throw new Error('The backend returned a malformed contact list.');
      const valid = result
        .filter(isPersonRecord)
        .filter((person) => person.workspaceId === workspaceId)
        .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
      const nextSelectedId = preferred?.workspaceId === workspaceId && valid.some((person) => person.id === preferred.id)
        ? preferred.id
        : valid[0]?.id ?? '';
      update({ people: valid, selectedId: nextSelectedId, peopleLoading: false });
      const selectedPerson = valid.find((person) => person.id === nextSelectedId);
      if (selectedPerson) void loadMessagesFor(workspaceId, selectedPerson);
    } catch (reason) {
      if (!gate.isCurrent(token)) return;
      update({ people: [], peopleLoading: false, peopleError: String(reason) });
    }
  }

  async function setWorkspace(workspaceId: string | null): Promise<void> {
    addGate.invalidate();
    selectAfterLoad = null;
    update({
      workspaceId,
      adding: false,
      addBusy: false,
      addError: '',
      newName: '',
      newRole: '',
      newEmail: '',
      newChannel: 'internal',
      notice: '',
    });
    return loadPeople();
  }

  function cancelPending() {
    peopleGate.invalidate();
    messageGate.invalidate();
    addGate.invalidate();
    update((current) => (current.peopleLoading || current.addBusy)
      ? { peopleLoading: false, addBusy: false }
      : {});
  }

  async function refreshContacts(): Promise<void> {
    const selected = activePersonFor(state);
    if (state.workspaceId && selected) selectAfterLoad = { workspaceId: state.workspaceId, id: selected.id };
    update({ notice: '' });
    revisions = bumpContactsRevision(revisions);
    return loadPeople();
  }

  async function retryThreadMessages(): Promise<void> {
    revisions = bumpMessagesRevision(revisions);
    const workspaceId = state.workspaceId;
    const person = activePersonFor(state);
    if (!workspaceId || !person) return;
    return loadMessagesFor(workspaceId, person);
  }

  async function selectPerson(personId: string): Promise<void> {
    const workspaceId = state.workspaceId;
    const previous = workspaceId && activePersonFor(state)
      ? recordKey(workspaceId, activePersonFor(state)!.id)
      : '';
    update({ selectedId: personId, notice: '' });
    if (!workspaceId) return;
    const next = activePersonFor(state);
    if (!next) {
      messageGate.invalidate();
      update({ messageState: emptyMessages() });
      return;
    }
    const nextKey = recordKey(workspaceId, next.id);
    if (nextKey !== previous || state.messageState.key !== nextKey) {
      await loadMessagesFor(workspaceId, next);
    }
  }

  function setQuery(query: string) {
    update({ query });
  }

  function dismissNotice() {
    update({ notice: '' });
  }

  function toggleAdding() {
    update((current) => ({ adding: !current.adding, addError: '' }));
  }

  function updateAddForm(
    patch: Partial<Pick<PeopleAddFormState, 'newName' | 'newRole' | 'newEmail' | 'newChannel'>>,
  ) {
    update(patch);
  }

  async function addPerson(): Promise<boolean> {
    const workspaceId = state.workspaceId;
    if (!workspaceId || state.addBusy) return false;
    const name = state.newName.trim();
    if (!name) {
      update({ addError: 'Enter a contact name.' });
      return false;
    }
    if (name.length > 256) {
      update({ addError: 'Contact name must be 256 characters or fewer.' });
      return false;
    }
    const scoped = (state.people ?? []).filter((person) => person.workspaceId === workspaceId);
    const id = contactIdFromName(name, scoped.map((person) => person.id));
    const args: Record<string, unknown> = {
      workspaceId,
      id,
      name,
      role: state.newRole.trim(),
      email: state.newEmail.trim(),
      channel: state.newChannel,
    };
    const gate = addGate;
    const token = gate.next();
    update({ addBusy: true, addError: '', notice: '' });
    let reload: Promise<void> | null = null;
    let succeeded = false;
    try {
      const result = await invoke('people_upsert', args);
      if (!gate.isCurrent(token)) return false;
      if (!isPersonRecord(result) || result.workspaceId !== workspaceId) {
        throw new Error('The backend returned a malformed contact.');
      }
      // Ignore any already-pending people_list response: it predates this
      // upsert and must not erase the new contact or move selection back.
      peopleGate.invalidate();
      selectAfterLoad = { workspaceId, id: result.id };
      update((current) => {
        const rest = (current.people ?? []).filter((person) => person.id !== result.id);
        return {
          people: [result, ...rest].sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name)),
          selectedId: result.id,
          peopleError: '',
          adding: false,
          newName: '',
          newRole: '',
          newEmail: '',
          newChannel: 'internal',
          notice: `Added ${result.name}.`,
        };
      });
      revisions = bumpContactsRevision(revisions);
      reload = loadPeople();
      succeeded = true;
    } catch (reason) {
      if (gate.isCurrent(token)) update({ addError: String(reason) });
    } finally {
      if (gate.isCurrent(token)) update({ addBusy: false });
    }
    if (reload) await reload;
    return succeeded;
  }

  function updateDraft(value: string) {
    const workspaceId = state.workspaceId;
    const active = activePersonFor(state);
    if (!workspaceId || !active) return;
    const key = recordKey(workspaceId, active.id);
    update((current) => {
      const drafts = current.drafts[key] === value && !current.sendStates[key]?.error
        ? current.drafts
        : { ...current.drafts, [key]: value };
      let sendStates = current.sendStates;
      if (sendStates[key]?.error) {
        sendStates = { ...sendStates };
        delete sendStates[key];
      }
      return drafts === current.drafts && sendStates === current.sendStates ? {} : { drafts, sendStates };
    });
  }

  function dismissSendError() {
    const workspaceId = state.workspaceId;
    const active = activePersonFor(state);
    if (!workspaceId || !active) return;
    setSendStatus(recordKey(workspaceId, active.id), null);
  }

  async function sendMessage(): Promise<void> {
    const workspaceId = state.workspaceId;
    const active = activePersonFor(state);
    if (!workspaceId || !active) return;
    const key = recordKey(workspaceId, active.id);
    const status = state.sendStates[key];
    if (status?.sending) return;
    const messages = state.messageState.key === key ? state.messageState.items : null;
    if (messages === null) return;
    const draft = state.drafts[key] ?? '';
    const body = draft.trim();
    if (!body) return;
    if (messageUtf8Bytes(body) > COMMS_MAX_BODY) {
      setSendStatus(key, { sending: false, error: 'Message must be 16384 bytes or fewer.' });
      return;
    }
    const rawDraft = state.drafts[key] ?? '';
    const personId = active.id;
    const channel = isCommsChannel(active.channel) ? active.channel : 'internal';
    setSendStatus(key, { sending: true, error: '' });
    update({ notice: '' });
    try {
      const result = await invoke('messages_send', { workspaceId, personId, channel, body });
      if (!isMessageRecord(result) || result.workspaceId !== workspaceId || result.personId !== personId) {
        throw new Error('The backend returned a malformed message.');
      }
      update((current) => ({
        messageState: current.messageState.key === key && current.messageState.items
          ? { ...current.messageState, items: mergePersonMessages(current.messageState.items, [result], HISTORY_LIMIT) }
          : current.messageState,
        drafts: current.drafts[key] === rawDraft
          ? { ...current.drafts, [key]: '' }
          : current.drafts,
      }));
      setSendStatus(key, null);
    } catch (reason) {
      setSendStatus(key, { sending: false, error: String(reason) });
    }
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setWorkspace,
    cancelPending,
    refreshContacts,
    retryThreadMessages,
    selectPerson,
    setQuery,
    dismissNotice,
    toggleAdding,
    updateAddForm,
    addPerson,
    updateDraft,
    sendMessage,
    dismissSendError,
  };
}

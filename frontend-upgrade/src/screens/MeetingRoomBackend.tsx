import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { personInitials } from '../comms';
import {
  appendMeetingNote,
  formatMeetingTime,
  isMeetingRecord,
  MEETING_MAX_NOTE_BYTES,
  MEETING_MAX_PARTICIPANT_CHARS,
  MEETING_MAX_PARTICIPANTS,
  MEETING_MAX_TITLE,
  meetingNoteUtf8Bytes,
  meetingStatusLabel,
  parseParticipantsInput,
  sortMeetings,
} from '../meetings';
import type { MeetingRecord } from '../meetings';
import { createRequestGate } from '../governorEvals';
import CommunicationActions from './CommunicationActions';
import './people.css';
import './people-v1.css';

type Workspace = 'company' | 'personal';

/** Tauri-backed Meeting Room screen. Browser preview uses the demo screen. */
export default function MeetingRoomBackend({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const [meetings, setMeetings] = useState<MeetingRecord[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');

  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [participantInput, setParticipantInput] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  const [noteDraft, setNoteDraft] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState('');

  const loadGate = useRef(createRequestGate());
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  const scopedMeetings = useMemo(
    () => (meetings ? meetings.filter((meeting) => meeting.workspaceId === workspaceId) : null),
    [meetings, workspaceId],
  );
  const selected = useMemo(
    () => scopedMeetings?.find((meeting) => meeting.id === selectedId) ?? scopedMeetings?.[0],
    [scopedMeetings, selectedId],
  );
  const selectedIdRef = useRef('');
  selectedIdRef.current = selected?.id ?? '';

  const filtered = useMemo(() => {
    const list = scopedMeetings ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return list;
    return list.filter((meeting) =>
      meeting.title.toLowerCase().includes(term) ||
      meeting.notes.toLowerCase().includes(term) ||
      meetingStatusLabel(meeting.status).toLowerCase().includes(term) ||
      meeting.participants.some((participant) => participant.toLowerCase().includes(term)) ||
      meeting.id.toLowerCase().includes(term));
  }, [scopedMeetings, query]);

  useEffect(() => {
    if (!workspaceId) {
      setMeetings(null);
      setLoading(false);
      setError('');
      setSelectedId('');
      setNotice('');
      setCreating(false);
      setCreateError('');
      setNoteDraft('');
      setNoteError('');
      return;
    }
    const gate = loadGate.current;
    const token = gate.next();
    setMeetings(null);
    setLoading(true);
    setError('');
    setSelectedId('');
    setNotice('');
    setCreating(false);
    setCreateError('');
    setNoteDraft('');
    setNoteError('');
    invoke<unknown>('meetings_list', { workspaceId }).then((result) => {
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(result)) throw new Error('The backend returned a malformed meeting list.');
      const valid = sortMeetings(
        result
          .filter(isMeetingRecord)
          .filter((meeting) => meeting.workspaceId === workspaceId),
      );
      setMeetings(valid);
      setSelectedId(valid[0]?.id ?? '');
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setMeetings([]);
      setError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, revision]);

  useEffect(() => () => {
    loadGate.current.invalidate();
  }, []);

  function refresh() {
    setNotice('');
    setRevision((value) => value + 1);
  }

  function selectMeeting(meetingId: string) {
    setSelectedId(meetingId);
    setNotice('');
    setNoteDraft('');
    setNoteError('');
  }

  async function createMeeting(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || createBusy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setCreateError('Enter a meeting title.');
      return;
    }
    if (Array.from(cleanTitle).length > MEETING_MAX_TITLE) {
      setCreateError(`Meeting title must be ${MEETING_MAX_TITLE} characters or fewer.`);
      return;
    }
    const participants = parseParticipantsInput(participantInput);
    const activeWorkspace = workspaceId;
    setCreateBusy(true);
    setCreateError('');
    setNotice('');
    try {
      const result = await invoke<unknown>('meetings_create', {
        workspaceId: activeWorkspace,
        title: cleanTitle,
        participants,
      });
      if (!isMeetingRecord(result) || result.workspaceId !== activeWorkspace) {
        throw new Error('The backend returned a malformed meeting.');
      }
      if (workspaceRef.current !== activeWorkspace) return;
      setMeetings((current) => sortMeetings([
        result,
        ...(current ?? []).filter((meeting) => meeting.id !== result.id),
      ]));
      setSelectedId(result.id);
      setError('');
      setCreating(false);
      setTitle('');
      setParticipantInput('');
      setNoteDraft('');
      setNoteError('');
      setNotice(`Scheduled ${result.title}.`);
    } catch (reason) {
      if (workspaceRef.current === activeWorkspace) setCreateError(String(reason));
    } finally {
      setCreateBusy(false);
    }
  }

  async function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || !selected || noteBusy) return;
    const cleanNote = noteDraft.trim();
    if (!cleanNote) {
      setNoteError('Enter a note.');
      return;
    }
    if (meetingNoteUtf8Bytes(cleanNote) > MEETING_MAX_NOTE_BYTES) {
      setNoteError(`Note must be ${MEETING_MAX_NOTE_BYTES} bytes or fewer.`);
      return;
    }
    const activeWorkspace = workspaceId;
    const meetingId = selected.id;
    const rawDraft = noteDraft;
    setNoteBusy(true);
    setNoteError('');
    setNotice('');
    try {
      const updated = await invoke<unknown>('meetings_add_note', {
        workspaceId: activeWorkspace,
        meetingId,
        note: cleanNote,
      });
      if (updated !== true) throw new Error('The meeting could not be found.');
      if (workspaceRef.current !== activeWorkspace) return;
      setMeetings((current) => current?.map((meeting) => meeting.id === meetingId
        ? { ...meeting, notes: appendMeetingNote(meeting.notes, cleanNote) }
        : meeting) ?? current);
      if (selectedIdRef.current === meetingId) {
        setNoteDraft((current) => current === rawDraft ? '' : current);
      }
      setNotice('Meeting note saved.');
    } catch (reason) {
      if (workspaceRef.current === activeWorkspace) setNoteError(String(reason));
    } finally {
      setNoteBusy(false);
    }
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load meetings.</p>
    </main>;
  }

  const participantInputLimit = MEETING_MAX_PARTICIPANTS * (MEETING_MAX_PARTICIPANT_CHARS + 2);

  return <div className="people-screen people-v1 people-meeting" data-screen="meeting-room">
    <aside className="people-side" aria-label="Meeting list">
      <div>
        <h2 className="people-side-title">Meetings</h2>
        <p className="people-side-sub">
          {workspace === 'company' ? 'Company workspace' : 'Personal workspace'} · {workspaceId}
        </p>
      </div>

      <label className="people-search">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search meetings…"
          aria-label="Search meetings"
        />
      </label>

      <div className="people-conv-list" role="list">
        {loading && scopedMeetings === null && (
          <div className="pv-loading" role="status">
            <span className="pv-loading-label">Loading meetings…</span>
            <div className="pv-skeleton-stack" aria-hidden="true">
              <span className="pv-skeleton pv-skeleton--row" />
              <span className="pv-skeleton pv-skeleton--row" />
              <span className="pv-skeleton pv-skeleton--row" />
            </div>
          </div>
        )}
        {error && (
          <div className="pv-error" role="alert">
            <span>Could not load meetings. {error}</span>
            <button type="button" className="people-btn primary" onClick={refresh} disabled={loading}>
              Retry meetings
            </button>
          </div>
        )}
        {scopedMeetings !== null && filtered.length === 0 && !loading && !error && (
          <div className="pv-side-empty">
            {query.trim() ? 'No matching meetings.' : 'No meetings yet. Schedule one below.'}
          </div>
        )}
        {filtered.map((meeting) => <button
          type="button"
          key={meeting.id}
          className={`people-conv-item ${selected?.id === meeting.id ? 'active' : ''}`}
          onClick={() => selectMeeting(meeting.id)}
          aria-current={selected?.id === meeting.id ? 'true' : undefined}
        >
          <span className="people-avatar" aria-hidden="true">{personInitials(meeting.title)}</span>
          <span className="people-conv-body">
            <span className="people-conv-top">
              <span className="people-conv-name">{meeting.title}</span>
              <span className="people-conv-time">{meetingStatusLabel(meeting.status)}</span>
            </span>
            <span className="people-conv-bottom">
              <span className="people-conv-preview">
                {meeting.participants.length} participant{meeting.participants.length === 1 ? '' : 's'} · {formatMeetingTime(meeting.createdAt)}
              </span>
            </span>
          </span>
        </button>)}
      </div>

      <button
        type="button"
        className="people-btn"
        onClick={() => { setCreating((value) => !value); setCreateError(''); }}
      >
        {creating ? 'Cancel scheduling' : 'Schedule meeting'}
      </button>
      {creating && <form className="people-backend-form" onSubmit={createMeeting}>
        <label>Title
          <input
            required
            maxLength={MEETING_MAX_TITLE}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Design review"
          />
        </label>
        <label>Participants
          <textarea
            rows={2}
            maxLength={participantInputLimit}
            value={participantInput}
            onChange={(event) => setParticipantInput(event.target.value)}
            placeholder="Maya, Rafi (comma or newline separated)"
          />
        </label>
        <button type="submit" className="people-btn primary" disabled={createBusy || !title.trim()}>
          {createBusy ? 'Scheduling…' : 'Save meeting'}
        </button>
        {createError && <p className="people-empty" role="alert">{createError}</p>}
      </form>}

      <p className="people-demo-note" style={{ marginTop: 'auto' }}>
        Workspace-scoped Rust backend · {scopedMeetings?.length ?? 0} meetings
      </p>
    </aside>

    <section className="people-main" aria-label={selected ? `Meeting ${selected.title}` : 'Meeting details'}>
      {notice && <div className="people-demo-banner" role="status">
        <span>{notice}</span>
        <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}>×</button>
      </div>}

      {selected ? <>
        <header className="people-meet-head">
          <div>
            <span className="people-badge blue dept">
              {workspace === 'company' ? 'Company workspace' : 'Personal workspace'}
            </span>
            <div className="people-meet-title-row">
              <h1>{selected.title}</h1>
              <span className={`people-badge ${selected.status === 'live' ? 'red' : 'neutral'}`}>
                {selected.status === 'live' && <span className="people-dot red" aria-hidden="true" />}
                {meetingStatusLabel(selected.status)}
              </span>
            </div>
            <p className="people-meet-sub">Created {formatMeetingTime(selected.createdAt)}</p>
          </div>
          <CommunicationActions context="Participants" members={selected.participants.map(name => ({ name }))}
            actions={loading ? [] : [{ label: 'Refresh meetings', run: refresh }]} />
        </header>

        <div className="people-meeting-panel">
          <h2>
            Participants <span className="people-badge neutral">{selected.participants.length}</span>
          </h2>
          {selected.participants.length > 0 ? <div className="people-participant-grid">
            {selected.participants.map((participant, index) => <div
              className="people-meeting-participant"
              key={`${participant}-${index}`}
            >
              <span className="people-avatar sm" aria-hidden="true">{personInitials(participant)}</span>
              <span>{participant}</span>
            </div>)}
          </div> : <p className="people-empty">
            No participants added. Schedule a meeting with participant names to populate this list.
          </p>}
        </div>

        <div className="people-meeting-panel">
          <h2>Meeting notes</h2>
          {selected.notes
            ? <pre className="people-meeting-notes">{selected.notes}</pre>
            : <p className="people-empty">No notes saved yet. Add the first note from the Meeting notes panel.</p>}
        </div>
      </> : loading ? (
        <div className="pv-detail-loading" role="status">
          <span className="pv-loading-label">Loading meeting details…</span>
          <span className="pv-skeleton pv-skeleton--hero" aria-hidden="true" />
          <span className="pv-skeleton pv-skeleton--panel" aria-hidden="true" />
        </div>
      ) : error ? (
        <div className="pv-empty-state">
          <strong>Meetings could not be loaded</strong>
          <p>Check the workspace connection and retry from the meeting list.</p>
        </div>
      ) : (
        <div className="pv-empty-state">
          <strong>Select or schedule a meeting</strong>
          <p>Pick a meeting from the list or schedule a new one to view participants and notes.</p>
        </div>
      )}
    </section>

    <aside className="people-inspector" aria-label="Meeting notes and details">
      <div>
        <h2 className="people-side-title">Meeting notes</h2>
        <p className="people-side-sub">Workspace-scoped record</p>
      </div>
      {selected ? <>
        <div className="people-info-row">
          <span className="people-info-label">Status</span>
          <span className="people-badge neutral">{meetingStatusLabel(selected.status)}</span>
        </div>
        <div className="people-info-row">
          <span className="people-info-label">Created</span>
          <span className="people-info-value">{formatMeetingTime(selected.createdAt)}</span>
        </div>
        <div className="people-info-row">
          <span className="people-info-label">Workspace</span>
          <span className="people-info-value">{selected.workspaceId}</span>
        </div>
        <div className="people-info-row">
          <span className="people-info-label">Record ID</span>
          <span className="people-info-value">{selected.id}</span>
        </div>
        <hr className="people-divider" />
        <form className="people-backend-form" onSubmit={addNote}>
          <label>Add note
            <textarea
              rows={4}
              maxLength={MEETING_MAX_NOTE_BYTES}
              value={noteDraft}
              disabled={noteBusy}
              onChange={(event) => {
                setNoteDraft(event.target.value);
                if (noteError) setNoteError('');
              }}
              placeholder="Append a note to this meeting…"
            />
          </label>
          <button type="submit" className="people-btn primary" disabled={noteBusy || !noteDraft.trim()}>
            {noteBusy ? 'Saving…' : 'Save note'}
          </button>
          {noteError && <p className="people-empty" role="alert">{noteError}</p>}
        </form>
        <p className="people-demo-note">
          Notes are stored in the workspace-scoped backend database. Live audio/video calling is not connected.
        </p>
      </> : <p className="people-demo-note">Select a meeting to view details and notes.</p>}
    </aside>
  </div>;
}

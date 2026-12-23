import React, { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import MeetingRoomBackend from './MeetingRoomBackend';
import './people.css';
import './people-v1.css';

export type Workspace = 'company' | 'personal';

export interface MeetingRoomProps {
  workspace: Workspace;
  workspaceId?: string | null;
}

interface Participant {
  id: string;
  name: string;
  role: string;
  initials: string;
  muted?: boolean;
  isAgent?: boolean;
}

interface ActionItem {
  id: string;
  title: string;
  owner: string;
  due: string;
  checked?: boolean;
}

interface Room {
  id: string;
  name: string;
  department: string;
  subtitle: string;
  status: 'LIVE' | 'UPCOMING';
  participants: Participant[];
  agenda: string[];
  actions: ActionItem[];
}

// Replace these demo rooms with real meeting signaling when a backend is added.
const INITIAL_ROOMS: Record<Workspace, Room[]> = {
  company: [
    {
      id: 'release-review',
      name: 'Release review',
      department: 'Engineering',
      subtitle: 'Engineering department',
      status: 'LIVE',
      participants: [
        { id: 'maya', name: 'Maya', role: 'Engineer', initials: 'M' },
        { id: 'ahnaf', name: 'Ahnaf', role: 'Manager', initials: 'A' },
        { id: 'rafi', name: 'Rafi', role: 'QA', initials: 'R', muted: true },
        { id: 'atlas', name: 'Atlas', role: 'AI coordinator', initials: 'X', isAgent: true },
      ],
      agenda: ['Review release scope and latest changes', 'Confirm action items and timeline'],
      actions: [
        { id: 'act1', title: 'Finalize release scope', owner: 'Maya', due: 'Jan 29' },
        { id: 'act2', title: 'Update release notes', owner: 'Rafi', due: 'Jan 30' },
      ],
    },
    {
      id: 'design-sync',
      name: 'Design sync',
      department: 'Design',
      subtitle: 'Design & Engineering',
      status: 'UPCOMING',
      participants: [
        { id: 'ahnaf', name: 'Ahnaf', role: 'Manager', initials: 'A' },
        { id: 'elena', name: 'Elena', role: 'Engineer', initials: 'E' },
        { id: 'atlas', name: 'Atlas', role: 'AI coordinator', initials: 'X', isAgent: true },
      ],
      agenda: ['Walk through light & dark mode contrast tokens', 'Review meeting room states'],
      actions: [
        { id: 'dact1', title: 'Verify keyboard focus rings', owner: 'Elena', due: 'Jan 30' },
      ],
    },
    {
      id: 'ops-weekly',
      name: 'Operations weekly',
      department: 'Operations',
      subtitle: 'Operations department',
      status: 'UPCOMING',
      participants: [
        { id: 'ahnaf', name: 'Ahnaf', role: 'Manager', initials: 'A' },
        { id: 'karan', name: 'Karan', role: 'QA', initials: 'K', muted: true },
      ],
      agenda: ['Review rollout checklist', 'Confirm support handoff'],
      actions: [
        { id: 'oact1', title: 'Confirm rollout window', owner: 'Ahnaf', due: 'Jan 31' },
      ],
    },
  ],
  personal: [
    {
      id: 'weekly-lyra',
      name: 'Weekly planning',
      department: 'Personal',
      subtitle: 'Private session with LYRA',
      status: 'LIVE',
      participants: [
        { id: 'ahnaf', name: 'Ahnaf', role: 'Owner', initials: 'A' },
        { id: 'lyra', name: 'LYRA', role: 'Personal AI assistant', initials: 'L', isAgent: true },
      ],
      agenda: ['Sort personal goals for the week', 'Keep work items separated from company space'],
      actions: [
        { id: 'pact1', title: 'Pick top 3 focus blocks', owner: 'Ahnaf', due: 'Today' },
      ],
    },
    {
      id: 'focus-block',
      name: 'Quiet focus block',
      department: 'Personal',
      subtitle: 'Solo timer session',
      status: 'UPCOMING',
      participants: [{ id: 'ahnaf', name: 'Ahnaf', role: 'Owner', initials: 'A' }],
      agenda: ['Uninterrupted reading and note cleanup'],
      actions: [],
    },
  ],
};

function MeetingRoomDemo({ workspace }: MeetingRoomProps) {
  const [roomsBySpace, setRoomsBySpace] = useState(INITIAL_ROOMS);
  const [activeIds, setActiveIds] = useState<Record<Workspace, string>>({
    company: 'release-review',
    personal: 'weekly-lyra',
  });
  const [micOn, setMicOn] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [leftCall, setLeftCall] = useState(false);
  const [aiListening, setAiListening] = useState(true);
  const [agendaOpen, setAgendaOpen] = useState(true);
  const [actionsOpen, setActionsOpen] = useState(true);
  const [notice, setNotice] = useState('');

  const rooms = roomsBySpace[workspace];
  const room = rooms.find((r) => r.id === activeIds[workspace]) ?? rooms[0];
  const upcomingCount = rooms.filter((r) => r.status === 'UPCOMING').length;
  const activeCount = rooms.filter((r) => r.status === 'LIVE').length;
  const checkedCount = room.actions.filter((a) => a.checked).length;

  function toggleAction(actionId: string) {
    setRoomsBySpace((prev) => ({
      ...prev,
      [workspace]: prev[workspace].map((r) =>
        r.id === room.id
          ? {
              ...r,
              actions: r.actions.map((a) =>
                a.id === actionId ? { ...a, checked: !a.checked } : a,
              ),
            }
          : r,
      ),
    }));
  }

  return (
    <div className="people-screen people-v1 people-meeting" data-screen="meeting-room">
      <aside className="people-side" aria-label="Meeting rooms list">
        <div>
          <h2 className="people-side-title">Meeting rooms</h2>
          <p className="people-side-sub">
            {workspace === 'company' ? 'Company operations' : 'Personal demo sessions'}
          </p>
        </div>

        <div>
          <button
            type="button"
            className="people-room-filter"
            onClick={() => {
              const firstUpcoming = rooms.find((r) => r.status === 'UPCOMING');
              if (firstUpcoming) {
                setActiveIds((prev) => ({ ...prev, [workspace]: firstUpcoming.id }));
                setLeftCall(false);
              }
            }}
          >
            <span className="people-room-filter-left">Upcoming</span>
            <span className="people-badge neutral">{upcomingCount}</span>
          </button>
          <button
            type="button"
            className="people-room-filter"
            onClick={() => {
              const firstLive = rooms.find((r) => r.status === 'LIVE');
              if (firstLive) {
                setActiveIds((prev) => ({ ...prev, [workspace]: firstLive.id }));
                setLeftCall(false);
              }
            }}
          >
            <span className="people-room-filter-left">Active</span>
            <span className="people-badge neutral">{activeCount}</span>
          </button>
        </div>

        <hr className="people-divider" />

        <div className="people-nav-list">
          {rooms.map((r) => (
            <button
              type="button"
              key={r.id}
              className={`people-room-item ${r.id === room.id ? 'active' : ''}`}
              onClick={() => {
                setActiveIds((prev) => ({ ...prev, [workspace]: r.id }));
                setLeftCall(false);
              }}
              aria-current={r.id === room.id ? 'true' : undefined}
            >
              {r.name}
            </button>
          ))}
        </div>

        <p className="people-demo-note" style={{ marginTop: 'auto' }}>
          Simulated meeting only · No real audio/video stream
        </p>
      </aside>

      <section className="people-main" aria-label={`Meeting room ${room.name}`}>
        <header className="people-meet-head">
          <div>
            <span className="people-badge blue dept">{room.department}</span>
            <div className="people-meet-title-row">
              <h1>{room.name}</h1>
              <span className={`people-badge ${room.status === 'LIVE' ? 'red' : 'neutral'}`}>
                {room.status === 'LIVE' && <span className="people-dot red" aria-hidden="true" />}
                {room.status}
              </span>
            </div>
            <p className="people-meet-sub">{room.subtitle}</p>
          </div>
          <div className="people-chat-actions">
            <span className="people-btn" aria-label={`${room.participants.length} participants`}>
              {room.participants.length}
            </span>
            <button
              type="button"
              className="people-btn icon-only"
              aria-label="Meeting information"
              onClick={() =>
                setNotice('This is a visual/demo meeting room. No microphones or cameras are captured.')
              }
            >
              i
            </button>
            <button
              type="button"
              className="people-btn icon-only"
              aria-label="More meeting options"
              onClick={() =>
                setNotice('Recording and external invites are disabled in this frontend-only demo.')
              }
            >
              •••
            </button>
          </div>
        </header>

        {notice && (
          <div className="people-demo-banner" role="status">
            <span>
              <strong>Demo:</strong> {notice}
            </span>
            <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}>
              ×
            </button>
          </div>
        )}

        {leftCall ? (
          <div className="people-left-state">
            <h2>You left {room.name}</h2>
            <p>This was a local demo call. No external meeting was affected.</p>
            <button type="button" className="people-btn primary" onClick={() => setLeftCall(false)}>
              Rejoin demo
            </button>
          </div>
        ) : (
          <>
            <div className="people-video-grid" role="list" aria-label="Participants">
              {room.participants.map((p) => {
                const isSelf = p.id === 'ahnaf';
                const effectiveMuted = isSelf ? !micOn : Boolean(p.muted);
                return (
                  <div
                    key={p.id}
                    role="listitem"
                    className={`people-tile ${p.isAgent ? 'agent-tile' : ''}`}
                  >
                    {p.isAgent ? (
                      <div className="people-tile-mark" aria-hidden="true">
                        {p.initials}
                      </div>
                    ) : (
                      <>
                        <div className="people-tile-avatar" aria-hidden="true">
                          {p.initials}
                        </div>
                        {isSelf && !cameraOn && (
                          <div className="people-tile-camera-off">Camera off (demo)</div>
                        )}
                      </>
                    )}
                    <div className="people-tile-footer">
                      <span className="people-tile-pill">
                        {p.name} <span>· {p.role}</span>
                      </span>
                      {p.isAgent ? (
                        <button
                          type="button"
                          className="people-tile-pill consent"
                          onClick={() => setAiListening((prev) => !prev)}
                          aria-pressed={aiListening}
                        >
                          {aiListening ? 'Listening with consent' : 'Paused (consent off)'}
                        </button>
                      ) : (
                        <span
                          className={`people-tile-mic ${effectiveMuted ? 'muted' : ''}`}
                          aria-label={effectiveMuted ? `${p.name} muted` : `${p.name} microphone on`}
                        >
                          {effectiveMuted ? 'Muted' : 'Mic on'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {chatOpen && (
              <div className="people-chat-drawer" role="region" aria-label="Meeting chat preview">
                <strong>In-call demo chat</strong>
                <p className="people-demo-note">
                  Chat messages here are simulated and not sent to any external service.
                </p>
              </div>
            )}

            <div className="people-controls-bar" role="toolbar" aria-label="Meeting controls">
              <button
                type="button"
                className="people-btn"
                aria-pressed={!micOn}
                onClick={() => {
                  setMicOn((prev) => !prev);
                  setNotice(micOn ? 'Microphone muted (demo state).' : 'Microphone unmuted (demo state).');
                }}
              >
                {micOn ? 'Microphone' : 'Mic muted'}
              </button>
              <button
                type="button"
                className="people-btn"
                aria-pressed={!cameraOn}
                onClick={() => {
                  setCameraOn((prev) => !prev);
                  setNotice(cameraOn ? 'Camera turned off (demo state).' : 'Camera turned on (demo state).');
                }}
              >
                {cameraOn ? 'Camera' : 'Camera off'}
              </button>
              <button
                type="button"
                className="people-btn"
                aria-pressed={sharing}
                onClick={() => {
                  setSharing((prev) => !prev);
                  setNotice(sharing ? 'Stopped demo screen share.' : 'Simulated screen share active.');
                }}
              >
                {sharing ? 'Stop sharing' : 'Share screen'}
              </button>
              <button
                type="button"
                className="people-btn"
                aria-expanded={chatOpen}
                onClick={() => setChatOpen((prev) => !prev)}
              >
                Chat
              </button>
              <button
                type="button"
                className="people-btn danger"
                onClick={() => setLeftCall(true)}
              >
                Leave
              </button>
            </div>
          </>
        )}
      </section>

      <aside className="people-inspector" aria-label="Meeting notes">
        <h2 className="people-side-title">Meeting notes</h2>

        <div>
          <button
            type="button"
            className="people-accordion-btn"
            aria-expanded={agendaOpen}
            onClick={() => setAgendaOpen((prev) => !prev)}
          >
            <span className="people-accordion-btn-left">Agenda</span>
            <span aria-hidden="true">{agendaOpen ? '⌄' : '›'}</span>
          </button>
          {agendaOpen && (
            <ul className="people-agenda-list">
              {room.agenda.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>

        <hr className="people-divider" />

        <div>
          <button
            type="button"
            className="people-accordion-btn"
            aria-expanded={actionsOpen}
            onClick={() => setActionsOpen((prev) => !prev)}
          >
            <span className="people-accordion-btn-left">Suggested actions</span>
            <span aria-hidden="true">{actionsOpen ? '⌄' : '›'}</span>
          </button>
          {actionsOpen && (
            <div className="people-status-list" style={{ marginTop: 8 }}>
              {room.actions.length > 0 ? (
                room.actions.map((action) => (
                  <label key={action.id} className="people-action-card">
                    <input
                      type="checkbox"
                      checked={Boolean(action.checked)}
                      onChange={() => toggleAction(action.id)}
                    />
                    <span>
                      <strong>{action.title}</strong>
                      <small>
                        Owner: {action.owner} · Due: {action.due}
                      </small>
                    </span>
                  </label>
                ))
              ) : (
                <div className="people-empty">No suggested actions for this session.</div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="people-btn primary full"
          onClick={() =>
            setNotice(
              checkedCount > 0
                ? `${checkedCount} selected action(s) queued for human review (demo only — no tasks created).`
                : 'Select one or more suggested actions to review locally.',
            )
          }
        >
          Review actions
        </button>
      </aside>
    </div>
  );
}

export default function MeetingRoom(props: MeetingRoomProps) {
  return isTauri()
    ? <MeetingRoomBackend workspace={props.workspace} workspaceId={props.workspaceId ?? null} />
    : <MeetingRoomDemo {...props} />;
}

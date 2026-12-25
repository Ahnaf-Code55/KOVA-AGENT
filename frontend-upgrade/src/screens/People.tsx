import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import PeopleBackend from './PeopleBackend';
import AiTeam from './AiTeam';
import './people.css';
import './people-v1.css';

export type Workspace = 'company' | 'personal';

export interface PeopleProps {
  workspace: Workspace;
  workspaceId?: string | null;
  mode?: 'people' | 'agents';
}

interface TaskCard {
  title: string;
  department: string;
  status: string;
}

interface ChatMessage {
  id: string;
  author: string;
  initials: string;
  self?: boolean;
  time: string;
  text: string;
  task?: TaskCard;
}

interface Conversation {
  id: string;
  group: string;
  name: string;
  initials: string;
  role: string;
  department: string;
  isGroup?: boolean;
  isAgent?: boolean;
  agentKind?: 'orchestrator' | 'personal-assistant';
  online?: boolean;
  memberCount?: number;
  preview: string;
  time: string;
  unread: number;
  reportsTo?: { name: string; role: string; initials: string };
  assignments: number;
  messages: ChatMessage[];
}

// Replace this demo dataset with backend/IPC messages and directory records.
const INITIAL_CONVERSATIONS: Record<Workspace, Conversation[]> = {
  company: [
    {
      id: 'maya',
      group: 'Recent conversations',
      name: 'Maya',
      initials: 'M',
      role: 'Senior Software Engineer',
      department: 'Engineering',
      online: true,
      preview: "Thanks! I'll update the scope and...",
      time: '10:49 AM',
      unread: 0,
      reportsTo: { name: 'Ahnaf', role: 'Engineering Manager', initials: 'A' },
      assignments: 3,
      messages: [
        {
          id: 'm1',
          author: 'Maya',
          initials: 'M',
          time: '10:14 AM',
          text: 'Hi Ahnaf, do you have a few minutes to review the release scope?',
        },
        {
          id: 'm2',
          author: 'Ahnaf',
          initials: 'A',
          self: true,
          time: '10:18 AM',
          text: 'Yes, let’s do that. Can you put together a proposed plan based on the latest changes and share it here for review?',
        },
        {
          id: 'm3',
          author: 'Maya',
          initials: 'M',
          time: '10:25 AM',
          text: "Sure! I've updated the scope, merged the changes, and added the open items. Here's the task for the review:",
          task: {
            title: 'Review release scope',
            department: 'Engineering',
            status: 'In review',
          },
        },
        {
          id: 'm4',
          author: 'Ahnaf',
          initials: 'A',
          self: true,
          time: '10:37 AM',
          text: "Looks good! I've gone through it — the scope and targets are aligned. I've added a few comments on the task for your review.",
        },
        {
          id: 'm5',
          author: 'Maya',
          initials: 'M',
          time: '10:49 AM',
          text: "Thanks! I'll update the scope and address the comments today, and move it to Ready for release.",
        },
      ],
    },
    {
      id: 'product-team',
      group: 'Recent conversations',
      name: 'Product team',
      initials: 'PT',
      role: 'Product · 8 members',
      department: 'Product',
      isGroup: true,
      memberCount: 8,
      preview: 'Karan: The updated designs are ready...',
      time: '10:32 AM',
      unread: 3,
      assignments: 5,
      messages: [
        {
          id: 'pt1',
          author: 'Karan',
          initials: 'K',
          time: '10:32 AM',
          text: 'The updated designs are ready for engineering review before the afternoon sync.',
        },
      ],
    },
    {
      id: 'rafi',
      group: 'Recent conversations',
      name: 'Rafi',
      initials: 'R',
      role: 'Software Engineer',
      department: 'Engineering',
      online: true,
      preview: 'Can you review the API changes?',
      time: '9:58 AM',
      unread: 1,
      reportsTo: { name: 'Ahnaf', role: 'Engineering Manager', initials: 'A' },
      assignments: 2,
      messages: [
        {
          id: 'r1',
          author: 'Rafi',
          initials: 'R',
          time: '9:58 AM',
          text: 'Can you review the API changes before we finalize the release notes?',
        },
      ],
    },
    {
      id: 'elena',
      group: 'Recent conversations',
      name: 'Elena',
      initials: 'E',
      role: 'Software Engineer',
      department: 'Engineering',
      preview: 'Release notes look good!',
      time: '9:24 AM',
      unread: 0,
      reportsTo: { name: 'Ahnaf', role: 'Engineering Manager', initials: 'A' },
      assignments: 2,
      messages: [
        {
          id: 'e1',
          author: 'Elena',
          initials: 'E',
          time: '9:24 AM',
          text: 'Release notes look good! Ready to coordinate rollout.',
        },
      ],
    },
    {
      id: 'karan',
      group: 'Recent conversations',
      name: 'Karan',
      initials: 'K',
      role: 'QA Engineer',
      department: 'QA',
      online: true,
      preview: "I've completed the test run for v2.4.",
      time: '9:17 AM',
      unread: 0,
      reportsTo: { name: 'Ahnaf', role: 'Engineering Manager', initials: 'A' },
      assignments: 4,
      messages: [
        {
          id: 'k1',
          author: 'Karan',
          initials: 'K',
          time: '9:17 AM',
          text: "I've completed the test run for v2.4. Regression suite is flagged in review.",
        },
      ],
    },
    {
      id: 'atlas-team',
      group: 'Engineering',
      name: 'Atlas team',
      initials: 'X',
      role: 'Engineering · 5 members',
      department: 'Engineering',
      isGroup: true,
      isAgent: true,
      agentKind: 'orchestrator',
      memberCount: 5,
      preview: 'Ahnaf: Please align on the final plan.',
      time: 'Yesterday',
      unread: 2,
      assignments: 4,
      messages: [
        {
          id: 'at1',
          author: 'Atlas',
          initials: 'X',
          time: 'Yesterday',
          text: 'Engineering orchestrator standing by. No external accounts or repos are connected in this demo.',
        },
        {
          id: 'at2',
          author: 'Ahnaf',
          initials: 'A',
          self: true,
          time: 'Yesterday',
          text: 'Please align on the final plan for v2.4.',
        },
      ],
    },
    {
      id: 'design-eng',
      group: 'Engineering',
      name: 'Design + Engineering',
      initials: 'DE',
      role: 'Engineering · 12 members',
      department: 'Engineering',
      isGroup: true,
      memberCount: 12,
      preview: 'Maya: Sharing the latest review notes...',
      time: 'Yesterday',
      unread: 0,
      assignments: 3,
      messages: [
        {
          id: 'de1',
          author: 'Maya',
          initials: 'M',
          time: 'Yesterday',
          text: 'Sharing the latest review notes for the shared desktop interface.',
        },
      ],
    },
  ],
  personal: [
    {
      id: 'lyra',
      group: 'Recent conversations',
      name: 'LYRA',
      initials: 'L',
      role: 'Personal AI assistant',
      department: 'Personal',
      isAgent: true,
      agentKind: 'personal-assistant',
      online: true,
      preview: 'Your daily notes are ready to organize.',
      time: '10:15 AM',
      unread: 0,
      assignments: 2,
      messages: [
        {
          id: 'l1',
          author: 'LYRA',
          initials: 'L',
          time: '10:15 AM',
          text: 'Good morning. I am your personal AI assistant (distinct from any company orchestrator). Demo messages stay local only.',
        },
      ],
    },
    {
      id: 'personal-notes',
      group: 'Recent conversations',
      name: 'Personal notes',
      initials: 'PN',
      role: 'Private scratchpad',
      department: 'Personal',
      isGroup: true,
      memberCount: 1,
      preview: 'Draft checklist for the weekend...',
      time: 'Yesterday',
      unread: 1,
      assignments: 1,
      messages: [
        {
          id: 'pn1',
          author: 'Ahnaf',
          initials: 'A',
          self: true,
          time: 'Yesterday',
          text: 'Draft checklist for reading and personal errands. Company conversations stay isolated.',
        },
      ],
    },
    {
      id: 'focus-reminders',
      group: 'Draft channels',
      name: 'Focus reminders',
      initials: 'FR',
      role: 'Local reminders',
      department: 'Personal',
      isGroup: true,
      memberCount: 1,
      preview: 'No external alerts connected.',
      time: 'Mon',
      unread: 0,
      assignments: 0,
      messages: [
        {
          id: 'fr1',
          author: 'LYRA',
          initials: 'L',
          time: 'Mon',
          text: 'No external calendars, email, or WhatsApp accounts are connected in this demo.',
        },
      ],
    },
  ],
};

function formatNow(): string {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function PeopleDemo({ workspace, mode = 'people' }: PeopleProps) {
  const [data, setData] = useState(INITIAL_CONVERSATIONS);
  const [activeIds, setActiveIds] = useState<Record<Workspace, string>>({
    company: 'maya',
    personal: 'lyra',
  });
  const [tab, setTab] = useState<'recent' | 'directory'>('recent');
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState<Record<Workspace, string>>({ company: '', personal: '' });
  const draft = drafts[workspace];
  const setDraft = (value: string | ((previous: string) => string)) => setDrafts((previous) => ({ ...previous, [workspace]: typeof value === 'function' ? value(previous[workspace]) : value }));
  const [notice, setNotice] = useState('');
  const profileHeadingRef = useRef<HTMLHeadingElement>(null);
  const [profileId, setProfileId] = useState<string | null>(null);

  const list = data[workspace].filter(item => !!item.isAgent === (mode === 'agents'));
  const activeId = activeIds[workspace];
  const active = list.find((c) => c.id === activeId) ?? list[0];
  const profileOpen = !!active && profileId === workspace + ':' + active.id;
  useEffect(() => { if (profileOpen) profileHeadingRef.current?.focus(); }, [profileOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.role.toLowerCase().includes(q) ||
        c.department.toLowerCase().includes(q) ||
        c.preview.toLowerCase().includes(q),
    );
  }, [list, query]);

  const groups = useMemo(() => {
    const map = new Map<string, Conversation[]>();
    for (const item of filtered) {
      const bucket = map.get(item.group) ?? [];
      bucket.push(item);
      map.set(item.group, bucket);
    }
    return Array.from(map.entries());
  }, [filtered]);

  function selectConversation(id: string) {
    setProfileId(null);
    setActiveIds((prev) => ({ ...prev, [workspace]: id }));
    setData((prev) => ({
      ...prev,
      [workspace]: prev[workspace].map((c) => (c.id === id ? { ...c, unread: 0 } : c)),
    }));
  }

  function sendMessage(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !active) return;
    const now = formatNow();
    setData((prev) => ({
      ...prev,
      [workspace]: prev[workspace].map((c) =>
        c.id === active.id
          ? {
              ...c,
              preview: `You: ${text}`,
              time: now,
              messages: [
                ...c.messages,
                {
                  id: `local-${Date.now()}`,
                  author: 'Ahnaf',
                  initials: 'A',
                  self: true,
                  time: now,
                  text,
                },
              ],
            }
          : c,
      ),
    }));
    setDraft('');
  }

  if (!active) return <main className="kova-diagnostics"><p>No {mode === 'agents' ? 'agent' : 'people'} conversations yet.</p></main>;

  const directoryItems =
    tab === 'directory' ? filtered.filter((c) => !c.isGroup || c.isAgent) : filtered;

  return (
    <div className={`people-screen people-v1 people-people ${profileOpen ? 'profile-open' : ''}`} data-screen="people">
      <aside className="people-side" aria-label="Conversations and contacts">
        <div>
          <h2 className="people-side-title">{mode === 'agents' ? 'Agent conversations' : 'People & messages'}</h2>
          <p className="people-side-sub">
            {mode === 'agents' ? 'AI agent conversations' : workspace === 'company'
              ? 'Company conversations and contacts'
              : 'Personal contacts & drafts'}
          </p>
        </div>

        <div className="people-tabs" role="tablist" aria-label="Contact list view">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'recent'}
            className={`people-tab ${tab === 'recent' ? 'active' : ''}`}
            onClick={() => setTab('recent')}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            Recent
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'directory'}
            className={`people-tab ${tab === 'directory' ? 'active' : ''}`}
            onClick={() => setTab('directory')}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
            </svg>
            {mode === 'agents' ? 'Agents' : 'Connected'}
          </button>
        </div>

        <label className="people-search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === 'agents' ? 'Search agents…' : 'Search people, teams, or messages...'}
            aria-label={mode === 'agents' ? 'Search agents' : 'Search people, teams, or messages'}
          />
        </label>

        <div className="people-conv-list" role="list">
          {tab === 'recent' ? (
            groups.length > 0 ? (
              groups.map(([groupName, items]) => (
                <div key={groupName}>
                  <div className="people-section-label">{groupName}</div>
                  {items.map((c) => (
                    <button
                      type="button"
                      key={c.id}
                      className={`people-conv-item ${active?.id === c.id ? 'active' : ''}`}
                      onClick={() => selectConversation(c.id)}
                      aria-current={active?.id === c.id ? 'true' : undefined}
                    >
                      <span
                        className={`people-avatar ${c.isAgent ? 'agent' : c.isGroup ? 'group' : ''}`}
                        aria-hidden="true"
                      >
                        {c.initials}
                        {c.online && !c.isGroup && <span className="people-avatar-dot" />}
                      </span>
                      <span className="people-conv-body">
                        <span className="people-conv-top">
                          <span className="people-conv-name">
                            {c.name}
                            {!c.isGroup && (
                              <span className="people-conv-role"> · {c.department}</span>
                            )}
                          </span>
                          <span className="people-conv-time">{c.time}</span>
                        </span>
                        <span className="people-conv-bottom">
                          <span className="people-conv-preview">{c.preview}</span>
                          {c.unread > 0 && (
                            <span className="people-unread" aria-label={`${c.unread} unread`}>
                              {c.unread}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ))
            ) : (
              <div className="people-empty">No matching conversations.</div>
            )
          ) : directoryItems.length > 0 ? (
            directoryItems.map((c) => (
              <button
                type="button"
                key={c.id}
                className={`people-conv-item ${active?.id === c.id ? 'active' : ''}`}
                onClick={() => selectConversation(c.id)}
              >
                <span className={`people-avatar ${c.isAgent ? 'agent' : ''}`} aria-hidden="true">
                  {c.initials}
                  {c.online && <span className="people-avatar-dot" />}
                </span>
                <span className="people-conv-body">
                  <span className="people-conv-top">
                    <span className="people-conv-name">{c.name}</span>
                    {c.isAgent && (
                      <span className="people-badge blue">
                        {c.agentKind === 'personal-assistant' ? 'Personal AI' : 'Orchestrator'}
                      </span>
                    )}
                  </span>
                  <span className="people-conv-bottom">
                    <span className="people-conv-preview">{c.role}</span>
                  </span>
                </span>
              </button>
            ))
          ) : (
            <div className="people-empty">No matching contacts.</div>
          )}
        </div>
      </aside>

      <section className="people-chat-main" aria-label={`Conversation with ${active.name}`}>
        <header className="people-chat-head">
          <div className="people-chat-identity">
            <span
              className={`people-avatar ${active.isAgent ? 'agent' : active.isGroup ? 'group' : ''}`}
              aria-hidden="true"
            >
              {active.initials}
            </span>
            <div>
              <h2>{active.name}</h2>
              <div className="people-chat-meta">
                <span>{active.role}</span>
                {active.online && (
                  <>
                    <span className="people-dot" aria-hidden="true" />
                    <span>Online</span>
                  </>
                )}
                {active.isAgent && (
                  <span className="people-badge blue">
                    {active.agentKind === 'personal-assistant' ? 'Personal AI' : 'AI Orchestrator'}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="people-chat-actions">
            <button
              type="button"
              className="people-btn"
              onClick={() =>
                setNotice('Voice calling is a visual demo only — no external call is placed.')
              }
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
              </svg>
              Call
            </button>
            <button
              type="button"
              className="people-btn primary"
              aria-expanded={profileOpen}
              onClick={() => {
                setProfileId(profileOpen ? null : workspace + ':' + active.id);
              }}
            >
              View profile
            </button>
            <button
              type="button"
              className="people-btn icon-only"
              aria-label="More conversation options"
              onClick={() =>
                setNotice('More conversation options are not connected in this local demo.')
              }
            >
              •••
            </button>
          </div>
        </header>

        <div className="people-thread" role="log" aria-live="polite">
          <div className="people-day-pill">Today</div>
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
          {active.messages.map((msg) => (
            <div key={msg.id} className={`people-msg ${msg.self ? 'self' : ''}`}>
              {!msg.self && (
                <span
                  className={`people-avatar sm ${active.isAgent && msg.author === active.name ? 'agent' : ''}`}
                  aria-hidden="true"
                >
                  {msg.initials}
                </span>
              )}
              <div className="people-msg-col">
                <div className="people-bubble">
                  {msg.text}
                  {msg.task && (
                    <div className="people-task-embed">
                      <div className="people-task-embed-left">
                        <span className="people-task-icon" aria-hidden="true">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <path d="M14 2v6h6" />
                          </svg>
                        </span>
                        <div>
                          <div className="people-task-embed-title">{msg.task.title}</div>
                          <div className="people-task-embed-meta">
                            <span>{msg.task.department}</span>
                            <span>·</span>
                            <span className="people-badge blue">{msg.task.status}</span>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="people-btn icon-only"
                        aria-label={`Open task ${msg.task.title}`}
                        onClick={() =>
                          setNotice(`Task "${msg.task!.title}" is demo data. Open Tasks to inspect it.`)
                        }
                      >
                        ↗
                      </button>
                    </div>
                  )}
                </div>
                <span className="people-msg-time">
                  {msg.time}
                  {msg.self && <span aria-label="Stored locally"> ✓✓</span>}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="people-composer-wrap">
          <form className="people-composer" onSubmit={sendMessage}>
            <button
              type="button"
              className="people-btn icon-only"
              aria-label="Attach file"
              onClick={() =>
                setNotice('File attachments are unavailable in this frontend-only demo.')
              }
            >
              ＋
            </button>
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`Message ${active.name}...`}
              aria-label={`Message ${active.name}`}
            />
            <button
              type="button"
              className="people-btn icon-only"
              aria-label="Insert checkmark emoji"
              onClick={() => setDraft((prev) => `${prev}${prev ? ' ' : ''}👍`)}
            >
              ☺
            </button>
            <button
              type="submit"
              className="people-btn primary icon-only"
              aria-label="Send local demo message"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m22 2-7 20-4-9-9-4Z" />
                <path d="M22 2 11 13" />
              </svg>
            </button>
          </form>
          <p className="people-demo-note">
            Demo messages only · Stored in memory · No external services or accounts connected
          </p>
        </div>
      </section>

      {profileOpen && <aside className="people-inspector" aria-label="Profile details">
        <button className="profile-close" onClick={() => setProfileId(null)} aria-label="Close profile details">×</button>
        <div>
          <h2 className="people-side-title" ref={profileHeadingRef} tabIndex={-1}>
            {active.isAgent
              ? 'Agent profile'
              : active.isGroup
                ? 'Team details'
                : 'Employee profile'}
          </h2>
          <p className="people-side-sub">
            {workspace === 'company'
              ? 'Internal employee and work context'
              : 'Private local workspace context'}
          </p>
        </div>

        <div className="people-profile-card">
          <span
            className={`people-avatar lg ${active.isAgent ? 'agent' : active.isGroup ? 'group' : ''}`}
            aria-hidden="true"
          >
            {active.initials}
          </span>
          <div>
            <h3>{active.name}</h3>
            <p>{active.role}</p>
            <span className="people-badge neutral">{active.department}</span>
          </div>
        </div>

        <hr className="people-divider" />

        <div>
          {active.reportsTo && (
            <div className="people-info-row">
              <span className="people-info-label">Reports to</span>
              <span className="people-info-value">
                <span className="people-avatar sm" aria-hidden="true">
                  {active.reportsTo.initials}
                </span>
                <span>
                  {active.reportsTo.name}
                  <small>{active.reportsTo.role}</small>
                </span>
              </span>
            </div>
          )}
          <div className="people-info-row">
            <span className="people-info-label">Current assignments</span>
            <span className="people-badge neutral">{active.assignments}</span>
          </div>
          <div className="people-info-row">
            <span className="people-info-label">
              {workspace === 'company' ? 'Department' : 'Space'}
            </span>
            <span className="people-info-value">{active.department}</span>
          </div>
          {active.isAgent && (
            <div className="people-info-row">
              <span className="people-info-label">Role type</span>
              <span className="people-badge blue">
                {active.agentKind === 'personal-assistant'
                  ? 'Personal AI assistant'
                  : 'Orchestrator'}
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          className="people-btn primary full"
          onClick={() =>
            setNotice(
              workspace === 'company'
                ? `Showing ${active.department} team context (local demo only).`
                : 'Personal workspace contains only your private demo items.',
            )
          }
        >
          View team
        </button>
      </aside>}
    </div>
  );
}

export default function People(props: PeopleProps) {
  if (isTauri() && props.mode === 'agents') return <AiTeam workspace={props.workspace} workspaceId={props.workspaceId} conversationsOnly />;
  return isTauri() ? <PeopleBackend workspace={props.workspace} workspaceId={props.workspaceId ?? null} /> : <PeopleDemo {...props} />;
}

export function demoGroupMembers(workspace: Workspace) {
  return INITIAL_CONVERSATIONS[workspace].filter(person => !person.isGroup && !person.isAgent).map(person => ({
    id: person.id, name: person.name, kind: person.isAgent ? 'agent' as const : 'person' as const,
  }));
}

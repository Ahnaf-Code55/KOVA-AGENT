import React, { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import OverviewBackend from './OverviewBackend';
import './people.css';

export type Workspace = 'company' | 'personal';

export interface EmployeeOverviewProps {
  workspace: Workspace;
  workspaceId?: string | null;
}

interface PriorityTask {
  id: string;
  title: string;
  department: string;
  assignee: string;
  initials: string;
  status: 'In progress' | 'Planned' | 'In review';
  due: string;
  releaseNote: string;
  atRisk?: boolean;
  done?: boolean;
}

interface ActivityItem {
  id: string;
  time: string;
  actor: string;
  initials: string;
  isAi?: boolean;
  text: string;
  action: string;
}

interface MeetingItem {
  id: string;
  time: string;
  title: string;
  meta: string;
  participants: number;
}

interface StatusMember {
  id: string;
  name: string;
  role: string;
  initials: string;
  status: 'Online' | 'In a meeting' | 'Working';
  isAi?: boolean;
}

const NAV_ITEMS = ['Overview', 'My tasks', 'My agents', 'Messages', 'Approvals', 'Saved'] as const;

// Replace these demo records with backend/IPC queries during integration.
const INITIAL_TASKS: Record<Workspace, PriorityTask[]> = {
  company: [
    {
      id: 't1',
      title: 'Review release scope v2.4',
      department: 'Engineering',
      assignee: 'Ahnaf',
      initials: 'A',
      status: 'In progress',
      due: 'Today',
      releaseNote: 'v2.4 · On track',
    },
    {
      id: 't2',
      title: 'Validate API changes',
      department: 'Platform',
      assignee: 'Maya',
      initials: 'M',
      status: 'In progress',
      due: 'Jan 29',
      releaseNote: 'v2.4 · On track',
    },
    {
      id: 't3',
      title: 'Finalize release notes',
      department: 'Product',
      assignee: 'Rafi',
      initials: 'R',
      status: 'Planned',
      due: 'Jan 30',
      releaseNote: 'v2.4 · In plan',
    },
    {
      id: 't4',
      title: 'Run regression tests',
      department: 'QA',
      assignee: 'Karan',
      initials: 'K',
      status: 'In review',
      due: 'Jan 30',
      releaseNote: 'v2.4 · At risk',
      atRisk: true,
    },
    {
      id: 't5',
      title: 'Coordinate release rollout',
      department: 'Operations',
      assignee: 'Elena',
      initials: 'E',
      status: 'Planned',
      due: 'Jan 31',
      releaseNote: 'v2.4 · In plan',
    },
  ],
  personal: [
    {
      id: 'p1',
      title: 'Organize weekly reading list',
      department: 'Personal',
      assignee: 'Ahnaf',
      initials: 'A',
      status: 'In progress',
      due: 'Today',
      releaseNote: 'Private · On track',
    },
    {
      id: 'p2',
      title: 'Draft personal goals with LYRA',
      department: 'Personal',
      assignee: 'LYRA',
      initials: 'L',
      status: 'Planned',
      due: 'Jan 30',
      releaseNote: 'Private · In plan',
    },
    {
      id: 'p3',
      title: 'Archive completed notes',
      department: 'Personal',
      assignee: 'Ahnaf',
      initials: 'A',
      status: 'In review',
      due: 'Jan 31',
      releaseNote: 'Private · Ready',
    },
  ],
};

const ACTIVITY: Record<Workspace, ActivityItem[]> = {
  company: [
    {
      id: 'a1',
      time: '10:22 AM',
      actor: 'Atlas (AI)',
      initials: 'AI',
      isAi: true,
      text: 'Prepared an updated release plan for v2.4 with latest scope changes.',
      action: 'View plan',
    },
    {
      id: 'a2',
      time: '10:18 AM',
      actor: 'Ahnaf',
      initials: 'A',
      text: 'Updated the release scope and asked for team review in #release-planning.',
      action: 'Open',
    },
    {
      id: 'a3',
      time: '10:14 AM',
      actor: 'Maya',
      initials: 'M',
      text: 'Shared validation results for the API changes. No blockers found.',
      action: 'View results',
    },
    {
      id: 'a4',
      time: '9:56 AM',
      actor: 'CodeOps (AI)',
      initials: 'AI',
      isAi: true,
      text: 'Completed a test run for v2.4 (94% passed) and flagged 2 issues.',
      action: 'View report',
    },
    {
      id: 'a5',
      time: '9:40 AM',
      actor: 'Rafi',
      initials: 'R',
      text: 'Updated release notes draft with the latest changes.',
      action: 'Open',
    },
  ],
  personal: [
    {
      id: 'pa1',
      time: '10:15 AM',
      actor: 'LYRA (AI)',
      initials: 'AI',
      isAi: true,
      text: 'Summarized your personal notes locally. Company records are excluded.',
      action: 'View notes',
    },
    {
      id: 'pa2',
      time: '9:30 AM',
      actor: 'Ahnaf',
      initials: 'A',
      text: 'Updated weekly reading priorities in personal workspace.',
      action: 'Open',
    },
  ],
};

const MEETINGS: Record<Workspace, MeetingItem[]> = {
  company: [
    {
      id: 'm1',
      time: '11:00 AM\n- 11:30 AM',
      title: 'Engineering sync',
      meta: 'Engineering · Weekly',
      participants: 8,
    },
    {
      id: 'm2',
      time: '4:00 PM\n- 4:30 PM',
      title: 'Release v2.4 review',
      meta: 'Engineering, Product',
      participants: 6,
    },
  ],
  personal: [
    {
      id: 'pm1',
      time: '2:00 PM\n- 2:20 PM',
      title: 'Weekly planning with LYRA',
      meta: 'Personal · Demo session',
      participants: 2,
    },
  ],
};

const TEAM_STATUS: Record<Workspace, StatusMember[]> = {
  company: [
    { id: 's1', name: 'Ahnaf', role: 'Engineering Manager', initials: 'A', status: 'Online' },
    { id: 's2', name: 'Maya', role: 'Senior Software Engineer', initials: 'M', status: 'Online' },
    { id: 's3', name: 'Rafi', role: 'Software Engineer', initials: 'R', status: 'Online' },
    { id: 's4', name: 'Elena', role: 'Software Engineer', initials: 'E', status: 'In a meeting' },
    { id: 's5', name: 'Karan', role: 'QA Engineer', initials: 'K', status: 'Online' },
  ],
  personal: [{ id: 'ps1', name: 'Ahnaf', role: 'Personal owner', initials: 'A', status: 'Online' }],
};

const AGENT_STATUS: Record<Workspace, StatusMember[]> = {
  company: [
    { id: 'ag1', name: 'Atlas', role: 'Engineering orchestrator', initials: 'X', status: 'Working', isAi: true },
    { id: 'ag2', name: 'CodeOps', role: 'Build, test and CI agent', initials: 'X', status: 'Working', isAi: true },
    { id: 'ag3', name: 'TestPilot', role: 'Quality and test agent', initials: 'X', status: 'Working', isAi: true },
  ],
  personal: [
    { id: 'pag1', name: 'LYRA', role: 'Personal AI assistant', initials: 'L', status: 'Working', isAi: true },
  ],
};

function EmployeeOverviewDemo({ workspace }: EmployeeOverviewProps) {
  const [tasksBySpace, setTasksBySpace] = useState(INITIAL_TASKS);
  const [activeNav, setActiveNav] = useState<string>('Overview');
  const [showDoneOnly, setShowDoneOnly] = useState(false);
  const [notice, setNotice] = useState('');

  const tasks = tasksBySpace[workspace];
  const openCount = tasks.filter((t) => !t.done).length;
  const visibleTasks = showDoneOnly ? tasks.filter((t) => t.done) : tasks;

  function toggleTask(id: string) {
    setTasksBySpace((prev) => ({
      ...prev,
      [workspace]: prev[workspace].map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
    }));
  }

  return (
    <div className="people-screen people-overview" data-screen="employee-overview">
      <aside className="people-side" aria-label="Personal workspace navigation">
        <div>
          <h2 className="people-side-title">My workspace</h2>
          <p className="people-side-sub">
            {workspace === 'company' ? 'OQVIAN employee' : 'Private personal space'}
          </p>
        </div>

        <nav className="people-nav-list" aria-label="Overview sections">
          {NAV_ITEMS.map((item) => (
            <button
              type="button"
              key={item}
              className={`people-nav-item ${activeNav === item ? 'active' : ''}`}
              onClick={() => {
                setActiveNav(item);
                if (item !== 'Overview') {
                  setNotice(`${item} preview is shown inside Overview in this local demo.`);
                }
              }}
              aria-current={activeNav === item ? 'page' : undefined}
            >
              {item}
            </button>
          ))}
        </nav>

        <p className="people-demo-note" style={{ marginTop: 'auto' }}>
          Demo data · Local only · No company sync
        </p>
      </aside>

      <section className="people-main" aria-label="Employee overview">
        <header className="people-overview-head">
          <div>
            <h1>Good morning, Ahnaf</h1>
            <p>
              {workspace === 'company'
                ? 'Engineering manager · OQVIAN'
                : 'Personal workspace · Private local demo'}
            </p>
          </div>
          <div className="people-overview-head-right">
            <span>Tue, Jan 28, 2025</span>
            <button
              type="button"
              className="people-btn primary"
              onClick={() => {
                setShowDoneOnly(false);
                setNotice('Showing your current demo assignments.');
              }}
            >
              My assignments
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

        <div className="people-kpi-bar" role="region" aria-label="Summary metrics">
          <div className="people-kpi-cell">
            <div>
              <div className="people-kpi-label">My tasks</div>
              <div className="people-kpi-value">{workspace === 'company' ? openCount + 1 : openCount}</div>
            </div>
          </div>
          <div className="people-kpi-cell">
            <div>
              <div className="people-kpi-label">Approvals</div>
              <div className="people-kpi-value">{workspace === 'company' ? 2 : 0}</div>
            </div>
          </div>
          <div className="people-kpi-cell">
            <div>
              <div className="people-kpi-label">
                {workspace === 'company' ? 'Active agents' : 'Personal AI'}
              </div>
              <div className="people-kpi-value">{AGENT_STATUS[workspace].length}</div>
            </div>
          </div>
          <div className="people-kpi-cell">
            <div>
              <div className="people-kpi-label">Meetings today</div>
              <div className="people-kpi-value">{MEETINGS[workspace].length}</div>
            </div>
          </div>
        </div>

        <div>
          <div className="people-block-head">
            <div>
              <h2 className="people-block-title">Priority work</h2>
              <p className="people-block-sub" style={{ marginLeft: 0 }}>
                {workspace === 'company'
                  ? 'Key work for this release and near-term delivery'
                  : 'Private priorities in your personal workspace'}
              </p>
            </div>
            <button
              type="button"
              className="people-btn"
              onClick={() => setShowDoneOnly((prev) => !prev)}
            >
              {showDoneOnly ? 'Show all tasks' : 'View completed'}
            </button>
          </div>

          <div className="people-table-wrap" style={{ marginTop: 12 }}>
            <table className="people-table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>{workspace === 'company' ? 'Department' : 'Space'}</th>
                  <th>Assignee</th>
                  <th>Status</th>
                  <th>Due</th>
                  <th>Release planning</th>
                </tr>
              </thead>
              <tbody>
                {visibleTasks.length > 0 ? (
                  visibleTasks.map((task) => (
                    <tr key={task.id}>
                      <td>
                        <label className="people-task-cell">
                          <input
                            type="checkbox"
                            checked={Boolean(task.done)}
                            onChange={() => toggleTask(task.id)}
                          />
                          <span className={task.done ? 'people-task-done' : ''}>{task.title}</span>
                        </label>
                      </td>
                      <td>{task.department}</td>
                      <td>
                        <span className="people-assignee-cell">
                          <span className="people-avatar sm" aria-hidden="true">
                            {task.initials}
                          </span>
                          {task.assignee}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`people-badge ${
                            task.status === 'In review' ? 'amber' : 'blue'
                          }`}
                        >
                          {task.status}
                        </span>
                      </td>
                      <td>{task.due}</td>
                      <td>
                        {task.atRisk ? (
                          <span className="people-badge amber">{task.releaseNote}</span>
                        ) : (
                          task.releaseNote
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="people-empty">
                      No completed demo tasks yet. Check a box above to mark one done.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div>
          <div className="people-block-head">
            <div>
              <h2 className="people-block-title">Recent activity</h2>
              <p className="people-block-sub" style={{ marginLeft: 0 }}>
                Latest updates from your team, agents, and work
              </p>
            </div>
            <button
              type="button"
              className="people-btn"
              onClick={() => setNotice('Full activity history is mock data in this demo.')}
            >
              All activity
            </button>
          </div>

          <div className="people-activity" style={{ marginTop: 8 }}>
            {ACTIVITY[workspace].map((item) => (
              <div key={item.id} className="people-activity-row">
                <span className="people-activity-time">{item.time}</span>
                <span
                  className={`people-avatar sm ${item.isAi ? 'agent-soft' : ''}`}
                  aria-hidden="true"
                >
                  {item.initials}
                </span>
                <span className="people-activity-text">
                  <strong>{item.actor}</strong> {item.text}
                </span>
                <button
                  type="button"
                  className="people-link-btn"
                  onClick={() =>
                    setNotice(`"${item.action}" is a local demo link (no backend connected).`)
                  }
                >
                  {item.action}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      <aside className="people-inspector" aria-label="Meetings and team status">
        <div>
          <h2 className="people-side-title">Today&apos;s meetings</h2>
          <p className="people-side-sub">Your scheduled meetings for today</p>
        </div>

        <div className="people-status-list">
          {MEETINGS[workspace].map((meet) => (
            <div key={meet.id} className="people-meet-card">
              <div className="people-meet-time" style={{ whiteSpace: 'pre-line' }}>
                {meet.time}
              </div>
              <div className="people-meet-info">
                <strong>{meet.title}</strong>
                <small>{meet.meta}</small>
                <small>{meet.participants} participants</small>
              </div>
              <button
                type="button"
                className="people-btn primary"
                onClick={() =>
                  setNotice(`Joined "${meet.title}" in visual demo mode only. Open Meetings tab for controls.`)
                }
              >
                Join
              </button>
            </div>
          ))}
        </div>

        <hr className="people-divider" />

        <div>
          <h2 className="people-side-title">Team status</h2>
          <p className="people-side-sub">
            {workspace === 'company'
              ? 'Engineering team and active AI agents'
              : 'Your personal AI assistant'}
          </p>
        </div>

        <div className="people-status-list">
          {TEAM_STATUS[workspace].map((member) => (
            <div key={member.id} className="people-status-row">
              <div className="people-status-person">
                <span className="people-avatar sm" aria-hidden="true">
                  {member.initials}
                </span>
                <div>
                  <strong>{member.name}</strong>
                  <small>{member.role}</small>
                </div>
              </div>
              <span className="people-status-label">
                <span
                  className={`people-dot ${member.status === 'In a meeting' ? 'amber' : ''}`}
                  aria-hidden="true"
                />
                {member.status}
              </span>
            </div>
          ))}
        </div>

        <hr className="people-divider" />

        <div className="people-status-list">
          {AGENT_STATUS[workspace].map((agent) => (
            <div key={agent.id} className="people-status-row">
              <div className="people-status-person">
                <span className="people-avatar sm agent" aria-hidden="true">
                  {agent.initials}
                </span>
                <div>
                  <strong>
                    {agent.name} <span className="people-badge blue">AI</span>
                  </strong>
                  <small>{agent.role}</small>
                </div>
              </div>
              <span className="people-status-label">
                <span className="people-dot" aria-hidden="true" />
                {agent.status}
              </span>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

export default function EmployeeOverview(props: EmployeeOverviewProps) {
  return isTauri()
    ? <OverviewBackend workspace={props.workspace} workspaceId={props.workspaceId ?? null} />
    : <EmployeeOverviewDemo {...props} />;
}

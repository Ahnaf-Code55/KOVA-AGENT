import React, { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import OverviewBackend from './OverviewBackend';
import { Icon } from './work-icons';
import type { WorkIconName } from './work-icons';
import { formatOverviewDate } from '../overview';
import './overview.css';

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

const NAV_ICONS: Record<(typeof NAV_ITEMS)[number], WorkIconName> = {
  Overview: 'home',
  'My tasks': 'check-square',
  'My agents': 'sparkle',
  Messages: 'message',
  Approvals: 'shield',
  Saved: 'flag',
};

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

function statusPillClass(status: PriorityTask['status']): string {
  if (status === 'In progress') return 'ov-pill ov-pill--info';
  if (status === 'In review') return 'ov-pill ov-pill--warn';
  return 'ov-pill ov-pill--neutral';
}

function EmployeeOverviewDemo({ workspace }: EmployeeOverviewProps) {
  const [tasksBySpace, setTasksBySpace] = useState(INITIAL_TASKS);
  const [activeNav, setActiveNav] = useState<string>('Overview');
  const [showDoneOnly, setShowDoneOnly] = useState(false);
  const [notice, setNotice] = useState('');

  const tasks = tasksBySpace[workspace];
  const openCount = tasks.filter((t) => !t.done).length;
  const doneCount = tasks.length - openCount;
  const visibleTasks = showDoneOnly ? tasks.filter((t) => t.done) : tasks;
  const team = TEAM_STATUS[workspace];
  const agents = AGENT_STATUS[workspace];

  function toggleTask(id: string) {
    setTasksBySpace((prev) => ({
      ...prev,
      [workspace]: prev[workspace].map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
    }));
  }

  return (
    <div className="ov-screen" data-screen="employee-overview">
      <aside className="ov-side" aria-label="Personal workspace navigation">
        <div className="ov-side-head">
          <span className="ov-eyebrow">Workspace</span>
          <h2>My workspace</h2>
          <p>{workspace === 'company' ? 'OQVIAN employee' : 'Private personal space'}</p>
        </div>

        <nav className="ov-nav" aria-label="Overview sections">
          {NAV_ITEMS.map((item) => (
            <button
              type="button"
              key={item}
              className={`ov-nav-item ${activeNav === item ? 'active' : ''}`}
              onClick={() => {
                setActiveNav(item);
                if (item !== 'Overview') {
                  setNotice(`${item} preview is shown inside Overview in this local demo.`);
                }
              }}
              aria-current={activeNav === item ? 'page' : undefined}
            >
              <Icon name={NAV_ICONS[item]} size={16} />
              <span>{item}</span>
            </button>
          ))}
        </nav>

        <p className="ov-side-foot">
          <span className="ov-dot" aria-hidden="true" />
          Demo data · Local only · No company sync
        </p>
      </aside>

      <section className="ov-main" aria-label="Employee overview">
        <header className="ov-head">
          <div>
            <span className="ov-eyebrow">{workspace === 'company' ? 'Company workspace' : 'Personal workspace'}</span>
            <h1>Good morning, Ahnaf</h1>
            <p>
              {workspace === 'company'
                ? 'Engineering manager · OQVIAN'
                : 'Personal workspace · Private local demo'}
            </p>
          </div>
          <div className="ov-head-actions">
            <span className="ov-date">
              <Icon name="calendar" size={15} />
              {formatOverviewDate()}
            </span>
            <button
              type="button"
              className="ov-btn ov-btn--primary"
              onClick={() => {
                setShowDoneOnly(false);
                setNotice('Showing your current demo assignments.');
              }}
            >
              <Icon name="check-square" size={15} />
              My assignments
            </button>
          </div>
        </header>

        {notice && (
          <div className="ov-banner" role="status">
            <span>
              <strong>Demo:</strong> {notice}
            </span>
            <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}

        <div className="ov-kpis" role="region" aria-label="Summary metrics">
          <div className="ov-kpi">
            <span className="ov-kpi-icon" aria-hidden="true"><Icon name="check-square" size={17} /></span>
            <div>
              <span className="ov-kpi-label">My tasks</span>
              <strong className="ov-kpi-value">{workspace === 'company' ? openCount + 1 : openCount}</strong>
              <small>Open assignments</small>
            </div>
          </div>
          <div className="ov-kpi">
            <span className="ov-kpi-icon" aria-hidden="true"><Icon name="shield" size={17} /></span>
            <div>
              <span className="ov-kpi-label">Approvals</span>
              <strong className="ov-kpi-value">{workspace === 'company' ? 2 : 0}</strong>
              <small>Awaiting review</small>
            </div>
          </div>
          <div className="ov-kpi">
            <span className="ov-kpi-icon" aria-hidden="true"><Icon name="sparkle" size={17} /></span>
            <div>
              <span className="ov-kpi-label">{workspace === 'company' ? 'Active agents' : 'Personal AI'}</span>
              <strong className="ov-kpi-value">{agents.length}</strong>
              <small>Working in this workspace</small>
            </div>
          </div>
          <div className="ov-kpi">
            <span className="ov-kpi-icon" aria-hidden="true"><Icon name="calendar" size={17} /></span>
            <div>
              <span className="ov-kpi-label">Meetings today</span>
              <strong className="ov-kpi-value">{MEETINGS[workspace].length}</strong>
              <small>On your calendar</small>
            </div>
          </div>
        </div>

        <section className="ov-panel" aria-labelledby="ov-priority-title">
          <div className="ov-panel-head">
            <div>
              <h2 className="ov-panel-title" id="ov-priority-title">
                <Icon name="flag" size={17} />
                Priority work
              </h2>
              <p className="ov-panel-sub">
                {workspace === 'company'
                  ? 'Key work for this release and near-term delivery'
                  : 'Private priorities in your personal workspace'}
              </p>
            </div>
            <div className="ov-head-actions">
              <span className="ov-chip">{doneCount} done · {openCount} open</span>
              <button
                type="button"
                className="ov-btn ov-btn--sm"
                onClick={() => setShowDoneOnly((prev) => !prev)}
              >
                {showDoneOnly ? 'Show all tasks' : 'View completed'}
              </button>
            </div>
          </div>

          <div className="ov-table-wrap">
            <table className="ov-table">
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
                        <label className="ov-task-cell">
                          <input
                            type="checkbox"
                            checked={Boolean(task.done)}
                            onChange={() => toggleTask(task.id)}
                          />
                          <span className={task.done ? 'ov-task-done' : ''}>{task.title}</span>
                        </label>
                      </td>
                      <td>{task.department}</td>
                      <td>
                        <span className="ov-assignee">
                          <span className="ov-avatar" aria-hidden="true">{task.initials}</span>
                          {task.assignee}
                        </span>
                      </td>
                      <td><span className={statusPillClass(task.status)}>{task.status}</span></td>
                      <td className="ov-num">{task.due}</td>
                      <td>
                        {task.atRisk ? (
                          <span className="ov-pill ov-pill--warn">{task.releaseNote}</span>
                        ) : (
                          <span className="ov-muted">{task.releaseNote}</span>
                        )}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="ov-table-empty">
                      No completed demo tasks yet. Check a box above to mark one done.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ov-panel" aria-labelledby="ov-activity-title">
          <div className="ov-panel-head">
            <div>
              <h2 className="ov-panel-title" id="ov-activity-title">
                <Icon name="activity" size={17} />
                Recent activity
              </h2>
              <p className="ov-panel-sub">Latest updates from your team, agents, and work</p>
            </div>
            <button
              type="button"
              className="ov-btn ov-btn--sm"
              onClick={() => setNotice('Full activity history is mock data in this demo.')}
            >
              All activity
            </button>
          </div>

          <div className="ov-activity">
            {ACTIVITY[workspace].map((item) => (
              <div key={item.id} className="ov-activity-row">
                <span className="ov-activity-time">{item.time}</span>
                <span
                  className={`ov-avatar ${item.isAi ? 'ov-avatar--agent' : ''}`}
                  aria-hidden="true"
                >
                  {item.initials}
                </span>
                <span className="ov-activity-body">
                  <strong>{item.actor}</strong> {item.text}
                </span>
                <span className="ov-activity-action">
                  <button
                    type="button"
                    className="ov-link-btn"
                    onClick={() =>
                      setNotice(`"${item.action}" is a local demo link (no backend connected).`)
                    }
                  >
                    {item.action}
                  </button>
                </span>
              </div>
            ))}
          </div>
        </section>
      </section>

      <aside className="ov-inspector" aria-label="Meetings and team status">
        <section className="ov-panel" aria-labelledby="ov-meetings-title">
          <div className="ov-panel-head">
            <div>
              <h2 className="ov-panel-title" id="ov-meetings-title">
                <Icon name="calendar" size={17} />
                Today&apos;s meetings
              </h2>
              <p className="ov-panel-sub">Your scheduled meetings for today</p>
            </div>
            <span className="ov-chip">{MEETINGS[workspace].length}</span>
          </div>

          <div className="ov-list">
            {MEETINGS[workspace].map((meet) => (
              <div key={meet.id} className="ov-meet-card">
                <div className="ov-meet-info">
                  <span className="ov-meet-time" style={{ whiteSpace: 'pre-line' }}>{meet.time}</span>
                  <strong>{meet.title}</strong>
                  <small>{meet.meta}</small>
                  <small>{meet.participants} participants</small>
                </div>
                <button
                  type="button"
                  className="ov-btn ov-btn--primary ov-btn--sm"
                  onClick={() =>
                    setNotice(`Joined "${meet.title}" in visual demo mode only. Open Meetings tab for controls.`)
                  }
                >
                  Join
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="ov-panel" aria-labelledby="ov-team-title">
          <div className="ov-panel-head">
            <div>
              <h2 className="ov-panel-title" id="ov-team-title">
                <Icon name="users" size={17} />
                Team status
              </h2>
              <p className="ov-panel-sub">
                {workspace === 'company'
                  ? 'Engineering team and active AI agents'
                  : 'Your personal AI assistant'}
              </p>
            </div>
          </div>

          <div className="ov-list">
            {team.map((member) => (
              <div key={member.id} className="ov-person-row">
                <div className="ov-person">
                  <span className="ov-avatar" aria-hidden="true">{member.initials}</span>
                  <div>
                    <strong>{member.name}</strong>
                    <small>{member.role}</small>
                  </div>
                </div>
                <span className="ov-presence">
                  <span
                    className={`ov-dot ${member.status === 'In a meeting' ? 'ov-dot--warn' : 'ov-dot--ok'}`}
                    aria-hidden="true"
                  />
                  {member.status}
                </span>
              </div>
            ))}
          </div>

          <span className="ov-eyebrow">AI agents · {agents.length}</span>
          <div className="ov-list">
            {agents.map((agent) => (
              <div key={agent.id} className="ov-person-row">
                <div className="ov-person">
                  <span className="ov-avatar ov-avatar--agent" aria-hidden="true">{agent.initials}</span>
                  <div>
                    <strong>
                      {agent.name} <span className="ov-pill ov-pill--neutral">AI</span>
                    </strong>
                    <small>{agent.role}</small>
                  </div>
                </div>
                <span className="ov-presence">
                  <span className="ov-dot ov-dot--ok" aria-hidden="true" />
                  {agent.status}
                </span>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}

export default function EmployeeOverview(props: EmployeeOverviewProps) {
  return isTauri()
    ? <OverviewBackend workspace={props.workspace} workspaceId={props.workspaceId ?? null} />
    : <EmployeeOverviewDemo {...props} />;
}

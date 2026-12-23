import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  channelLabel,
  isPersonRecord,
  personInitials,
} from '../comms';
import type { PersonRecord } from '../comms';
import { formatUsdCost } from '../formatUsdCost';
import {
  formatMeetingTime,
  isMeetingRecord,
  meetingStatusLabel,
  sortMeetings,
} from '../meetings';
import type { MeetingRecord } from '../meetings';
import {
  formatOverviewTime,
  isUsageRecord,
  isUsageSummary,
  sortUsageRecords,
  usageRecordTokens,
} from '../overview';
import type { UsageRecord, UsageSummary } from '../overview';
import { createRequestGate } from '../governorEvals';
import './people.css';

type Workspace = 'company' | 'personal';

type OverviewData = {
  people: PersonRecord[];
  meetings: MeetingRecord[];
  summary: UsageSummary;
  records: UsageRecord[];
};

const number = new Intl.NumberFormat();
const RECENT_USAGE_LIMIT = 50;

/** Tauri-backed Overview screen. Browser preview uses the demo screen. */
export default function OverviewBackend({
  workspace,
  workspaceId,
}: {
  workspace: Workspace;
  workspaceId: string | null;
}) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const loadGate = useRef(createRequestGate());

  useEffect(() => {
    if (!workspaceId) {
      setData(null);
      setLoading(false);
      setError('');
      return;
    }
    const gate = loadGate.current;
    const token = gate.next();
    setData(null);
    setLoading(true);
    setError('');
    Promise.all([
      invoke<unknown>('people_list', { workspaceId }),
      invoke<unknown>('meetings_list', { workspaceId }),
      invoke<unknown>('usage_summary', { workspaceId }),
      invoke<unknown>('usage_list', { workspaceId, limit: RECENT_USAGE_LIMIT }),
    ]).then(([peopleRaw, meetingsRaw, summaryRaw, recordsRaw]) => {
      if (!gate.isCurrent(token)) return;
      if (!Array.isArray(peopleRaw) || !Array.isArray(meetingsRaw) || !Array.isArray(recordsRaw)) {
        throw new Error('The backend returned malformed overview data.');
      }
      if (!isUsageSummary(summaryRaw) || summaryRaw.workspaceId !== workspaceId) {
        throw new Error('The backend returned a malformed usage summary.');
      }
      const people = peopleRaw
        .filter(isPersonRecord)
        .filter((person) => person.workspaceId === workspaceId)
        .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
      const meetings = sortMeetings(
        meetingsRaw
          .filter(isMeetingRecord)
          .filter((meeting) => meeting.workspaceId === workspaceId),
      );
      const records = sortUsageRecords(
        recordsRaw
          .filter(isUsageRecord)
          .filter((record) => record.workspaceId === workspaceId),
      ).slice(0, RECENT_USAGE_LIMIT);
      setData({ people, meetings, summary: summaryRaw, records });
    }).catch((reason) => {
      if (!gate.isCurrent(token)) return;
      setData(null);
      setError(String(reason));
    }).finally(() => {
      if (gate.isCurrent(token)) setLoading(false);
    });
    return () => { gate.invalidate(); };
  }, [workspaceId, revision]);

  function refresh() {
    setRevision((value) => value + 1);
  }

  if (!workspaceId) {
    return <main className="kova-diagnostics">
      <p role="status">Connect a workspace in Workspace settings to load the overview.</p>
    </main>;
  }

  return <div className="people-screen people-overview" data-screen="employee-overview">
    <aside className="people-side" aria-label="Overview summary">
      <div>
        <h2 className="people-side-title">Overview</h2>
        <p className="people-side-sub">
          {workspace === 'company' ? 'Company workspace' : 'Personal workspace'} · {workspaceId}
        </p>
      </div>

      <div className="people-status-list">
        <div className="people-status-row">
          <div className="people-status-person">
            <div><strong>Contacts</strong><small>People directory</small></div>
          </div>
          <span className="people-badge neutral">{data?.people.length ?? 0}</span>
        </div>
        <div className="people-status-row">
          <div className="people-status-person">
            <div><strong>Meetings</strong><small>Saved sessions</small></div>
          </div>
          <span className="people-badge neutral">{data?.meetings.length ?? 0}</span>
        </div>
        <div className="people-status-row">
          <div className="people-status-person">
            <div><strong>Usage turns</strong><small>Recorded turns</small></div>
          </div>
          <span className="people-badge neutral">{number.format(data?.summary.turns ?? 0)}</span>
        </div>
      </div>

      <button type="button" className="people-btn" onClick={refresh} disabled={loading}>
        {loading ? 'Refreshing…' : 'Refresh overview'}
      </button>

      <p className="people-demo-note" style={{ marginTop: 'auto' }}>
        Workspace-scoped Rust backend · live records
      </p>
    </aside>

    <section className="people-main" aria-label="Workspace overview">
      <header className="people-overview-head">
        <div>
          <h1>Workspace overview</h1>
          <p>
            {workspace === 'company'
              ? 'Company records, usage and coordination data'
              : 'Private personal workspace records'}
          </p>
        </div>
        <div className="people-overview-head-right">
          <span>{workspaceId}</span>
          <button type="button" className="people-btn primary" onClick={refresh} disabled={loading}>
            Refresh
          </button>
        </div>
      </header>

      {error ? <p className="people-empty" role="alert">Could not load the overview. {error}</p>
        : data === null ? <p className="people-empty" role="status">Loading overview…</p>
        : <>
          <div className="people-kpi-bar" role="region" aria-label="Summary metrics">
            <div className="people-kpi-cell">
              <div>
                <div className="people-kpi-label">Contacts</div>
                <div className="people-kpi-value">{number.format(data.people.length)}</div>
              </div>
            </div>
            <div className="people-kpi-cell">
              <div>
                <div className="people-kpi-label">Meetings</div>
                <div className="people-kpi-value">{number.format(data.meetings.length)}</div>
              </div>
            </div>
            <div className="people-kpi-cell">
              <div>
                <div className="people-kpi-label">Usage turns</div>
                <div className="people-kpi-value">{number.format(data.summary.turns)}</div>
              </div>
            </div>
            <div className="people-kpi-cell">
              <div>
                <div className="people-kpi-label">Recorded cost</div>
                <div className="people-kpi-value">{formatUsdCost(data.summary.totalCostUsd)}</div>
              </div>
            </div>
          </div>

          <div className="people-meeting-panel">
            <div className="people-block-head">
              <div>
                <h2 className="people-block-title">Usage summary</h2>
                <p className="people-block-sub" style={{ marginLeft: 0 }}>
                  Workspace-scoped tokens, cache and cost from `usage_summary`
                </p>
              </div>
            </div>
            <div className="people-info-row">
              <span className="people-info-label">Total tokens</span>
              <span className="people-info-value">{number.format(data.summary.totalTokens)}</span>
            </div>
            <div className="people-info-row">
              <span className="people-info-label">Cache hit</span>
              <span className="people-info-value">{data.summary.cacheHitPct.toFixed(1)}%</span>
            </div>
            <div className="people-info-row">
              <span className="people-info-label">Input / output</span>
              <span className="people-info-value">
                {number.format(data.summary.inputTokens)} / {number.format(data.summary.outputTokens)}
              </span>
            </div>
            <div className="people-info-row">
              <span className="people-info-label">Cache reads</span>
              <span className="people-info-value">{number.format(data.summary.cacheReadTokens)}</span>
            </div>
          </div>

          <div>
            <div className="people-block-head">
              <div>
                <h2 className="people-block-title">Recent usage</h2>
                <p className="people-block-sub" style={{ marginLeft: 0 }}>
                  Latest recorded agent turns in this workspace
                </p>
              </div>
            </div>

            <div className="people-table-wrap" style={{ marginTop: 12 }}>
              <table className="people-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Agent</th>
                    <th>Model</th>
                    <th>Task</th>
                    <th>Tokens</th>
                    <th>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {data.records.length > 0 ? data.records.map((record) => <tr key={record.id}>
                    <td>{formatOverviewTime(record.createdAt)}</td>
                    <td>{record.agentId}</td>
                    <td>{record.model}</td>
                    <td>{record.taskId || '—'}</td>
                    <td>{number.format(usageRecordTokens(record))}</td>
                    <td>{formatUsdCost(record.costUsd)}</td>
                  </tr>) : <tr>
                    <td colSpan={6} className="people-empty">
                      No usage recorded in this workspace yet. Import a JSONL log from Diagnostics.
                    </td>
                  </tr>}
                </tbody>
              </table>
            </div>
          </div>
        </>}
    </section>

    <aside className="people-inspector" aria-label="Meetings and people">
      <div>
        <h2 className="people-side-title">Meetings</h2>
        <p className="people-side-sub">Saved meetings in this workspace</p>
      </div>
      <div className="people-status-list">
        {data === null ? <p className="people-empty">Unavailable while loading.</p>
          : data.meetings.length === 0 ? <p className="people-empty">No meetings scheduled yet. Create one in Meetings.</p>
          : data.meetings.slice(0, 5).map((meeting) => <div className="people-meet-card" key={meeting.id}>
            <div className="people-meet-info">
              <strong>{meeting.title}</strong>
              <small>{meetingStatusLabel(meeting.status)} · {meeting.participants.length} participants</small>
              <small>{formatMeetingTime(meeting.createdAt)}</small>
            </div>
          </div>)}
      </div>

      <hr className="people-divider" />

      <div>
        <h2 className="people-side-title">People</h2>
        <p className="people-side-sub">Contacts saved in this workspace</p>
      </div>
      <div className="people-status-list">
        {data === null ? <p className="people-empty">Unavailable while loading.</p>
          : data.people.length === 0 ? <p className="people-empty">No contacts yet. Add one in People.</p>
          : data.people.slice(0, 8).map((person) => <div className="people-status-row" key={person.id}>
            <div className="people-status-person">
              <span className="people-avatar sm" aria-hidden="true">{personInitials(person.name)}</span>
              <div>
                <strong>{person.name}</strong>
                <small>{person.role || person.email || person.id}</small>
              </div>
            </div>
            <span className="people-badge neutral">{channelLabel(person.channel)}</span>
          </div>)}
      </div>
    </aside>
  </div>;
}

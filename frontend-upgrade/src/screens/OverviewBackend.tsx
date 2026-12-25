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
  formatOverviewDate,
  formatOverviewTime,
  isUsageRecord,
  isUsageSummary,
  sortUsageRecords,
  usageBreakdown,
  usageRecordTokens,
} from '../overview';
import type { UsageRecord, UsageSummary } from '../overview';
import { createRequestGate } from '../governorEvals';
import { Icon } from './work-icons';
import './overview.css';

type Workspace = 'company' | 'personal';

type OverviewData = {
  people: PersonRecord[];
  meetings: MeetingRecord[];
  summary: UsageSummary;
  records: UsageRecord[];
};

const number = new Intl.NumberFormat();
const RECENT_USAGE_LIMIT = 50;

function meetingTone(status: string): string {
  if (status === 'live') return 'ov-pill ov-pill--success';
  if (status === 'scheduled') return 'ov-pill ov-pill--info';
  return 'ov-pill ov-pill--neutral';
}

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

  const summary = data?.summary;
  const breakdown = summary ? usageBreakdown(summary.byAgent) : [];
  const cacheHitWidth = summary ? Math.max(0, Math.min(100, summary.cacheHitPct)) : 0;

  return <div className="ov-screen" data-screen="employee-overview">
    <aside className="ov-side" aria-label="Overview summary">
      <div className="ov-side-head">
        <span className="ov-eyebrow">Live overview</span>
        <h2>Overview</h2>
        <p>
          {workspace === 'company' ? 'Company workspace' : 'Personal workspace'} · {workspaceId}
        </p>
      </div>

      <div className="ov-side-stats">
        <div className="ov-stat-row">
          <div><span>Contacts</span><small>People directory</small></div>
          <strong>{data ? number.format(data.people.length) : '—'}</strong>
        </div>
        <div className="ov-stat-row">
          <div><span>Meetings</span><small>Saved sessions</small></div>
          <strong>{data ? number.format(data.meetings.length) : '—'}</strong>
        </div>
        <div className="ov-stat-row">
          <div><span>Usage turns</span><small>Recorded turns</small></div>
          <strong>{data ? number.format(data.summary.turns) : '—'}</strong>
        </div>
      </div>

      <button type="button" className="ov-btn ov-btn--block" onClick={refresh} disabled={loading}>
        <Icon name="activity" size={15} />
        {loading ? 'Refreshing…' : 'Refresh overview'}
      </button>

      <p className="ov-side-foot">
        <span className="ov-dot ov-dot--ok" aria-hidden="true" />
        Workspace-scoped Rust backend · live records
      </p>
    </aside>

    <section className="ov-main" aria-label="Workspace overview">
      <header className="ov-head">
        <div>
          <span className="ov-eyebrow">
            {workspace === 'company' ? 'Company workspace' : 'Personal workspace'}
          </span>
          <h1>Workspace overview</h1>
          <p>
            {workspace === 'company'
              ? 'Company records, usage and coordination data'
              : 'Private personal workspace records'}
          </p>
        </div>
        <div className="ov-head-actions">
          <span className="ov-date">
            <Icon name="calendar" size={15} />
            {formatOverviewDate()}
          </span>
          <span className="ov-chip">{workspaceId}</span>
          <button type="button" className="ov-btn ov-btn--primary" onClick={refresh} disabled={loading}>
            <Icon name="activity" size={15} />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      {error ? (
        <div className="ov-state ov-state--error" role="alert">
          <span className="ov-state-icon" aria-hidden="true"><Icon name="shield" size={20} /></span>
          <div>
            <strong>Could not load the overview</strong>
            <p>{error}</p>
          </div>
          <button type="button" className="ov-btn ov-btn--primary" onClick={refresh} disabled={loading}>
            <Icon name="activity" size={15} />
            Retry overview
          </button>
        </div>
      ) : data === null ? (
        <div className="ov-dashboard">
          <p className="ov-sr-only" role="status">Loading overview…</p>
          <div className="ov-kpis" aria-hidden="true">
            <span className="ov-skeleton ov-skeleton--kpi" />
            <span className="ov-skeleton ov-skeleton--kpi" />
            <span className="ov-skeleton ov-skeleton--kpi" />
            <span className="ov-skeleton ov-skeleton--kpi" />
          </div>
          <div className="ov-panel" aria-hidden="true">
            <div className="ov-skeleton-group">
              <span className="ov-skeleton ov-skeleton--line ov-w-40" />
              <span className="ov-skeleton ov-skeleton--block" />
              <span className="ov-skeleton ov-skeleton--line ov-w-80" />
            </div>
          </div>
          <div className="ov-panel" aria-hidden="true">
            <div className="ov-skeleton-group">
              <span className="ov-skeleton ov-skeleton--line ov-w-40" />
              <span className="ov-skeleton ov-skeleton--row" />
              <span className="ov-skeleton ov-skeleton--row" />
              <span className="ov-skeleton ov-skeleton--row" />
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="ov-kpis" role="region" aria-label="Summary metrics">
            <div className="ov-kpi">
              <span className="ov-kpi-icon" aria-hidden="true"><Icon name="users" size={17} /></span>
              <div>
                <span className="ov-kpi-label">Contacts</span>
                <strong className="ov-kpi-value">{number.format(data.people.length)}</strong>
                <small>People in this workspace</small>
              </div>
            </div>
            <div className="ov-kpi">
              <span className="ov-kpi-icon" aria-hidden="true"><Icon name="calendar" size={17} /></span>
              <div>
                <span className="ov-kpi-label">Meetings</span>
                <strong className="ov-kpi-value">{number.format(data.meetings.length)}</strong>
                <small>Saved sessions</small>
              </div>
            </div>
            <div className="ov-kpi">
              <span className="ov-kpi-icon" aria-hidden="true"><Icon name="activity" size={17} /></span>
              <div>
                <span className="ov-kpi-label">Usage turns</span>
                <strong className="ov-kpi-value">{number.format(data.summary.turns)}</strong>
                <small>{number.format(data.summary.totalTokens)} tokens recorded</small>
              </div>
            </div>
            <div className="ov-kpi">
              <span className="ov-kpi-icon" aria-hidden="true"><Icon name="wallet" size={17} /></span>
              <div>
                <span className="ov-kpi-label">Recorded cost</span>
                <strong className="ov-kpi-value">{formatUsdCost(data.summary.totalCostUsd)}</strong>
                <small>Workspace usage total</small>
              </div>
            </div>
          </div>

          <section className="ov-panel" aria-labelledby="ov-usage-summary-title">
            <div className="ov-panel-head">
              <div>
                <h2 className="ov-panel-title" id="ov-usage-summary-title">
                  <Icon name="database" size={17} />
                  Usage summary
                </h2>
                <p className="ov-panel-sub">
                  Workspace-scoped tokens, cache and cost from <code>usage_summary</code>
                </p>
              </div>
              <span className="ov-chip">Live backend</span>
            </div>

            <div className="ov-usage-grid">
              <div className="ov-usage-main">
                <div className="ov-usage-row">
                  <span>Total tokens</span>
                  <strong>{number.format(data.summary.totalTokens)}</strong>
                </div>
                <div className="ov-usage-row">
                  <span>Input / output</span>
                  <strong>
                    {number.format(data.summary.inputTokens)} / {number.format(data.summary.outputTokens)}
                  </strong>
                </div>
                <div className="ov-usage-row">
                  <span>Cache reads</span>
                  <strong>{number.format(data.summary.cacheReadTokens)}</strong>
                </div>
                <div className="ov-meter-row">
                  <span>Cache hit rate</span>
                  <span className="ov-meter" aria-hidden="true">
                    <span style={{ width: `${cacheHitWidth}%` }} />
                  </span>
                  <strong>{data.summary.cacheHitPct.toFixed(1)}%</strong>
                </div>
                {data.summary.estimatedCacheSavingsUsd !== undefined && (
                  <div className="ov-usage-row">
                    <span>Cache savings</span>
                    <strong>{formatUsdCost(data.summary.estimatedCacheSavingsUsd)}</strong>
                  </div>
                )}
              </div>

              <div className="ov-usage-agents">
                <h3>Usage by agent</h3>
                {breakdown.length ? breakdown.map((row) => (
                  <div className="ov-agent-usage" key={row.key}>
                    <div>
                      <strong>{row.key}</strong>
                      <small>{number.format(row.turns)} {row.turns === 1 ? 'turn' : 'turns'} · {formatUsdCost(row.costUsd)}</small>
                    </div>
                    <span>{row.sharePct.toFixed(1)}%</span>
                    <span className="ov-meter" aria-hidden="true">
                      <span style={{ width: `${Math.min(100, Math.max(0, row.sharePct))}%` }} />
                    </span>
                  </div>
                )) : <p className="ov-muted">No agent usage recorded yet.</p>}
              </div>
            </div>
          </section>

          <section className="ov-panel" aria-labelledby="ov-recent-usage-title">
            <div className="ov-panel-head">
              <div>
                <h2 className="ov-panel-title" id="ov-recent-usage-title">
                  <Icon name="list" size={17} />
                  Recent usage
                </h2>
                <p className="ov-panel-sub">Latest recorded agent turns in this workspace</p>
              </div>
              <span className="ov-chip">{data.records.length} shown</span>
            </div>

            <div className="ov-table-wrap">
              <table className="ov-table">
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
                  {data.records.length > 0 ? data.records.map((record) => (
                    <tr key={record.id}>
                      <td className="ov-num">{formatOverviewTime(record.createdAt)}</td>
                      <td>
                        <span className="ov-agent-cell">
                          <span className="ov-avatar ov-avatar--agent" aria-hidden="true">
                            {personInitials(record.agentId)}
                          </span>
                          {record.agentId}
                        </span>
                      </td>
                      <td><span className="ov-code-chip">{record.model}</span></td>
                      <td>{record.taskId || '—'}</td>
                      <td className="ov-num">{number.format(usageRecordTokens(record))}</td>
                      <td className="ov-num">{formatUsdCost(record.costUsd)}</td>
                    </tr>
                  )) : (
                    <tr>
                      <td colSpan={6} className="ov-table-empty">
                        No usage recorded in this workspace yet. Import a JSONL log from Diagnostics.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </section>

    <aside className="ov-inspector" aria-label="Meetings and people">
      <section className="ov-panel" aria-labelledby="ov-live-meetings-title">
        <div className="ov-panel-head">
          <div>
            <h2 className="ov-panel-title" id="ov-live-meetings-title">
              <Icon name="calendar" size={17} />
              Meetings
            </h2>
            <p className="ov-panel-sub">Saved meetings in this workspace</p>
          </div>
          {data && <span className="ov-chip">{data.meetings.length}</span>}
        </div>
        <div className="ov-list">
          {data === null ? (
            error ? <p className="ov-empty-note">Unavailable until the overview loads.</p>
              : <div className="ov-skeleton-group" aria-hidden="true">
                <span className="ov-skeleton ov-skeleton--card" />
                <span className="ov-skeleton ov-skeleton--card" />
              </div>
          ) : data.meetings.length === 0 ? (
            <p className="ov-empty-note">No meetings scheduled yet. Create one in Meetings.</p>
          ) : data.meetings.slice(0, 5).map((meeting) => (
            <div className="ov-meet-card" key={meeting.id}>
              <div className="ov-meet-info">
                <strong>{meeting.title}</strong>
                <small>{meeting.participants.length} participants · {formatMeetingTime(meeting.createdAt)}</small>
              </div>
              <span className={meetingTone(meeting.status)}>{meetingStatusLabel(meeting.status)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="ov-panel" aria-labelledby="ov-live-people-title">
        <div className="ov-panel-head">
          <div>
            <h2 className="ov-panel-title" id="ov-live-people-title">
              <Icon name="users" size={17} />
              People
            </h2>
            <p className="ov-panel-sub">Contacts saved in this workspace</p>
          </div>
          {data && <span className="ov-chip">{data.people.length}</span>}
        </div>
        <div className="ov-list">
          {data === null ? (
            error ? <p className="ov-empty-note">Unavailable until the overview loads.</p>
              : <div className="ov-skeleton-group" aria-hidden="true">
                <span className="ov-skeleton ov-skeleton--card" />
                <span className="ov-skeleton ov-skeleton--card" />
              </div>
          ) : data.people.length === 0 ? (
            <p className="ov-empty-note">No contacts yet. Add one in People.</p>
          ) : data.people.slice(0, 8).map((person) => (
            <div className="ov-person-row" key={person.id}>
              <div className="ov-person">
                <span className="ov-avatar" aria-hidden="true">{personInitials(person.name)}</span>
                <div>
                  <strong>{person.name}</strong>
                  <small>{person.role || person.email || person.id}</small>
                </div>
              </div>
              <span className="ov-pill ov-pill--neutral">{channelLabel(person.channel)}</span>
            </div>
          ))}
        </div>
      </section>
    </aside>
  </div>;
}

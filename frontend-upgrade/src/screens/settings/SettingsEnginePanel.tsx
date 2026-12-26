import { useCallback, useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { EmptyState, LoadingSkeleton } from '../../UiStates';

type SessionSummary = {
  id: string;
  workspaceId: string;
  title: string;
  repoCwd: string;
  providerId: string;
  model: string;
  headSeq: number;
  forkedFromSessionId: string | null;
  forkedFromSeq: number | null;
  createdAtMs: number;
  updatedAtMs: number;
};

type SessionEvent = {
  sessionId: string;
  seq: number;
  parentSeq: number | null;
  eventType: string;
  payloadJson: string;
  prevHash: string;
  entryHash: string;
  createdAtMs: number;
};

type ChainVerification = {
  sessionId: string;
  ok: boolean;
  checked: number;
  brokenAtSeq: number | null;
};

type MemoryEntry = {
  id: string;
  workspaceId: string;
  scopeTag: string;
  title: string;
  content: string;
  salience: number;
  accessCount: number;
  createdAtMs: number;
  updatedAtMs: number;
};

function errorText(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  const s = String(reason ?? '').trim();
  return s || 'Request failed';
}

export function EngineSessionsMemoryPanel({ activeWorkspaceId }: { activeWorkspaceId: string | null }) {
  const available = isTauri();
  const workspaceId = activeWorkspaceId?.trim() || 'company';

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(available);
  const [sessionsError, setSessionsError] = useState('');
  const [verifyMap, setVerifyMap] = useState<Record<string, ChainVerification>>({});
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);

  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memoriesLoading, setMemoriesLoading] = useState(available);
  const [memoryError, setMemoryError] = useState('');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');
  const [memTag, setMemTag] = useState('general');
  const [notice, setNotice] = useState('');

  const loadSessions = useCallback(async () => {
    if (!available) return;
    setSessionsLoading(true);
    setSessionsError('');
    try {
      const list = await invoke<SessionSummary[]>('engine_session_list', { workspaceId });
      setSessions(Array.isArray(list) ? list : []);
    } catch (reason) {
      setSessionsError(errorText(reason));
    } finally {
      setSessionsLoading(false);
    }
  }, [available, workspaceId]);

  const loadMemories = useCallback(async (q: string) => {
    if (!available) return;
    setMemoriesLoading(true);
    setMemoryError('');
    try {
      const list = await invoke<MemoryEntry[]>('engine_memory_search', {
        workspaceId,
        query: q,
        limit: 20,
      });
      setMemories(Array.isArray(list) ? list : []);
    } catch (reason) {
      setMemoryError(errorText(reason));
    } finally {
      setMemoriesLoading(false);
    }
  }, [available, workspaceId]);

  useEffect(() => {
    if (!available) {
      setSessionsLoading(false);
      setMemoriesLoading(false);
      return;
    }
    void loadSessions();
    void loadMemories('');
  }, [available, loadSessions, loadMemories]);

  async function verifySession(sessionId: string) {
    setSessionsError('');
    try {
      const res = await invoke<ChainVerification>('engine_session_verify', { sessionId });
      setVerifyMap(prev => ({ ...prev, [sessionId]: res }));
      setNotice(res.ok ? `Chain verified (${res.checked} events)` : `Chain broken at seq ${res.brokenAtSeq ?? '?'}`);
    } catch (reason) {
      setSessionsError(errorText(reason));
    }
  }

  async function openEvents(sessionId: string) {
    if (selectedSessionId === sessionId) {
      setSelectedSessionId(null);
      setEvents([]);
      return;
    }
    setSelectedSessionId(sessionId);
    setEventsLoading(true);
    setSessionsError('');
    try {
      const list = await invoke<SessionEvent[]>('engine_session_events', { sessionId });
      setEvents(Array.isArray(list) ? list : []);
    } catch (reason) {
      setSessionsError(errorText(reason));
    } finally {
      setEventsLoading(false);
    }
  }

  async function forkSessionAt(session: SessionSummary, atSeq: number) {
    setSessionsError('');
    try {
      const forked = await invoke<SessionSummary>('engine_session_fork', {
        sessionId: session.id,
        atSeq,
        title: `${session.title.slice(0, 80)} (fork @${atSeq})`,
      });
      setNotice(`Forked session ${forked.id} at seq ${atSeq}`);
      await loadSessions();
    } catch (reason) {
      setSessionsError(errorText(reason));
    }
  }

  async function revertSessionTo(sessionId: string, toSeq: number) {
    setSessionsError('');
    try {
      await invoke<SessionSummary>('engine_session_revert', { sessionId, toSeq });
      setNotice(`Reverted session to seq ${toSeq}`);
      await loadSessions();
      if (selectedSessionId === sessionId) {
        const list = await invoke<SessionEvent[]>('engine_session_events', { sessionId });
        setEvents(Array.isArray(list) ? list : []);
      }
    } catch (reason) {
      setSessionsError(errorText(reason));
    }
  }

  async function saveNewMemory() {
    if (!memTitle.trim() || !memContent.trim()) return;
    setMemoryError('');
    try {
      await invoke<MemoryEntry>('engine_memory_save', {
        workspaceId,
        title: memTitle.trim(),
        content: memContent.trim(),
        scopeTag: memTag.trim() || null,
        salience: 1.5,
      });
      setMemTitle('');
      setMemContent('');
      setNotice('Saved FTS5 memory');
      await loadMemories(memoryQuery);
    } catch (reason) {
      setMemoryError(errorText(reason));
    }
  }

  async function removeMemory(id: string) {
    setMemoryError('');
    try {
      await invoke('engine_memory_delete', { workspaceId, id });
      setNotice('Deleted memory');
      await loadMemories(memoryQuery);
    } catch (reason) {
      setMemoryError(errorText(reason));
    }
  }

  if (!available) {
    return (
      <section className="sp-sheet" aria-label="Engine sessions and memory">
        <div className="sp-sheet-head">
          <div>
            <h2>Engine sessions &amp; FTS5 memory</h2>
            <p>Hash-chained session logs, fork/revert, and closed-loop SQLite memory</p>
          </div>
        </div>
        <div className="sp-empty-inline" role="status">
          <strong>Desktop app required</strong>
          <p>Engine sessions and FTS5 memory run only inside the Tauri desktop app</p>
        </div>
      </section>
    );
  }

  return (
    <>
      {notice && (
        <div className="sp-banner sp-banner--success" role="status" style={{ marginTop: 0 }}>
          <span>{notice}</span>
        </div>
      )}

      <section className="sp-sheet" aria-labelledby="sp-heading-engine-sessions">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-engine-sessions">Engine sessions (SHA-256 chain)</h2>
            <p>Inspect event logs, verify integrity, fork branches, or revert a session in <span className="sp-mono">{workspaceId}</span></p>
          </div>
          <button type="button" className="sp-btn" onClick={() => void loadSessions()}>Refresh</button>
        </div>

        {sessionsError && (
          <div className="sp-inline-pad">
            <div className="sp-banner sp-banner--error" role="alert" style={{ marginTop: 0 }}>
              <span>{sessionsError}</span>
            </div>
          </div>
        )}

        {sessionsLoading ? (
          <div className="sp-inline-pad">
            <LoadingSkeleton label="Loading engine sessions" count={2} variant="row" />
          </div>
        ) : sessions.length === 0 ? (
          <div className="sp-inline-pad">
            <EmptyState title="No engine sessions yet" description="Run a coding prompt in Kova Work to create a hash-chained session log." />
          </div>
        ) : (
          <ul className="sp-rows">
            {sessions.map(session => {
              const verified = verifyMap[session.id];
              const isOpen = selectedSessionId === session.id;
              return (
                <li key={session.id} className="sp-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div className="sp-row-label">
                      <span className="sp-row-title">{session.title}</span>
                      <p className="sp-row-desc">
                        <span className="sp-mono">{session.providerId} · {session.model}</span> · {session.headSeq} events
                        {session.forkedFromSeq !== null && ` · fork @${session.forkedFromSeq}`}
                      </p>
                    </div>
                    <div className="sp-control-inline">
                      {verified && (
                        <span className={`sp-status-tag ${verified.ok ? 'sp-status-tag--ok' : 'sp-status-tag--warn'}`}>
                          {verified.ok ? `Valid (${verified.checked})` : `Broken @${verified.brokenAtSeq ?? '?'}`}
                        </span>
                      )}
                      <button type="button" className="sp-btn" onClick={() => void verifySession(session.id)}>Verify</button>
                      <button type="button" className="sp-btn" onClick={() => void openEvents(session.id)}>
                        {isOpen ? 'Hide events' : 'Events'}
                      </button>
                      <button type="button" className="sp-btn" onClick={() => void forkSessionAt(session, session.headSeq)}>
                        Fork
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="sp-table-wrap">
                      {eventsLoading ? (
                        <LoadingSkeleton label="Loading events" count={2} variant="row" />
                      ) : (
                        <table className="sp-kv-table">
                          <tbody>
                            {events.map(ev => (
                              <tr key={ev.seq}>
                                <th scope="row" className="sp-mono">#{ev.seq} {ev.eventType}</th>
                                <td style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                  <span className="sp-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 360 }} title={ev.payloadJson}>
                                    {ev.payloadJson}
                                  </span>
                                  <span className="sp-control-inline">
                                    <button type="button" className="sp-btn" onClick={() => void forkSessionAt(session, ev.seq)}>Fork here</button>
                                    {ev.seq < session.headSeq && (
                                      <button type="button" className="sp-btn sp-btn--danger" onClick={() => void revertSessionTo(session.id, ev.seq)}>Revert</button>
                                    )}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="sp-sheet" aria-labelledby="sp-heading-engine-memory">
        <div className="sp-sheet-head">
          <div>
            <h2 id="sp-heading-engine-memory">FTS5 workspace memory</h2>
            <p>Progressive-disclosure notes and automatic <span className="sp-mono">auto-run</span> learnings recalled by the Rust engine</p>
          </div>
          <div className="sp-control-inline">
            <input
              type="search"
              className="sp-input"
              aria-label="Search memory"
              placeholder="Search memory…"
              value={memoryQuery}
              onChange={e => setMemoryQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void loadMemories(memoryQuery); }}
            />
            <button type="button" className="sp-btn" onClick={() => void loadMemories(memoryQuery)}>Search</button>
          </div>
        </div>

        {memoryError && (
          <div className="sp-inline-pad">
            <div className="sp-banner sp-banner--error" role="alert" style={{ marginTop: 0 }}>
              <span>{memoryError}</span>
            </div>
          </div>
        )}

        <div className="sp-form-grid">
          <div className="sp-field">
            <label htmlFor="sp-mem-title">Title</label>
            <input id="sp-mem-title" className="sp-input" type="text" placeholder="Architecture rule" value={memTitle} onChange={e => setMemTitle(e.target.value)} />
          </div>
          <div className="sp-field">
            <label htmlFor="sp-mem-tag">Scope tag</label>
            <input id="sp-mem-tag" className="sp-input" type="text" placeholder="general" value={memTag} onChange={e => setMemTag(e.target.value)} />
          </div>
          <div className="sp-field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="sp-mem-content">Content</label>
            <div className="sp-control-inline">
              <input id="sp-mem-content" className="sp-input" style={{ flex: 1 }} type="text" placeholder="Facts or conventions the engine should recall across sessions" value={memContent} onChange={e => setMemContent(e.target.value)} />
              <button type="button" className="sp-btn sp-btn--primary" disabled={!memTitle.trim() || !memContent.trim()} onClick={() => void saveNewMemory()}>Save</button>
            </div>
          </div>
        </div>

        {memoriesLoading ? (
          <div className="sp-inline-pad">
            <LoadingSkeleton label="Loading memories" count={2} variant="row" />
          </div>
        ) : memories.length === 0 ? (
          <div className="sp-inline-pad">
            <EmptyState title="No memories found" description="Save a note above or complete a tool-calling run to record an auto-run learning." />
          </div>
        ) : (
          <ul className="sp-rows" style={{ borderTop: '1px solid var(--line-soft)' }}>
            {memories.map(m => (
              <li key={m.id} className="sp-row">
                <div className="sp-row-label">
                  <div className="sp-control-inline">
                    <span className="sp-status-tag sp-status-tag--ok">{m.scopeTag}</span>
                    <span className="sp-row-title">{m.title}</span>
                  </div>
                  <p className="sp-row-desc">{m.content}</p>
                </div>
                <div className="sp-row-control">
                  <button type="button" className="sp-btn sp-btn--danger" onClick={() => void removeMemory(m.id)}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

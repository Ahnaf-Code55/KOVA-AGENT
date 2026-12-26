import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  ACTIVITY_MAX_ITEMS,
  buildActivityAnnouncement,
  countUnreadActivities,
  formatActivityError,
  mapActivityBatch,
  mergeActivityItems,
} from './activityCenterLogic';
import type { ActivityItem } from './activityCenterLogic';
import { Icon } from './screens/work-icons';
import { useVisibilityPoll } from './hooks/useVisibilityPoll';
import './screens/page2.css';

export default function ActivityCenter({ onNavigate }: { onNavigate: (screen: string) => void }) {
  const available = isTauri();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [lastReadSeq, setLastReadSeq] = useState(0);
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const lastSeenSeqRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadRecent = useCallback(async (): Promise<boolean> => {
    if (!available) return true;
    try {
      const raw = await invoke<unknown>('event_stream_recent', { limit: ACTIVITY_MAX_ITEMS });
      if (!mountedRef.current) return true;
      const mapped = mapActivityBatch(raw, ACTIVITY_MAX_ITEMS);
      setItems(prev => mergeActivityItems(prev, mapped, ACTIVITY_MAX_ITEMS));
      setError('');
      const maxSeq = mapped.reduce((max, item) => Math.max(max, item.seq), -1);
      if (lastSeenSeqRef.current === null) {
        lastSeenSeqRef.current = maxSeq;
      } else {
        const fresh = mapped.filter(item => item.seq > (lastSeenSeqRef.current ?? -1));
        if (fresh.length > 0) {
          lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, maxSeq);
          setAnnouncement(buildActivityAnnouncement(fresh));
        }
      }
      return true;
    } catch (reason) {
      if (mountedRef.current) setError(formatActivityError(reason));
      return false;
    }
  }, [available]);

  useVisibilityPoll(loadRecent, {
    intervalMs: 10_000,
    maxBackoffMs: 60_000,
    enabled: available,
    immediate: true,
  });

  useEffect(() => {
    if (!open) return;
    popoverRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const unread = useMemo(() => countUnreadActivities(items, lastReadSeq), [items, lastReadSeq]);

  function markAllRead() {
    const maxSeq = items.reduce((m, i) => Math.max(m, i.seq), lastReadSeq);
    setLastReadSeq(maxSeq);
  }

  return (
    <div className="p2-activity-wrap" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="shell-bell-btn"
        aria-label={unread > 0 ? `Activity Center (${unread} unread)` : 'Activity Center'}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="kova-activity-popover"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void loadRecent();
        }}
      >
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="p2-badge-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </button>

      <span className="p2-activity-sr" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>

      {open && (
        <div
          id="kova-activity-popover"
          ref={popoverRef}
          className="p2-activity-popover"
          role="dialog"
          aria-label="Activity Center"
          tabIndex={-1}
        >
          <div className="p2-activity-head">
            <strong>Activity Center</strong>
            <div className="p2-activity-actions">
              <button type="button" onClick={markAllRead} disabled={!unread}>Mark all read</button>
              <button type="button" onClick={() => { setItems([]); markAllRead(); }} disabled={!items.length}>Clear</button>
            </div>
          </div>
          {error && <p className="ops-alert" role="alert">{error}</p>}
          {!items.length ? (
            <p className="p2-activity-empty">No recent alerts or lifecycle events.</p>
          ) : (
            <ul className="p2-activity-list">
              {items.map(item => (
                <li key={item.id} className={`p2-act-item p2-sev-${item.severity}${item.seq > lastReadSeq ? ' is-unread' : ''}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setLastReadSeq(prev => Math.max(prev, item.seq));
                      setOpen(false);
                      onNavigate(item.targetScreen);
                      window.requestAnimationFrame(() => {
                        document.getElementById('kova-main-content')?.focus();
                      });
                    }}
                  >
                    <div className="p2-act-top">
                      <strong>{item.title}</strong>
                      <span>{item.source}</span>
                    </div>
                    <p>{item.detail}</p>
                    <small>{new Date(item.ts).toLocaleTimeString()} · Open {item.targetScreen}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

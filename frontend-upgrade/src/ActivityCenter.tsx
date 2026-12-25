import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  ACTIVITY_MAX_ITEMS,
  countUnreadActivities,
  mapEventToActivity,
  mergeActivityItems,
} from './activityCenterLogic';
import type { ActivityItem } from './activityCenterLogic';
import { Icon } from './screens/work-icons';
import './screens/page2.css';

export default function ActivityCenter({ onNavigate }: { onNavigate: (screen: string) => void }) {
  const available = isTauri();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [lastReadSeq, setLastReadSeq] = useState(0);
  const [error, setError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const loadRecent = useCallback(async () => {
    if (!available) return;
    try {
      const raw = await invoke<unknown>('event_stream_recent', { limit: ACTIVITY_MAX_ITEMS });
      const mapped = Array.isArray(raw)
        ? raw.map(mapEventToActivity).filter((i): i is ActivityItem => i !== null)
        : [];
      setItems(prev => mergeActivityItems(prev, mapped, ACTIVITY_MAX_ITEMS));
      setError('');
    } catch (reason) {
      setError(String(reason));
    }
  }, [available]);

  useEffect(() => {
    void loadRecent();
    if (!available) return;
    const timer = window.setInterval(() => { void loadRecent(); }, 10_000);
    return () => window.clearInterval(timer);
  }, [available, loadRecent]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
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
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void loadRecent();
        }}
      >
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="p2-badge-count" aria-live="polite">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div className="p2-activity-popover" role="dialog" aria-label="Activity Center">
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
            <ul className="p2-activity-list" aria-live="polite">
              {items.map(item => (
                <li key={item.id} className={`p2-act-item p2-sev-${item.severity}${item.seq > lastReadSeq ? ' is-unread' : ''}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setLastReadSeq(prev => Math.max(prev, item.seq));
                      setOpen(false);
                      onNavigate(item.targetScreen);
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

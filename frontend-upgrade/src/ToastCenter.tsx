import { useEffect, useState } from 'react';
import {
  TOAST_EVENT,
  dismissToast,
  enqueueToast,
  loadToastPrefs,
  shouldShowToast,
  type ToastItem,
} from './toastLogic';
import './toast.css';

const DEFAULT_DISMISS_MS = 5000;

export default function ToastCenter() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const timers = new Map<string, number>();

    const onToast = (ev: Event) => {
      const item = (ev as CustomEvent<ToastItem>).detail;
      if (!item || !item.id || !item.title) return;
      const prefs = loadToastPrefs();
      if (!shouldShowToast(item.category, prefs)) return;

      setToasts(prev => enqueueToast(prev, item));

      // Mirror to native OS notification only if user already granted permission and window is unfocused.
      if (
        typeof document !== 'undefined'
        && document.hidden
        && typeof Notification !== 'undefined'
        && Notification.permission === 'granted'
      ) {
        try {
          new Notification(item.title, { body: item.body });
        } catch {
          // Ignore environments without Notification constructor support.
        }
      }

      if (!item.sticky) {
        const timer = window.setTimeout(() => {
          timers.delete(item.id);
          setToasts(prev => dismissToast(prev, item.id));
        }, DEFAULT_DISMISS_MS);
        timers.set(item.id, timer);
      }
    };

    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      for (const id of timers.values()) window.clearTimeout(id);
      timers.clear();
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div className="kova-toast-stack" role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map(item => (
        <article key={item.id} className="kova-toast" data-category={item.category} role={item.category === 'question_permission' ? 'alert' : 'status'}>
          <span className="kova-toast-dot" aria-hidden="true" />
          <div className="kova-toast-copy">
            <strong className="kova-toast-title">{item.title}</strong>
            {item.body && <p className="kova-toast-body">{item.body}</p>}
            {item.actionLabel && item.onAction && (
              <div className="kova-toast-actions">
                <button
                  type="button"
                  className="kova-toast-btn"
                  onClick={() => {
                    item.onAction?.();
                    setToasts(prev => dismissToast(prev, item.id));
                  }}
                >
                  {item.actionLabel}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="kova-toast-close"
            aria-label={`Dismiss notification: ${item.title}`}
            onClick={() => setToasts(prev => dismissToast(prev, item.id))}
          >
            ×
          </button>
        </article>
      ))}
    </div>
  );
}

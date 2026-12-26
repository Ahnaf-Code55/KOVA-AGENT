import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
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
  const prefersReduced = useReducedMotion();
  const appReduced = typeof document !== 'undefined' && document.documentElement.getAttribute('data-reduced-motion') === 'true';
  const reduce = Boolean(prefersReduced || appReduced);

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

  return (
    <div className="kova-toast-stack" role="region" aria-label="Notifications" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map(item => (
          <motion.article
            key={item.id}
            layout={!reduce}
            initial={reduce ? false : { opacity: 0, y: -8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? undefined : { opacity: 0, x: 14, scale: 0.97 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="kova-toast"
            data-category={item.category}
            role={item.category === 'question_permission' ? 'alert' : 'status'}
          >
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
          </motion.article>
        ))}
      </AnimatePresence>
    </div>
  );
}

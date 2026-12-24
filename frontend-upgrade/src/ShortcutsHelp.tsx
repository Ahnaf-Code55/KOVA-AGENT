import { useEffect, useRef } from 'react';
import './shortcuts.css';

const SHORTCUTS = [
  { keys: ['⌘/Ctrl', 'K'], label: 'Open the command palette' },
  { keys: ['?'], label: 'Show keyboard shortcuts (outside text fields)' },
  { keys: ['⌘/Ctrl', '/'], label: 'Show keyboard shortcuts (anywhere)' },
  { keys: ['Esc'], label: 'Close dialogs, menus and this overlay' },
  { keys: ['Enter'], label: 'Send a message in Relay chat' },
  { keys: ['Shift', 'Enter'], label: 'Add a new line in Relay chat' },
  { keys: ['Tab'], label: 'Move between controls' },
];

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocus.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocus.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="shortcuts-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="shortcuts-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <header>
          <h2 id="shortcuts-title">Keyboard shortcuts</h2>
          <button type="button" className="shortcuts-close" ref={closeRef} aria-label="Close keyboard shortcuts" onClick={onClose}>×</button>
        </header>
        <ul className="shortcuts-list">
          {SHORTCUTS.map((item) => (
            <li key={item.label}>
              <span>{item.label}</span>
              <span className="shortcuts-keys">{item.keys.map((key) => <kbd key={key}>{key}</kbd>)}</span>
            </li>
          ))}
        </ul>
        <p className="shortcuts-footnote">Plain-letter shortcuts are ignored while typing in text fields.</p>
      </div>
    </div>
  );
}

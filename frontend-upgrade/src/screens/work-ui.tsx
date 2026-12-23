import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AgentMark, Icon, type WorkIconName } from './work-icons';

export type WorkActor = {
  kind: 'human' | 'agent' | 'assistant';
  name: string;
  photo?: string;
};

/** Compact avatar used across the task board and AI organization screens. */
export function Avatar({ actor, size = 34, className }: { actor: WorkActor; size?: number; className?: string }) {
  if (actor.kind === 'agent' || actor.kind === 'assistant') {
    return (
      <AgentMark
        size={size}
        variant={actor.kind === 'assistant' ? 'assistant' : 'x'}
        className={className}
      />
    );
  }
  if (actor.photo) {
    return (
      <img
        className={`ox-avatar ${className ?? ''}`}
        src={actor.photo}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        draggable={false}
      />
    );
  }
  const initials = actor.name
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      className={`ox-avatar ox-avatar--initials ${className ?? ''}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) }}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}

export type MenuItem = {
  label: string;
  icon?: WorkIconName;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
};

/** Small accessible popover menu used on header and card ellipsis buttons. */
export function MenuButton({
  label,
  items,
  align = 'right',
  className,
  buttonClassName,
  iconSize = 20,
}: {
  label: string;
  items: MenuItem[];
  align?: 'left' | 'right';
  className?: string;
  buttonClassName?: string;
  iconSize?: number;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={`ox-menu-wrap ${className ?? ''}`} ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`ox-icon-btn ${buttonClassName ?? ''}`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="ellipsis" size={iconSize} />
      </button>
      {open && (
        <div id={menuId} className={`ox-menu-pop ox-menu-pop--${align}`} role="menu" aria-label={label}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={item.danger ? 'ox-menu-item ox-menu-item--danger' : 'ox-menu-item'}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.icon && <Icon name={item.icon} size={17} />}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Local, dismissible status message. Never claims a real external action. */
export function DemoToast({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  if (!message) return null;
  return (
    <div className="ox-toast" role="status" aria-live="polite">
      <span>{message}</span>
      <button type="button" aria-label="Dismiss message" onClick={onDismiss}>
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}

export function DemoTag({ children }: { children: ReactNode }) {
  return <span className="ox-demo-tag">{children}</span>;
}

/** Accessible modal shell. Focus moves inside, Escape closes, focus returns on unmount. */
export function WorkDialog({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = panel.querySelector<HTMLElement>(
      'input, select, textarea, button, [href], [tabindex]:not([tabindex="-1"])',
    );
    (focusable ?? panel).focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const nodes = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => node.offsetParent !== null);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previous?.focus?.();
    };
  }, []);

  return (
    <div
      className="ox-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="ox-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
      >
        <div className="ox-modal-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descId}>{description}</p>}
          </div>
          <button type="button" className="ox-icon-btn" aria-label="Close dialog" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function useTransientNotice(duration = 4200) {
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), duration);
    return () => window.clearTimeout(timer);
  }, [notice, duration]);
  return [notice, setNotice] as const;
}

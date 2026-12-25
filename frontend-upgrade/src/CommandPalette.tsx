import React, { useEffect, useMemo, useRef, useState } from 'react';
import './palette.css';
import {
  buildDefaultPaletteEntries,
  clampPaletteIndex,
  filterPaletteEntries,
  groupPaletteEntries,
  resolvePaletteSelection,
  type PaletteEntry,
} from './commandPaletteActions';
import { nextPaletteIndex } from './paletteNavigation';
import { Icon, type WorkIconName } from './screens/work-icons';

type Props = {
  sections: string[];
  onNavigate: (section: string) => void;
  open: boolean;
  onClose: () => void;
  onAction?: (actionId: string) => void;
  statusMessage?: string;
};

const PAGE_ICONS: Record<string, WorkIconName> = {
  'KOVA Agent': 'home',
  Report: 'file-text',
  'Recent': 'message',
  Agents: 'users',
  Groups: 'users',
  'Webhook server': 'external',
  Governor: 'shield',
  Evals: 'flask',
  Jobs: 'board',
  'Audit log': 'file-text',
  'Context explorer': 'layers',
  'AI Team': 'sparkle',
  Tasks: 'check-square',
  Meetings: 'calendar',
  People: 'users',
  'Live dashboard': 'activity',
  'Swarm graph': 'branch',
  Diagnostics: 'database',
  'Workspace settings': 'gear',
  Extensions: 'cube',
  Checkpoints: 'branch',
  Vault: 'wallet',
};

export default function CommandPalette({
  sections,
  onNavigate,
  open,
  onClose,
  onAction,
  statusMessage,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancelConfirmBtn = useRef<HTMLButtonElement>(null);
  const confirmSubmitBtn = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [pendingConfirm, setPendingConfirm] = useState<PaletteEntry | null>(null);
  const [localStatus, setLocalStatus] = useState<string | null>(null);

  const allEntries = useMemo(() => buildDefaultPaletteEntries(sections), [sections]);
  const filteredEntries = useMemo(() => filterPaletteEntries(allEntries, query), [allEntries, query]);
  const groupedEntries = useMemo(() => groupPaletteEntries(filteredEntries), [filteredEntries]);
  const flatEntries = useMemo(() => groupedEntries.flatMap(section => section.items), [groupedEntries]);
  const activeIndex = clampPaletteIndex(index, flatEntries.length);

  useEffect(() => {
    if (!open || !dialog.current) return;
    setQuery('');
    setIndex(0);
    setPendingConfirm(null);
    setLocalStatus(null);
    const modal = dialog.current;
    const previous = document.activeElement;
    if (!modal.open) modal.showModal();
    input.current?.focus();
    return () => {
      if (modal.open) modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (open && !pendingConfirm) {
      dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, query, open, pendingConfirm]);

  useEffect(() => {
    if (open && pendingConfirm) {
      cancelConfirmBtn.current?.focus();
    }
  }, [open, pendingConfirm]);

  if (!open) return null;

  const dismissConfirm = () => {
    setPendingConfirm(null);
    requestAnimationFrame(() => input.current?.focus());
  };

  const executeEntry = (entry: PaletteEntry) => {
    if (entry.kind === 'navigate' && entry.section) {
      onNavigate(entry.section);
      onClose();
      return;
    }
    if (!onAction) {
      setPendingConfirm(null);
      setLocalStatus(`"${entry.label}" is not connected in this view.`);
      requestAnimationFrame(() => input.current?.focus());
      return;
    }
    onAction(entry.id);
    setPendingConfirm(null);
    onClose();
  };

  const selectEntry = (entry: PaletteEntry | undefined) => {
    const decision = resolvePaletteSelection(entry, pendingConfirm?.id ?? null);
    if (decision.status === 'noop') return;
    if (decision.status === 'confirm') {
      setLocalStatus(null);
      setPendingConfirm(decision.entry);
      return;
    }
    executeEntry(decision.entry);
  };

  const bannerMessage = statusMessage || localStatus;
  let optionCursor = 0;

  return <dialog ref={dialog} className="palette" aria-labelledby="palette-title"
    onCancel={e => {
      e.preventDefault();
      if (pendingConfirm) dismissConfirm();
      else onClose();
    }}
    onClick={e => {
      if (e.target !== e.currentTarget) return;
      const bounds = e.currentTarget.getBoundingClientRect();
      if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) onClose();
    }}>
    <div className="palette-head">
      <span className="palette-mark" aria-hidden="true"><Icon name="search" size={18} /></span>
      <h2 id="palette-title">Command palette</h2>
      <kbd>Esc</kbd>
    </div>
    <input ref={input} className="palette-input" value={query} disabled={Boolean(pendingConfirm)}
      placeholder="Search views, actions, or theme…" aria-label="Search commands and pages"
      role="combobox" aria-expanded={!pendingConfirm} aria-controls="palette-results" aria-autocomplete="list"
      aria-activedescendant={!pendingConfirm && flatEntries[activeIndex] ? `palette-option-${activeIndex}` : undefined}
      onChange={e => {
        setQuery(e.target.value);
        setIndex(0);
        setPendingConfirm(null);
        setLocalStatus(null);
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || pendingConfirm) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!flatEntries.length) return;
          e.preventDefault();
          const dir = e.key === 'ArrowDown' ? 1 : -1;
          setIndex(i => nextPaletteIndex(clampPaletteIndex(i, flatEntries.length), dir, flatEntries.length));
        } else if (e.key === 'Enter' && flatEntries[activeIndex]) {
          e.preventDefault();
          selectEntry(flatEntries[activeIndex]);
        }
      }} />
    {bannerMessage && <div className="palette-status" role="status" aria-live="polite">{bannerMessage}</div>}
    {pendingConfirm ? (
      <div
        className="palette-confirm"
        role="alertdialog"
        aria-modal="false"
        aria-labelledby="palette-confirm-title"
        aria-describedby="palette-confirm-desc"
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            dismissConfirm();
          } else if (e.key === 'Tab') {
            e.preventDefault();
            if (document.activeElement === cancelConfirmBtn.current) confirmSubmitBtn.current?.focus();
            else cancelConfirmBtn.current?.focus();
          } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault();
            confirmSubmitBtn.current?.focus();
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault();
            cancelConfirmBtn.current?.focus();
          }
        }}>
        <div className="palette-confirm-head">
          <span className="palette-confirm-icon" aria-hidden="true"><Icon name="shield" size={18} /></span>
          <h3 id="palette-confirm-title">{pendingConfirm.confirmTitle ?? `Confirm ${pendingConfirm.label}`}</h3>
        </div>
        <p id="palette-confirm-desc">
          {pendingConfirm.confirmMessage ?? `Are you sure you want to run "${pendingConfirm.label}"?`}
        </p>
        <div className="palette-confirm-actions">
          <button ref={cancelConfirmBtn} type="button" className="palette-confirm-cancel" onClick={dismissConfirm}>
            Cancel
          </button>
          <button ref={confirmSubmitBtn} type="button" className="palette-confirm-submit" onClick={() => selectEntry(pendingConfirm)}>
            {pendingConfirm.confirmLabel ?? pendingConfirm.label}
          </button>
        </div>
      </div>
    ) : (
      <>
        <div id="palette-results" className="palette-results" role="listbox" aria-label="Commands and pages">
          {groupedEntries.map(section => {
            const groupId = `palette-group-${section.group.toLowerCase()}`;
            return <div key={section.group} className="palette-group" role="group" aria-labelledby={groupId}>
              <div id={groupId} role="presentation" className="palette-group-label">{section.group}</div>
              {section.items.map(entry => {
                const i = optionCursor++;
                const iconName: WorkIconName = entry.icon ?? (entry.section ? PAGE_ICONS[entry.section] : undefined) ?? 'folder';
                return <div key={entry.id} id={`palette-option-${i}`} role="option" className="palette-option"
                  data-destructive={entry.destructive ? 'true' : undefined}
                  aria-selected={i === activeIndex}
                  onMouseEnter={() => setIndex(i)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => selectEntry(entry)}>
                  <span className="palette-option-icon" aria-hidden="true"><Icon name={iconName} size={18} /></span>
                  <span className="palette-option-copy">
                    <strong>{entry.label}</strong>
                    <small>{entry.description}</small>
                  </span>
                  <span className="palette-option-meta">
                    {entry.destructive && <span className="palette-badge">Confirm</span>}
                    {entry.shortcut && <kbd aria-hidden="true">{entry.shortcut}</kbd>}
                    <span className="palette-enter" aria-hidden="true">↵</span>
                  </span>
                </div>;
              })}
            </div>;
          })}
        </div>
        {!flatEntries.length && <p className="palette-empty" role="status">No matching pages or actions.</p>}
      </>
    )}
    <div className="palette-foot">
      {pendingConfirm ? (
        <>
          <span><kbd>Tab</kbd> Switch</span>
          <span><kbd>↵</kbd> Confirm</span>
          <span><kbd>Esc</kbd> Back</span>
        </>
      ) : (
        <>
          <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
          <span><kbd>↵</kbd> Run</span>
        </>
      )}
      <button type="button" className="palette-close" onClick={pendingConfirm ? dismissConfirm : onClose}>
        {pendingConfirm ? 'Back' : 'Close'}
      </button>
    </div>
  </dialog>;
}

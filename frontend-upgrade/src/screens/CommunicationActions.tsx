import { useEffect, useRef, useState } from 'react';
import { Icon } from './work-icons';
import './communication-actions.css';

type Member = { name: string; online?: boolean; isAgent?: boolean; image?: string };
type Action = { label: string; run: () => void };

export default function CommunicationActions({ members, context = 'Team', onContext, contextExpanded, onAdd, addLabel = 'Add person', onHistory, menuLabel = 'Conversation actions', actions = [] }: {
  members: Member[];
  context?: string;
  onContext?: () => void;
  contextExpanded?: boolean;
  onAdd?: () => void;
  addLabel?: string;
  onHistory?: () => void;
  menuLabel?: string;
  actions?: Action[];
}) {
  const [open, setOpen] = useState<'members' | 'actions' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(null); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        root.current?.querySelector<HTMLButtonElement>(`[data-trigger="${open}"]`)?.focus();
        setOpen(null);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  const online = members.filter(member => member.online).length;
  return <div className="communication-actions" ref={root}>
    <div className="communication-context">
      <button type="button" data-trigger="members" aria-expanded={onContext ? contextExpanded : open === 'members'}
        onClick={() => { if (onContext) { setOpen(null); onContext(); } else setOpen(open === 'members' ? null : 'members'); }}>
        <Icon name="users" size={16} /> {context}
      </button>
      <div className="communication-presence">
        <div className="communication-avatars" role="group" aria-label={members.map(member => member.name).join(', ') || 'No members listed'}>
          {members.slice(0, 4).map((member, index) => <span key={index} title={member.name} aria-hidden="true">
            {member.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}
            {member.image && <img src={member.image} alt="" onError={event => { event.currentTarget.style.display = 'none'; }} />}
          </span>)}
          {members.length > 4 && <span aria-hidden="true">+{members.length - 4}</span>}
        </div>
        {online > 0 ? <span className="communication-live"><i />{online} live</span>
          : members.length > 1 && <span className="communication-count">{members.length} members</span>}
      </div>
      {onAdd && <button type="button" className="communication-icon" aria-label={addLabel} title={addLabel} onClick={onAdd}>
        <Icon name="plus" size={17} />
      </button>}
      {onHistory && <button type="button" className="communication-icon" aria-label="Activity history" title="Activity history" onClick={onHistory}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
      </button>}
      {!!actions.length && <button type="button" className="communication-icon" data-trigger="actions"
        aria-label="More options" aria-expanded={open === 'actions'} title="More options"
        onClick={() => setOpen(open === 'actions' ? null : 'actions')}><Icon name="ellipsis" size={18} /></button>}
    </div>
    {open && <div className="communication-popover">
      {open === 'members' ? <>
        <strong>{context}</strong>
        {members.length ? members.map((member, index) => <span key={index}>{member.name}{member.isAgent ? ' · Agent' : ''}</span>)
          : <span>No members listed</span>}
      </> : <>
        <strong>{menuLabel}</strong>
        {actions.map(action => <button type="button" key={action.label} onClick={() => { setOpen(null); action.run(); }}>{action.label}</button>)}
      </>}
    </div>}
  </div>;
}

import { useEffect, useRef, useState } from 'react';
import HomeComposer from './HomeComposer';

type Point = { x: number; y: number };
const size = 48;
function clamp(point: Point): Point {
  return { x: Math.max(8, Math.min(point.x, window.innerWidth - size - 8)),
    y: Math.max(8, Math.min(point.y, window.innerHeight - size - 8)) };
}

export default function FloatingAgent({ draft, setDraft, onNavigate, onHideBot }: {
  draft: string; setDraft: (value: string) => void; onNavigate: (page: string) => void; onHideBot: () => void;
}) {
  const [position, setPosition] = useState(() => clamp({ x: window.innerWidth - 72, y: window.innerHeight - 80 }));
  const [open, setOpen] = useState(false);
  const drag = useRef<{ pointer: number; start: Point; origin: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const launcher = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const resize = () => setPosition(current => clamp(current));
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const panelWidth = Math.min(360, window.innerWidth - 16);
  const left = Math.max(8, Math.min(position.x + size - panelWidth, window.innerWidth - panelWidth - 8));
  const below = position.y < 260;
  const top = below ? Math.min(position.y + size + 8, window.innerHeight - 180) : undefined;
  const bottom = below ? undefined : window.innerHeight - position.y + 8;

  return <div className="floating-agent">
    {open && <section className="floating-agent-panel" aria-label="KOVA Agent chat" style={{ left, top, bottom, width: panelWidth }}
      onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); launcher.current?.focus(); } }}>
      <header><strong>KOVA Agent</strong><button aria-label="Close agent chat" onClick={() => { setOpen(false); launcher.current?.focus(); }}>×</button></header>
      <HomeComposer draft={draft} setDraft={setDraft} onHideBot={onHideBot} onNavigate={page => { setOpen(false); onNavigate(page); }} />
    </section>}
    <button ref={launcher} className="floating-agent-button" aria-label={open ? 'Close KOVA Agent chat' : 'Open KOVA Agent chat'}
      aria-expanded={open} title="KOVA Agent · Drag to move" style={{ left: position.x, top: position.y }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        drag.current = { pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: position, moved: false };
        suppressClick.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        const dx = event.clientX - state.start.x, dy = event.clientY - state.start.y;
        if (Math.abs(dx) + Math.abs(dy) > 5) { state.moved = true; setOpen(false); }
        if (state.moved) setPosition(clamp({ x: state.origin.x + dx, y: state.origin.y + dy }));
      }}
      onPointerUp={event => { suppressClick.current = !!drag.current?.moved; drag.current = null; }}
      onPointerCancel={() => { drag.current = null; suppressClick.current = false; }}
      onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } setOpen(value => !value); }}>
      <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="7" width="18" height="14" rx="4"/><path d="M12 7V4m-2-1h4M1 12v4m22-4v4M8 16h8"/><path d="M8 12h.01M16 12h.01" strokeWidth="3"/>
      </svg>
    </button>
  </div>;
}

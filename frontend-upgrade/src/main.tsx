import React, { useEffect, useState } from 'react';
import CommandPalette from './CommandPalette';
import Diagnostics from './screens/Diagnostics';
import LiveDashboard from './screens/LiveDashboard';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import Vault from './screens/Vault';
import Checkpoints from './screens/Checkpoints';
import RelayChat from './screens/RelayChat';
import WebhookServer from './screens/WebhookServer';
import Governor from './screens/Governor';
import Evals from './screens/Evals';
import AuditLog from './screens/AuditLog';
import ContextExplorer from './screens/ContextExplorer';
import { isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './style.css';
import './shell.css';
import './polish.css';
import HomeComposer from './HomeComposer';
import FloatingAgent from './FloatingAgent';
import ShortcutsHelp from './ShortcutsHelp';
import { isShortcutsHelpTrigger } from './shortcuts';
import { safeGetItem, safeSetItem } from './storage';
import kovaLogo from './assets/kova-logo.png';
import './screens/settings.css';
import People from './screens/People';
import Report from './screens/Report';
import MeetingRoom from './screens/MeetingRoom';
import Tasks from './screens/Tasks';
import AiTeam from './screens/AiTeam';

type Workspace = 'company' | 'personal';
const sections = ['KOVA Agent','Report','Relay chat','Agents','Webhook server','Governor','Evals','Audit log','AI Team','Tasks','Context explorer','Meetings','People','Live dashboard','Diagnostics','Workspace settings','Checkpoints','Vault'];
const groups = [
  { name: 'Workspace', icon: 'home', pages: ['KOVA Agent', 'Report'] },
  { name: 'Communications', icon: 'chat', pages: ['Relay chat', 'People', 'Agents', 'Meetings', 'Webhook server'] },
  { name: 'Work', icon: 'grid', pages: ['Tasks', 'AI Team', 'Context explorer'] },
  { name: 'Operations', icon: 'activity', pages: ['Live dashboard', 'Governor', 'Evals', 'Audit log', 'Diagnostics'] },
  { name: 'Settings', icon: 'settings', pages: ['Workspace settings', 'Checkpoints', 'Vault'] },
];
const paths: Record<string, string> = {
  home: 'M3 10 12 3l9 7v10h-6v-6H9v6H3z',
  chat: 'M4 5h16v11H9l-5 4z',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  settings: 'M12 3l3 2 4 1 1 4 2 2-2 3-1 4-4 1-3 2-3-2-4-1-1-4-2-3 2-2 1-4 4-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  search: 'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10 M12 1v3 M12 20v3 M4.2 4.2l2.1 2.1 M17.7 17.7l2.1 2.1 M19.8 4.2l-2.1 2.1 M6.3 17.7l-2.1 2.1',
  moon: 'M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5 8.5 8.5 0 1 0 20.5 14.6Z',
};
function Icon({ name }: { name: string }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.grid} /></svg>;
}
function App() {
  const [workspace,setWorkspace] = useState<Workspace>('company');
  const [workspaceId,setWorkspaceId] = useState<string | null>(null);
  const available = isTauri();
  const [theme,setTheme] = useState<'light'|'dark'>(() => safeGetItem('office-x-theme') === 'light' ? 'light' : 'dark');
  const [section,setSection] = useState('KOVA Agent');
  const [menu,setMenu] = useState(false);
  const [homeDraft,setHomeDraft] = useState('');
  const [botEnabled,setBotEnabled] = useState(() => safeGetItem('kova-bot-enabled') !== 'false');
  function changeBot(enabled: boolean) {
    setBotEnabled(enabled);
    safeSetItem('kova-bot-enabled', String(enabled));
  }
  const [sidebarHidden,setSidebarHidden] = useState(() => safeGetItem('kova-sidebar-hidden') === 'true');
  const [paletteOpen,setPaletteOpen] = useState(false);
  const [shortcutsOpen,setShortcutsOpen] = useState(false);
  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    safeSetItem('office-x-theme', next);
    setMenu(false);
  }
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutsHelpTrigger(e)) { e.preventDefault(); if (!e.repeat) setShortcutsOpen(true); return; }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !e.isComposing) {
        e.preventDefault();
        if (!e.repeat) setPaletteOpen(open => !open);
      } else if (e.key === 'Escape') {
        setMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return <div className="app" data-theme={theme} data-sidebar-hidden={sidebarHidden}>
    <a className="skip-link" href="#kova-main-content">Skip to content</a>
    <nav className="app-rail" aria-label="Workspace areas">
      <button className="rail-logo" aria-label="KOVA home" title="KOVA home" onClick={()=>setSection('KOVA Agent')}><img src={kovaLogo} alt="" width={30} height={30}/></button>
      {sidebarHidden && <button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button>}
      {groups.map(group=><button key={group.name} title={group.name} aria-label={group.name} aria-pressed={group.pages.includes(section)} onClick={()=>setSection(group.pages[0])}><Icon name={group.icon}/></button>)}
      <div className="rail-bottom"><button title="Search pages" aria-label="Search pages" onClick={()=>setPaletteOpen(true)}><Icon name="search"/></button>
      <div className="profile rail-profile"><button title="Profile and theme" aria-label="Profile and theme" aria-expanded={menu} onClick={()=>setMenu(!menu)}><span className="rail-avatar"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg></span></button>{menu && <div className="menu"><strong>KOVA Agent</strong><button onClick={()=>{changeBot(!botEnabled);setMenu(false);}}>{botEnabled ? 'Hide agent bot' : 'Show agent bot'}</button><button onClick={()=>{setSection('Workspace settings');setMenu(false)}}>Workspace settings</button><button onClick={toggleTheme}>Switch to {theme==='light'?'dark':'light'} mode</button></div>}</div></div>
    </nav>
    <aside className="app-sidebar" id="kova-sidebar" hidden={sidebarHidden}>
      <div className="sidebar-brand"><div><strong>KOVA</strong><span>Agent workspace</span></div><button className="sidebar-toggle" aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} aria-expanded={!sidebarHidden} aria-controls="kova-sidebar" title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'} onClick={()=>{setSidebarHidden(!sidebarHidden);safeSetItem('kova-sidebar-hidden',String(!sidebarHidden));}}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button></div>
      <div className="sidebar-scroll">
        <div className="sidebar-label">{groups.find(g=>g.pages.includes(section))?.name ?? 'Workspace'}</div>
        {(groups.find(g=>g.pages.includes(section))?.pages ?? sections).map(page=><button key={page} className="sidebar-item" aria-current={section===page?'page':undefined} onClick={()=>setSection(page)}>{page}</button>)}
      </div>
    </aside>
    <div className="shell-content">
    <header className="shell-top">
      <div className="shell-breadcrumb"><span>{groups.find(g=>g.pages.includes(section))?.name ?? 'Workspace'}</span><span aria-hidden="true">/</span><strong>{section}</strong></div>
      <div className="shell-top-actions">
        <button type="button" className="shell-search-trigger" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={()=>setPaletteOpen(true)}>
          <Icon name="search"/><span>Search pages</span><kbd>Ctrl K</kbd>
        </button>
        <button type="button" className="shell-icon-btn" aria-label={`Switch to ${theme==='light'?'dark':'light'} mode`} title={`Switch to ${theme==='light'?'dark':'light'} mode`} onClick={toggleTheme}>
          <Icon name={theme==='light'?'moon':'sun'}/>
        </button>
      </div>
    </header>
    <div className="screen-container" id="kova-main-content" tabIndex={-1}>
      <div hidden={section !== 'Workspace settings'} className="kova-diagnostics kova-settings">
        <header className="settings-heading"><div><h1>Workspace settings</h1><p>Choose the workspace used by KOVA’s connected screens</p></div></header>
        <WorkspaceSwitcher onChange={selected => {
          if (workspaceId !== selected.id) setHomeDraft('');
          setWorkspaceId(selected.id);
          setWorkspace(selected.kind);
        }} />
      </div>
      {section === 'Diagnostics' && (workspaceId ? <Diagnostics key={workspaceId} workspaceId={workspaceId} /> : <p role="status">Connect a workspace in Workspace settings to view diagnostics.</p>)}
      {section === 'Live dashboard' && <LiveDashboard />}
      {section === 'Relay chat' && <RelayChat workspaceId={workspaceId} incomingDraft={homeDraft} onDraftImported={()=>setHomeDraft('')} />}
      {section === 'Webhook server' && <WebhookServer workspace={workspace} workspaceId={workspaceId} />}
      {section === 'Governor' && <Governor />}
      {section === 'Evals' && <Evals />}
{section === 'Audit log' && <AuditLog />}
      {section === 'Context explorer' && <ContextExplorer />}
      {section === 'Checkpoints' && <Checkpoints />}
      {section === 'Vault' && <Vault />}
      <div hidden={section !== 'Report'}>
        {section === 'Report' && <Report workspaceId={workspaceId} onNavigate={setSection} />}
      </div>
      <div hidden={section !== 'People'}><People workspace={workspace} workspaceId={workspaceId} /></div>
      {section === 'Agents' && <People workspace={workspace} workspaceId={workspaceId} mode="agents" />}
      <div hidden={section !== 'Meetings'}><MeetingRoom workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'Tasks'}><Tasks workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'AI Team'}><AiTeam workspace={workspace} workspaceId={workspaceId} onOpenTasks={() => setSection('Tasks')} /></div>
    </div>
    {section==='KOVA Agent' && <main className="agent-home chat-home">
      <div className="chat-home-inner">
        <div className="chat-home-brand"><span className="agent-home-mark" role="img" aria-label="KOVA Agent"><img src={kovaLogo} alt="" width={40} height={40}/></span></div>
        <HomeComposer draft={homeDraft} setDraft={setHomeDraft} onNavigate={setSection} onHideBot={()=>changeBot(false)} />
      </div>
    </main>}
    {botEnabled && <FloatingAgent draft={homeDraft} setDraft={setHomeDraft} onNavigate={setSection} onHideBot={()=>changeBot(false)} />}

    </div>
    <ShortcutsHelp open={shortcutsOpen} onClose={()=>setShortcutsOpen(false)} />
    <CommandPalette sections={sections} onNavigate={setSection} open={paletteOpen} onClose={()=>setPaletteOpen(false)} />
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);

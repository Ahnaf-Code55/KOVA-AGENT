import React, { useEffect, useRef, useState } from 'react';
import CommandPalette from './CommandPalette';
import ShortcutsHelp from './ShortcutsHelp';
import { isShortcutsHelpTrigger } from './shortcuts';
import Diagnostics from './screens/Diagnostics';
import LiveDashboard from './screens/LiveDashboard';
import WorkspaceSwitcher from './WorkspaceSwitcher';
import Vault from './screens/Vault';
import Checkpoints from './screens/Checkpoints';
import RelayChat from './screens/RelayChat';
import WebhookServer from './screens/WebhookServer';
import Governor from './screens/Governor';
import Evals from './screens/Evals';
import { isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import './style.css';
import './screens/settings.css';
import People from './screens/People';
import EmployeeOverview from './screens/EmployeeOverview';
import MeetingRoom from './screens/MeetingRoom';
import Tasks from './screens/Tasks';
import AiTeam from './screens/AiTeam';
import { safeGetItem, safeSetItem } from './storage';

type Workspace = 'company' | 'personal';
type Message = { author: string; text: string };
type Channels = Record<string, Message[]>;
const initial: Record<Workspace, Channels> = {
  company: {'release-planning': [{author:'Maya',text:'Can we review the release scope?'},{author:'Ahnaf',text:'Yes, let’s do that. @Atlas can you put together a proposed plan based on the latest changes and share it here for review?'}], engineering: [], reviews: []},
  personal: {notes: [{author:'Ahnaf',text:'Welcome to my personal workspace.'}], projects: [], ideas: []}
};
const sections = ['Overview','Workspaces','Relay chat','Webhook server','Governor','Evals','AI Team','Tasks','Meetings','People','Live dashboard','Diagnostics','Workspace settings','Checkpoints','Vault'];
const sectionIcons = ['⌂','▱','#','⇄','⛨','◎','✧','☑','▣','♙','◉','◫','⚙','↶','◇'];
const liveSections = new Set(['Overview','Relay chat','Webhook server','Governor','Evals','Live dashboard','Diagnostics','Workspace settings','Checkpoints','Vault','People','Meetings','Tasks','AI Team']);
function App() {
  const [workspace,setWorkspace] = useState<Workspace>('company');
  const [workspaceId,setWorkspaceId] = useState<string | null>(null);
  const available = isTauri();
  const [theme,setTheme] = useState<'light'|'dark'>(() => safeGetItem('office-x-theme') === 'dark' ? 'dark' : 'light');
  const [section,setSection] = useState('Workspaces');
  const [department,setDepartment] = useState('Engineering');
  const workspaceKey = workspaceId ?? workspace;
  const [channels,setChannels] = useState<Record<string, string>>({});
  const channel = channels[workspaceKey] ?? (workspace === 'company' ? 'release-planning' : 'notes');
  const setChannel = (value: string) => setChannels(current => ({...current,[workspaceKey]:value}));
  const [menu,setMenu] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setMenu(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menu]);
  const [paletteOpen,setPaletteOpen] = useState(false);
  const [shortcutsOpen,setShortcutsOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcutsHelpTrigger(e)) {
        e.preventDefault();
        if (!e.repeat) setShortcutsOpen(true);
        return;
      }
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
  const [drafts,setDrafts] = useState<Record<string, string>>({});
  const draftKey = JSON.stringify([workspaceKey, channel]);
  const draft = drafts[draftKey] ?? '';
  const setDraft = (value: string) => setDrafts(current => ({...current,[draftKey]:value}));
  const [messages,setMessages] = useState<Record<string, Channels>>(initial);
  const [notice,setNotice] = useState('');
  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    safeSetItem('office-x-theme', next);
    setMenu(false);
  }
  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    setMessages(current => ({...current,[workspaceKey]:{...current[workspaceKey],[channel]:[...(current[workspaceKey]?.[channel] ?? []),{author:'Ahnaf',text:draft.trim()}]}}));
    setDraft('');
  }
  return <div className="app" data-theme={theme}>
    <a className="skip-link" href="#kova-main-content">Skip to content</a>
    <header className="top">
      <div className="brand"><span className="brandmark" aria-hidden="true">K</span><div><strong>KOVA AGENT</strong><small>by OQVIAN</small></div></div>
      <nav className="topnav" aria-label="Main navigation">{sections.map((item,i)=><button className={section===item?'selected':''} aria-current={section===item?'page':undefined} onClick={()=>setSection(item)} key={item}><span aria-hidden="true">{sectionIcons[i]}</span> {item}</button>)}</nav>
      <button className="search" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={()=>setPaletteOpen(true)}><span aria-hidden="true">⌕</span> Search pages <kbd>⌘/Ctrl K</kbd></button>
      <button className="icon" aria-label="Notifications" onClick={()=>setNotice('No new demo notifications.')}>♧</button>
      <div className="profile" ref={profileRef}><button aria-expanded={menu} onClick={()=>setMenu(!menu)}><span className="avatar">A</span> Ahnaf <span>⌄</span></button>{menu && <div className="menu" role="menu"><strong>Switch workspace</strong>{available ? <button role="menuitem" onClick={()=>{setSection('Workspace settings');setMenu(false)}}>Workspace settings</button> : <><button role="menuitem" onClick={()=>{setWorkspace('company');setDepartment('Engineering');setMenu(false)}}>Company workspace {workspace==='company'?'✓':''}</button><button role="menuitem" onClick={()=>{setWorkspace('personal');setDepartment('Personal');setMenu(false)}}>Personal workspace {workspace==='personal'?'✓':''}</button></>}<button role="menuitem" onClick={toggleTheme}>Switch to {theme==='light'?'dark':'light'} mode</button></div>}</div>
    </header>
    {notice && <div className="notice" role="status">{notice}<button aria-label="Dismiss" onClick={()=>setNotice('')}>×</button></div>}
    <div className="screen-container" id="kova-main-content" tabIndex={-1}>
      <div hidden={section !== 'Workspace settings'} className="kova-diagnostics kova-settings">
        <header className="settings-heading"><div><h1>Workspace settings</h1><p>Choose the workspace used by KOVA’s connected screens</p></div></header>
        <WorkspaceSwitcher onChange={selected => {
          setWorkspaceId(selected.id);
          setWorkspace(selected.kind);
          setDepartment(selected.kind === 'company' ? 'Engineering' : 'Personal');
        }} />
      </div>
      {section === 'Diagnostics' && (workspaceId ? <Diagnostics key={workspaceId} workspaceId={workspaceId} /> : <p role="status">Connect a workspace in Workspace settings to view diagnostics.</p>)}
      {section === 'Live dashboard' && <LiveDashboard />}
      {section === 'Relay chat' && <RelayChat workspaceId={workspaceId} />}
      {section === 'Webhook server' && <WebhookServer workspace={workspace} workspaceId={workspaceId} />}
      {section === 'Governor' && <Governor />}
      {section === 'Evals' && <Evals />}
      {section === 'Checkpoints' && <Checkpoints />}
      {section === 'Vault' && <Vault />}
      <div hidden={section !== 'Overview'}><EmployeeOverview workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'People'}><People workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'Meetings'}><MeetingRoom workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'Tasks'}><Tasks workspace={workspace} workspaceId={workspaceId} /></div>
      <div hidden={section !== 'AI Team'}><AiTeam workspace={workspace} workspaceId={workspaceId} onOpenTasks={() => setSection('Tasks')} /></div>
    </div>
    {section === 'Workspaces' && <div className="layout">
      <aside className="left"><h2>{workspace==='company'?'Company workspace':'Personal workspace'}</h2><p>{workspace==='company'?'OQVIAN operations':'Your private space'}</p><hr/><h3>{workspace==='company'?'Departments':'Your spaces'}</h3>{(workspace==='company'?['Engineering','Product','Design','Operations']:['Personal']).map((name,i)=><button key={name} className={'side '+(department===name?'active':'')} onClick={()=>setDepartment(name)}><span aria-hidden="true">{['⌘','⬡','♧','⚙'][i]}</span>{name}</button>)}<hr/><h3>Work channels</h3>{(workspace==='company'?['release-planning','engineering','reviews']:['notes','projects','ideas']).map(c=><button key={c} className={'side channel '+(channel===c?'channel-active':'')} onClick={()=>setChannel(c)}><span>#</span>{c}</button>)}</aside>
      <main className="main">
        {section==='Workspaces' ? <><div className="heading"><div><span className="tag">{department}</span><h1>{department} workspace</h1><p>People, agents and active work</p></div><button className="primary" onClick={()=>setSection('Tasks')}>＋ &nbsp;New task　⌄</button></div>
        <div className="stats"><div><b>♧　{workspace==='company'?'8 people':'1 person'}</b><small>　　{workspace==='company'?'Engineers, leads and contributors':'Personal workspace'}</small></div><div><b>✧　{workspace==='company'?'4 AI agents':'2 AI agents'}</b><small>　　{workspace==='company'?'Atlas, CodeOps, TestPilot, Docu':'Atlas (orchestrator), LYRA (assistant)'}</small></div><div><b>☑　{workspace==='company'?'6 active tasks':'Personal tasks'}</b><small>　　{workspace==='company'?'Across release, development and quality':'Local demo work'}</small></div></div>
        <div className="conversation"><div className="convhead"><div><h2># &nbsp;{channel.replaceAll('-',' ')}</h2><p>{workspace==='company' && channel==='release-planning' ? 'Plan and align the next release · 12 members' : workspace==='personal' ? 'Private local demo' : 'Company channel · Local demo'}</p></div><div className="actions"><button aria-label="Pin channel" onClick={()=>setNotice('Channel pinning is a demo feature.')}>♧</button><button aria-label="Channel notifications" onClick={()=>setNotice('Notification settings are not connected.')}>♧</button><button aria-label="More channel options" onClick={()=>setNotice('More channel options are coming.')}>•••</button></div></div>
        <div className="thread">{(messages[workspaceKey]?.[channel] ?? []).map((m,i)=><div className="message" key={i}><span className="avatar">{m.author[0]}</span><div><b>{m.author}</b> <small>Today, {i===0?'10:14':'10:18'} AM</small><p>{m.text}</p></div></div>)}
        {workspaceKey==='company' && channel==='release-planning' && <div className="agent-message"><span className="agent-avatar">✕</span><div><b>Atlas</b> <span className="tag">AI</span> <span className="pill">Coordinator</span> <small>Today, 10:20 AM</small><p>Here’s a proposed release plan based on the current scope, merged changes and open items.</p><table><thead><tr><th>Task</th><th>Owner</th><th>Status</th><th>Target</th></tr></thead><tbody>{[['Review scope','Maya','Today, 4:00 PM'],['Validate changes','Engineering','Jan 29'],['Prepare release notes','Atlas (AI)','Jan 30']].map(row=><tr key={row[0]}><td>☑　{row[0]}</td><td>♧　{row[1]}</td><td><span className="tag">Planned</span></td><td>{row[2]}</td></tr>)}</tbody></table><div className="row"><button className="primary" onClick={()=>setNotice('Demo plan selected for review.')}>▷　Review plan</button><button onClick={()=>setSection('Tasks')}>↗　Open in Tasks</button></div></div></div>}</div>
        <form className="composer" onSubmit={send}><button type="button" aria-label="Attach file" onClick={()=>setNotice('Attachments are not connected.')}>＋</button><input aria-label="Message" placeholder={'Message #'+channel+'...'} value={draft} onChange={e=>setDraft(e.target.value)}/><button type="submit" aria-label="Send demo message">➤</button></form></div></> : <div className="placeholder"><h1>{section}</h1><p>This screen is ready for the next frontend contributor.</p><p>Demo workspace: {workspace}</p><button onClick={()=>setSection('Workspaces')}>Return to workspace</button></div>}
      </main>
      {section==='Workspaces' && workspace==='company' && <aside className="right"><h2>Team structure</h2><p>Reporting structure for {department}</p><hr/><h3>⌄　Orchestrator <span className="pill">1</span></h3><div className="person"><span className="agent-avatar">✕</span><div><b>Atlas <span className="tag">AI</span></b><small>{department} orchestrator</small></div></div><hr/><h3>⌄　Managers <span className="pill">1</span></h3><div className="person"><span className="avatar">A</span><div><b>Ahnaf <span className="pill">Manager</span></b><small>{department} Manager</small></div></div><hr/><h3>⌄　Employees <span className="pill">8</span></h3>{['Maya','Rafi','Elena','Karan'].map((n,i)=><div className="person" key={n}><span className="avatar">{n[0]}</span><div><b>{n}</b><small>{i===0?'Senior Software Engineer':i===3?'QA Engineer':'Software Engineer'}</small></div></div>)}<button className="link" onClick={()=>setSection('People')}>+ 4 more</button><hr/><h2>Needs attention <span className="tag">1</span></h2><button className="attention" onClick={()=>setNotice('Approval is available as a demo only.')}>▤　 <b>Approval: Release v2.4 scope</b><small>　　From Atlas　 •　 Due today, 6:00 PM</small></button></aside>}
    </div>}<div className="demo">{available && liveSections.has(section) ? 'Live Tauri backend' : 'Demo data · No accounts connected'}</div>
    <CommandPalette sections={sections} onNavigate={setSection} open={paletteOpen} onClose={()=>setPaletteOpen(false)} />
    <ShortcutsHelp open={shortcutsOpen} onClose={()=>setShortcutsOpen(false)} />
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);

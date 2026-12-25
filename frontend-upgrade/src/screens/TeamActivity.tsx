import { useState } from 'react';
import CommunicationActions from './CommunicationActions';
import maya from '../assets/avatars/maya.png';
import rafi from '../assets/avatars/rafi.png';
import elena from '../assets/avatars/elena.png';
import karan from '../assets/avatars/karan.png';
import ahnaf from '../assets/avatars/ahnaf.png';
import './team-activity.css';

const previewDirectory = [
  { name: 'Maya', image: maya, online: true },
  { name: 'Rafi', image: rafi, online: true },
  { name: 'Elena', image: elena, online: true },
  { name: 'Karan', image: karan, online: false },
  { name: 'Ahnaf', image: ahnaf, online: false },
];

export default function TeamActivity({ onNavigate }: { onNavigate: (page: string) => void }) {
  const [members, setMembers] = useState(previewDirectory.slice(0, 3));
  const [panel, setPanel] = useState<'members' | 'add' | 'history' | null>(null);
  const [chosen, setChosen] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const available = previewDirectory.filter(person => !members.some(member => member.name === person.name));

  function addMember() {
    const person = available.find(item => item.name === chosen);
    if (!person) return;
    setMembers(current => [...current, person]);
    setHistory(current => [`Added ${person.name} to the preview team`, ...current]);
    setChosen('');
    setPanel('members');
  }

  return <main className="team-activity">
    <header>
      <div><h1>Team Activity</h1><p>Team activity and collaboration group</p></div>
      <CommunicationActions members={members} menuLabel="Team settings"
        onContext={() => setPanel(panel === 'members' ? null : 'members')} contextExpanded={panel === 'members'}
        onAdd={() => { setChosen(''); setPanel(panel === 'add' ? null : 'add'); }} addLabel="Add collaborator"
        onHistory={() => setPanel(panel === 'history' ? null : 'history')}
        actions={[
          { label: 'Manage members', run: () => setPanel('members') },
          { label: 'Team preferences', run: () => onNavigate('Workspace settings') },
          { label: 'Open dashboard', run: () => onNavigate('Live dashboard') },
        ]} />
    </header>
    <p className="team-preview-note">Design preview · Sample team · Changes reset when you leave this view.</p>
    {panel && <section className="team-preview-panel" aria-label={panel === 'add' ? 'Add collaborator' : panel === 'history' ? 'Activity history' : 'Team members'}>
      <div className="team-panel-head"><h2>{panel === 'add' ? 'Add collaborator' : panel === 'history' ? 'Activity history' : 'Team members'}</h2>
        <button type="button" onClick={() => setPanel(null)} aria-label="Close panel">×</button></div>
      {panel === 'members' && <ul>{members.map(member => <li key={member.name}>
        <img src={member.image} alt="" /><span>{member.name}</span><small>{member.online ? 'Live' : 'Offline'}</small>
      </li>)}</ul>}
      {panel === 'add' && <form onSubmit={event => { event.preventDefault(); addMember(); }}>
        <label>Collaborator <select value={chosen} onChange={event => setChosen(event.target.value)} required disabled={!available.length}>
          <option value="">{available.length ? 'Choose a sample member' : 'All sample members added'}</option>
          {available.map(person => <option key={person.name} value={person.name}>{person.name}</option>)}
        </select></label>
        <button type="submit" disabled={!chosen}>Add to preview</button>
      </form>}
      {panel === 'history' && (history.length ? <ul>{history.map((entry, index) => <li key={index}>{entry}</li>)}</ul> : <p>No preview activity yet.</p>)}
    </section>}
  </main>;
}

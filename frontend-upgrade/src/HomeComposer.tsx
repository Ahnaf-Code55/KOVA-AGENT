import { useEffect, useRef, useState } from 'react';
import { Icon } from './screens/work-icons';
import { RELAY_MAX_BODY } from './relayChat';

type SpeechResult = { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> };
type SpeechInput = {
  onresult: ((event: SpeechResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechInput;
  webkitSpeechRecognition?: new () => SpeechInput;
};
const commands = ['Relay chat', 'Tasks', 'AI Team', 'Live dashboard', 'Hide bot'];

export default function HomeComposer({ draft, setDraft, onNavigate, onHideBot }: {
  draft: string;
  setDraft: (value: string) => void;
  onNavigate: (page: string) => void;
  onHideBot?: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const speech = useRef<SpeechInput | null>(null);
  const current = useRef(draft);
  current.current = draft;
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState('');
  const [commandsDismissed, setCommandsDismissed] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const query = /^\/[^\s]*$/.test(draft) && !commandsDismissed ? draft.slice(1).toLowerCase() : null;
  const matches = query === null ? [] : commands.filter(page => page.toLowerCase().replaceAll(' ', '').includes(query));
  function chooseCommand(page: string) {
    setDraft('');
    setCommandsDismissed(false);
    if (page === 'Hide bot') { onHideBot?.(); return; }
    onNavigate(page);
  }
  useEffect(() => () => { speech.current?.stop(); }, []);

  function microphone() {
    if (speech.current) { speech.current.stop(); return; }
    const Recognition = (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
    if (!Recognition) { setNotice('Voice input is unavailable in this browser.'); return; }
    const session = new Recognition();
    session.onresult = event => {
      const words = Array.from(event.results).filter(result => result.isFinal).map(result => result[0].transcript).join(' ');
      if (words) setDraft([current.current, words].filter(Boolean).join(' ').slice(0, RELAY_MAX_BODY));
    };
    session.onerror = () => setNotice('Microphone access failed. Check browser permissions.');
    session.onend = () => { speech.current = null; setListening(false); };
    try {
      session.start();
      speech.current = session;
      setListening(true);
      setNotice('');
    } catch { setNotice('Could not start voice input.'); }
  }

  async function addFile(selected?: File) {
    if (!selected) return;
    if (selected.size > RELAY_MAX_BODY) { setNotice('Choose a text file smaller than 8 KB.'); return; }
    try {
      const content = await selected.text();
      if (content.includes('\0')) { setNotice('Only text files can be added to this draft.'); return; }
      const next = [current.current, content].filter(Boolean).join('\n');
      if (next.length > RELAY_MAX_BODY) { setNotice('The file would exceed the message limit.'); return; }
      setDraft(next);
      setNotice('Text added to draft.');
    } catch { setNotice('Could not read the file.'); }
  }

  function submit() {
    if (draft.trim()) onNavigate('Relay chat');
  }

  return <form className="home-composer" onSubmit={event => { event.preventDefault(); submit(); }}>
    <textarea aria-label="Message draft" placeholder="Write a message..." value={draft} maxLength={RELAY_MAX_BODY}
      onChange={event => { setDraft(event.target.value); setCommandsDismissed(false); setCommandIndex(0); }}
      onKeyDown={event => {
        if (event.key === 'Escape') setCommandsDismissed(true);
        if (matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          setCommandIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
          return;
        }
        if (matches.length && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); chooseCommand(matches[commandIndex] ?? matches[0]); return;
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
      }} />
    <div className="home-composer-actions">
      <div className="composer-tools">
        <input ref={file} type="file" accept="text/*,.md,.json,.csv,.ts,.tsx,.js,.py,.yaml,.yml" hidden
          onChange={event => { void addFile(event.target.files?.[0]); event.target.value = ''; }} />
        <button type="button" title="Add text file" aria-label="Add text file" onClick={() => file.current?.click()}><Icon name="plus" size={17}/></button>
      </div>
      <div className="composer-tools composer-right">
        <button type="button" title={listening ? 'Stop microphone' : 'Microphone'} aria-label={listening ? 'Stop microphone' : 'Microphone'} aria-pressed={listening} onClick={microphone}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8"/></svg>
        </button>
      <button className="composer-send" type="submit" disabled={!draft.trim()} title="Continue to Relay chat" aria-label="Continue to Relay chat"><Icon name="send" size={17}/></button>
      </div>
    </div>
    {!!matches.length && <div className="composer-commands" aria-label="Available commands">
      {matches.map((page, index) => <button type="button" key={page} className={index === commandIndex ? 'command-active' : ''}
        onClick={() => chooseCommand(page)}>/{page.toLowerCase().replaceAll(' ', '')}</button>)}
    </div>}
    {notice && <p className="composer-notice" role="status">{notice}</p>}
  </form>;
}

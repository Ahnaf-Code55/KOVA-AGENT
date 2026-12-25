import { useEffect, useRef, useState } from 'react';
import { Attachment01Icon, Globe02Icon } from '@hugeicons/core-free-icons';
import PromptBar from './components/PromptBar';
import './kova-prompt.css';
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

const commands = ['Recent', 'Tasks', 'AI Team', 'Live dashboard', 'Hide bot'];
const commandName = (page: string) => '/' + page.toLowerCase().replaceAll(' ', '');
const sources = [
  { key: 'files', name: 'Text files', description: 'Add a text file to the draft', icon: Attachment01Icon, attach: true },
  { key: 'web', name: 'Web search', description: 'Mention a web search request', icon: Globe02Icon },
];
const models = [
  { key: 'claude-sub', name: 'Claude CLI', tag: 'Subscription' },
  { key: 'codex-sub', name: 'Codex CLI', tag: 'Subscription' },
  { key: 'gemini-sub', name: 'Gemini CLI', tag: 'OAuth' },
  { key: 'opencode-sub', name: 'OpenCode CLI', tag: 'Subscription' },
];
const promptCommands = commands.map(page => ({ key: commandName(page).slice(1), name: commandName(page), description: page }));

export default function HomeComposer({ draft, setDraft, onNavigate, onHideBot, onModelChange, onProviderChange, onEffortChange, onStartSession }: {
  draft: string;
  setDraft: (value: string) => void;
  onNavigate: (page: string) => void;
  onHideBot?: () => void;
  onModelChange?: (name: string) => void;
  onProviderChange?: (id: string) => void;
  onEffortChange?: (effort: string) => void;
  onStartSession?: (message: string) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const fileResult = useRef<((name?: string) => void) | null>(null);
  const contents = useRef(new Map<string, string>());
  const speech = useRef<SpeechInput | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const input = file.current;
    const cancel = () => { fileResult.current?.(); fileResult.current = null; };
    input?.addEventListener('cancel', cancel);
    return () => {
      input?.removeEventListener('cancel', cancel);
      cancel();
      speech.current?.stop();
    };
  }, []);

  function attach(): Promise<string | undefined> {
    return new Promise(resolve => {
      if (!file.current) { resolve(undefined); return; }
      fileResult.current?.();
      fileResult.current = resolve;
      file.current.click();
    });
  }

  async function readFile(selected?: File) {
    const finish = fileResult.current;
    fileResult.current = null;
    if (!selected || !finish) { finish?.(); return; }
    try {
      if (selected.size > RELAY_MAX_BODY) throw new Error('Choose a text file smaller than 8 KB.');
      const text = await selected.text();
      if (text.includes('\0')) throw new Error('Only text files can be added.');
      contents.current.set(selected.name, text);
      setNotice('');
      finish(selected.name);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not read the file.');
      finish();
    }
  }

  function dictate(): Promise<string | undefined> {
    const Recognition = (window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition;
    if (!Recognition) { setNotice('Voice input is unavailable in this browser.'); return Promise.resolve(undefined); }
    return new Promise(resolve => {
      const session = new Recognition();
      let words = '';
      speech.current = session;
      session.onresult = event => {
        words = Array.from(event.results).filter(result => result.isFinal).map(result => result[0].transcript).join(' ');
      };
      session.onerror = () => setNotice('Microphone access failed. Check browser permissions.');
      session.onend = () => { speech.current = null; resolve(words || undefined); };
      try { session.start(); setNotice(''); }
      catch { speech.current = null; setNotice('Could not start voice input.'); resolve(undefined); }
    });
  }

  function send(text: string, attachments: string[]) {
    const command = commands.find(page => commandName(page) === text.trim().toLowerCase());
    if (command && !attachments.length) {
      setDraft('');
      if (command === 'Hide bot') onHideBot?.();
      else onNavigate(command);
      return;
    }
    const message = [text, ...attachments.map(name => contents.current.get(name) ?? '')].filter(Boolean).join('\n');
    if (message.length > RELAY_MAX_BODY) {
      setNotice('The message and attachments exceed the 8 KB limit. Remove a file or shorten the draft.');
      return false;
    }
    setNotice('');
    if (onStartSession) {
      onStartSession(message);
      setDraft('');
      return true;
    }
    setDraft(message);
    onNavigate('Recent');
    return true;
  }

  return <div className="kova-prompt">
    <input ref={file} type="file" accept="text/*,.md,.json,.csv,.ts,.tsx,.js,.py,.yaml,.yml" hidden
      onChange={event => { void readFile(event.target.files?.[0]); event.target.value = ''; }} />
    <PromptBar value={draft} onChange={setDraft} placeholder="Ask anything"
      sources={sources} commands={promptCommands} models={models} efforts={['Low', 'Medium', 'High', 'Extra', 'Max']}
      onSend={(text, detail) => send(text, detail.attachments)} onAttach={attach}
      onDictate={dictate} onStopDictate={() => speech.current?.stop()}
      onModelChange={model => { onModelChange?.(model.name); onProviderChange?.(model.key); }}
      onEffortChange={effort => onEffortChange?.(effort)}
      background="var(--surface)" color="var(--text)" menuBackground="var(--surface)"
      sparkColor="var(--accent)" sparkBoost={1.35} width={540} radius={18} maxRows={5}
      morphDuration={280} squash={0.18} tilt={10} pressScale={0.93} />
    {notice && <p className="composer-notice" role="status">{notice}</p>}
  </div>;
}

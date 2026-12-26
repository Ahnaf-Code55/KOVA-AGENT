const DEFAULT_BASE_URL = 'http://127.0.0.1:48129';
const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/;
const MAX_THREAD_MESSAGES = 60;
const MAX_POLL_ITERATIONS = 120;
const MAX_CONSECUTIVE_POLL_ERRORS = 4;

const statusEl = document.getElementById('status');
const tabLabel = document.getElementById('activeTabTitle');
const liveToggle = document.getElementById('liveToggle');
const daemonInput = document.getElementById('daemonUrl');
const tokenInput = document.getElementById('token');
const repoCwdInput = document.getElementById('repoCwd');
const promptInput = document.getElementById('prompt');
const threadEl = document.getElementById('thread');
const noticeEl = document.getElementById('notice');

let activeRunGen = 0;

function isLoopbackUrl(raw) {
  if (typeof raw !== 'string') return false;
  const match = LOOPBACK_URL_RE.exec(raw);
  if (!match) return false;
  const portStr = match[1];
  const port = Number(portStr);
  if (!Number.isInteger(port) || String(port) !== portStr || port < 1024 || port > 65535) {
    return false;
  }
  try {
    const u = new URL(raw);
    return (
      u.protocol === 'http:' &&
      u.hostname === '127.0.0.1' &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/' &&
      Number(u.port) === port
    );
  } catch {
    return false;
  }
}

function escapeUntrustedText(value) {
  return String(value ?? '').replace(/<(\s*\/?\s*untrusted_browser_data\b)/gi, '&lt;$1');
}

function frameUntrustedBrowserData(text, meta = {}) {
  const lines = [];
  if (meta?.title) lines.push(`Title: ${escapeUntrustedText(meta.title)}`);
  if (meta?.url) lines.push(`URL: ${escapeUntrustedText(meta.url)}`);
  const body = escapeUntrustedText(text);
  if (body) lines.push(body);
  return `<untrusted_browser_data>\n${lines.join('\n')}\n</untrusted_browser_data>`;
}

async function sendMessageSafe(payload) {
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function setStatus(ok, text) {
  statusEl.textContent = text;
  statusEl.dataset.ok = ok ? 'true' : 'false';
}

function appendMessage(cls, text) {
  const empty = threadEl.querySelector('.empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  threadEl.appendChild(el);
  while (threadEl.children.length > MAX_THREAD_MESSAGES) {
    threadEl.firstElementChild.remove();
  }
  threadEl.scrollTop = threadEl.scrollHeight;
  return el;
}

async function refreshTabAndHealth() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabLabel.textContent = tab?.title || tab?.url || 'Active tab';
  } catch {
    tabLabel.textContent = 'Active tab';
  }
  const res = await sendMessageSafe({ type: 'health' });
  setStatus(Boolean(res?.ok), res?.ok ? 'Live' : 'Offline');
}

async function loadState() {
  const local = await chrome.storage.local.get({
    daemonUrl: DEFAULT_BASE_URL,
    repoCwd: '',
    liveControl: false,
  });
  const session = await chrome.storage.session.get({ bearerToken: '', lastError: null });
  daemonInput.value = local.daemonUrl;
  repoCwdInput.value = local.repoCwd;
  liveToggle.checked = Boolean(local.liveControl);
  tokenInput.value = session.bearerToken;
  if (session.lastError?.message) {
    noticeEl.textContent = session.lastError.message;
  }
  await refreshTabAndHealth();
}

liveToggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ liveControl: liveToggle.checked });
  noticeEl.textContent = liveToggle.checked ? 'Live browser control enabled.' : 'Live browser control paused.';
});

document.getElementById('saveBtn').addEventListener('click', async () => {
  const raw = daemonInput.value.trim() || DEFAULT_BASE_URL;
  if (!isLoopbackUrl(raw)) {
    noticeEl.textContent = 'Only http://127.0.0.1:<port> (port 1024–65535, no path/query/fragment) URLs are allowed.';
    return;
  }
  await chrome.storage.local.set({
    daemonUrl: raw.replace(/\/+$/, ''),
    repoCwd: repoCwdInput.value.trim(),
    liveControl: liveToggle.checked,
  });
  await chrome.storage.session.set({ bearerToken: tokenInput.value.trim() });
  noticeEl.textContent = 'Connected settings saved (token in memory only).';
  await refreshTabAndHealth();
});

async function submitAsk(askText, { clearPrompt = false } = {}) {
  const prompt = String(askText ?? '').trim();
  if (!prompt) return;
  const gen = ++activeRunGen;
  const snapRes = await sendMessageSafe({ type: 'snapshot' });
  if (gen !== activeRunGen) return;
  if (!snapRes?.ok || !snapRes.snapshot) {
    noticeEl.textContent = snapRes?.error || 'Could not read active tab.';
    return;
  }
  appendMessage('msg-user', prompt);
  const aiEl = appendMessage('msg-ai', 'Charting…');
  if (clearPrompt) {
    promptInput.value = '';
  }
  const framed = frameUntrustedBrowserData(
    snapRes.snapshot.selection || snapRes.snapshot.text,
    { title: snapRes.snapshot.title, url: snapRes.snapshot.url },
  );
  const body = `${prompt}\n\n${framed}`;
  const sendRes = await sendMessageSafe({ type: 'send_to_kova', prompt: body });
  if (gen !== activeRunGen) return;
  if (!sendRes?.ok || !sendRes.data?.runId) {
    aiEl.classList.add('err');
    aiEl.textContent = sendRes?.error || 'Could not start KOVA run.';
    return;
  }
  const runId = sendRes.data.runId;
  let consecutiveErrors = 0;
  for (let i = 0; i < MAX_POLL_ITERATIONS; i += 1) {
    await new Promise(r => setTimeout(r, 450));
    if (gen !== activeRunGen) return;
    const polled = await sendMessageSafe({ type: 'poll_run', runId });
    if (gen !== activeRunGen) return;
    if (!polled?.ok || !polled.snap) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        aiEl.classList.add('err');
        aiEl.textContent = polled?.error
          ? `Lost connection to KOVA run (${polled.error}).`
          : 'Lost connection to KOVA run after repeated polling errors.';
        return;
      }
      continue;
    }
    consecutiveErrors = 0;
    if (polled.snap.text) aiEl.textContent = polled.snap.text;
    threadEl.scrollTop = threadEl.scrollHeight;
    if (polled.snap.done) {
      if (polled.snap.error) {
        aiEl.classList.add('err');
        aiEl.textContent = polled.snap.error;
      }
      return;
    }
  }
  if (gen === activeRunGen) {
    aiEl.classList.add('err');
    aiEl.textContent = 'Timed out waiting for KOVA response. Check the desktop app for run status.';
  }
}

document.getElementById('sendBtn').addEventListener('click', () => {
  void submitAsk(promptInput.value || 'Summarize this page.', { clearPrompt: true });
});

promptInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void submitAsk(promptInput.value, { clearPrompt: true });
  }
});

document.getElementById('copyBtn').addEventListener('click', async () => {
  const res = await sendMessageSafe({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    noticeEl.textContent = res?.error || 'Could not read tab.';
    return;
  }
  const txt = `${res.snapshot.title}\n${res.snapshot.url}\n\n${res.snapshot.selection || res.snapshot.text}`;
  try {
    await navigator.clipboard.writeText(txt);
    noticeEl.textContent = `Copied ${txt.length.toLocaleString()} chars.`;
  } catch (err) {
    noticeEl.textContent = `Could not copy to clipboard: ${String(err)}`;
  }
});

document.querySelectorAll('.chip').forEach(btn => {
  btn.addEventListener('click', () => {
    void submitAsk(btn.dataset.ask || 'Summarize this page.', { clearPrompt: false });
  });
});

void loadState();

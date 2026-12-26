const statusEl = document.getElementById('status');
const tabLabel = document.getElementById('activeTabTitle');
const liveToggle = document.getElementById('liveToggle');
const daemonInput = document.getElementById('daemonUrl');
const tokenInput = document.getElementById('token');
const repoCwdInput = document.getElementById('repoCwd');
const promptInput = document.getElementById('prompt');
const threadEl = document.getElementById('thread');
const noticeEl = document.getElementById('notice');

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
  threadEl.scrollTop = threadEl.scrollHeight;
  return el;
}

async function refreshTabAndHealth() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabLabel.textContent = tab?.title || tab?.url || 'Active tab';
  const res = await chrome.runtime.sendMessage({ type: 'health' });
  setStatus(Boolean(res?.ok), res?.ok ? 'Live' : 'Offline');
}

async function loadState() {
  const local = await chrome.storage.local.get({
    daemonUrl: 'http://127.0.0.1:48129',
    repoCwd: '',
    liveControl: true,
  });
  const session = await chrome.storage.session.get({ bearerToken: '' });
  daemonInput.value = local.daemonUrl;
  repoCwdInput.value = local.repoCwd;
  liveToggle.checked = Boolean(local.liveControl);
  tokenInput.value = session.bearerToken;
  await refreshTabAndHealth();
}

liveToggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ liveControl: liveToggle.checked });
  noticeEl.textContent = liveToggle.checked ? 'Live browser control enabled.' : 'Live browser control paused.';
});

document.getElementById('saveBtn').addEventListener('click', async () => {
  const raw = daemonInput.value.trim() || 'http://127.0.0.1:48129';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
      noticeEl.textContent = 'Only loopback http://127.0.0.1 URLs are allowed.';
      return;
    }
  } catch {
    noticeEl.textContent = 'Enter a valid loopback URL.';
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

async function submitAsk(askText) {
  const snapRes = await chrome.runtime.sendMessage({ type: 'snapshot' });
  if (!snapRes?.ok || !snapRes.snapshot) {
    noticeEl.textContent = snapRes?.error || 'Could not read active tab.';
    return;
  }
  const prompt = askText.trim();
  if (!prompt) return;
  appendMessage('msg-user', prompt);
  const aiEl = appendMessage('msg-ai', 'Charting…');
  promptInput.value = '';
  const body = `${prompt}\n\nActive tab: ${snapRes.snapshot.title} (${snapRes.snapshot.url})\n\n${snapRes.snapshot.selection || snapRes.snapshot.text}`;
  const sendRes = await chrome.runtime.sendMessage({ type: 'send_to_kova', prompt: body });
  if (!sendRes?.ok || !sendRes.data?.runId) {
    aiEl.classList.add('err');
    aiEl.textContent = sendRes?.error || 'Could not start KOVA run.';
    return;
  }
  const runId = sendRes.data.runId;
  for (let i = 0; i < 120; i += 1) {
    await new Promise(r => setTimeout(r, 450));
    const polled = await chrome.runtime.sendMessage({ type: 'poll_run', runId });
    if (!polled?.ok || !polled.snap) continue;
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
}

document.getElementById('sendBtn').addEventListener('click', () => {
  void submitAsk(promptInput.value || 'Summarize this page.');
});

promptInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void submitAsk(promptInput.value);
  }
});

document.getElementById('copyBtn').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    noticeEl.textContent = res?.error || 'Could not read tab.';
    return;
  }
  const txt = `${res.snapshot.title}\n${res.snapshot.url}\n\n${res.snapshot.selection || res.snapshot.text}`;
  await navigator.clipboard.writeText(txt);
  noticeEl.textContent = `Copied ${txt.length.toLocaleString()} chars.`;
});

document.querySelectorAll('.chip').forEach(btn => {
  btn.addEventListener('click', () => {
    void submitAsk(btn.dataset.ask || 'Summarize this page.');
  });
});

void loadState();

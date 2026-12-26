const DEFAULT_BASE_URL = 'http://127.0.0.1:48129';
const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/;

const statusEl = document.getElementById('status');
const daemonInput = document.getElementById('daemonUrl');
const tokenInput = document.getElementById('token');
const repoCwdInput = document.getElementById('repoCwd');
const promptInput = document.getElementById('prompt');
const noticeEl = document.getElementById('notice');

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

function setNotice(msg) {
  noticeEl.textContent = msg;
}

function setStatus(ok, text) {
  statusEl.textContent = text;
  statusEl.dataset.ok = ok ? 'true' : 'false';
}

async function refreshHealth() {
  const res = await sendMessageSafe({ type: 'health' });
  if (res?.ok) setStatus(true, 'Connected');
  else setStatus(false, 'Offline');
}

async function loadState() {
  const local = await chrome.storage.local.get({ daemonUrl: DEFAULT_BASE_URL, repoCwd: '' });
  const session = await chrome.storage.session.get({ bearerToken: '', lastError: null });
  daemonInput.value = local.daemonUrl;
  repoCwdInput.value = local.repoCwd;
  tokenInput.value = session.bearerToken;
  if (session.lastError?.message) {
    setNotice(session.lastError.message);
  }
  await refreshHealth();
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const raw = daemonInput.value.trim() || DEFAULT_BASE_URL;
  if (!isLoopbackUrl(raw)) {
    setNotice('Only http://127.0.0.1:<port> (port 1024–65535, no path/query/fragment) URLs are allowed.');
    return;
  }
  await chrome.storage.local.set({ daemonUrl: raw.replace(/\/+$/, ''), repoCwd: repoCwdInput.value.trim() });
  await chrome.storage.session.set({ bearerToken: tokenInput.value.trim() });
  setNotice('Saved (token kept in session memory only).');
  await refreshHealth();
});

document.getElementById('testBtn').addEventListener('click', async () => {
  setNotice('Checking daemon…');
  await refreshHealth();
  setNotice(statusEl.dataset.ok === 'true' ? 'Loopback daemon is reachable.' : 'Start the daemon in KOVA WORK Settings.');
});

document.getElementById('copyBtn').addEventListener('click', async () => {
  const res = await sendMessageSafe({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    setNotice(res?.error || 'Could not read active tab.');
    return;
  }
  const text = `${res.snapshot.title}\n${res.snapshot.url}\n\n${res.snapshot.selection || res.snapshot.text}`;
  try {
    await navigator.clipboard.writeText(text);
    setNotice(`Copied ${text.length.toLocaleString()} chars from this tab.`);
  } catch (err) {
    setNotice(`Could not copy to clipboard: ${String(err)}`);
  }
});

document.getElementById('sendBtn').addEventListener('click', async () => {
  const res = await sendMessageSafe({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    setNotice(res?.error || 'Could not read active tab.');
    return;
  }
  const userAsk = promptInput.value.trim() || 'Summarize and extract actionable items from this page.';
  const framed = frameUntrustedBrowserData(
    res.snapshot.selection || res.snapshot.text,
    { title: res.snapshot.title, url: res.snapshot.url },
  );
  const body = `${userAsk}\n\n${framed}`;
  setNotice('Sending to KOVA WORK…');
  const sendRes = await sendMessageSafe({ type: 'send_to_kova', prompt: body });
  if (sendRes?.ok) {
    setNotice('Sent to local KOVA WORK daemon.');
    promptInput.value = '';
  } else {
    setNotice(sendRes?.error || 'Failed to reach KOVA WORK daemon.');
  }
});

document.getElementById('sidePanelBtn')?.addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await chrome.sidePanel?.open?.({ tabId: tab.id });
  } catch {
    // Closing popup regardless of sidePanel availability.
  }
  window.close();
});

void loadState();

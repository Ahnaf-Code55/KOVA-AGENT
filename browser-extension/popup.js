const statusEl = document.getElementById('status');
const daemonInput = document.getElementById('daemonUrl');
const tokenInput = document.getElementById('token');
const repoCwdInput = document.getElementById('repoCwd');
const promptInput = document.getElementById('prompt');
const noticeEl = document.getElementById('notice');

function setNotice(msg) {
  noticeEl.textContent = msg;
}

function setStatus(ok, text) {
  statusEl.textContent = text;
  statusEl.dataset.ok = ok ? 'true' : 'false';
}

async function refreshHealth() {
  const res = await chrome.runtime.sendMessage({ type: 'health' });
  if (res?.ok) setStatus(true, 'Connected');
  else setStatus(false, 'Offline');
}

async function loadState() {
  const local = await chrome.storage.local.get({ daemonUrl: 'http://127.0.0.1:48129', repoCwd: '' });
  const session = await chrome.storage.session.get({ bearerToken: '' });
  daemonInput.value = local.daemonUrl;
  repoCwdInput.value = local.repoCwd;
  tokenInput.value = session.bearerToken;
  await refreshHealth();
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  const raw = daemonInput.value.trim() || 'http://127.0.0.1:48129';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
      setNotice('Only loopback http://127.0.0.1 URLs are allowed.');
      return;
    }
  } catch {
    setNotice('Enter a valid loopback URL.');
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
  const res = await chrome.runtime.sendMessage({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    setNotice(res?.error || 'Could not read active tab.');
    return;
  }
  const text = `${res.snapshot.title}\n${res.snapshot.url}\n\n${res.snapshot.selection || res.snapshot.text}`;
  await navigator.clipboard.writeText(text);
  setNotice(`Copied ${text.length.toLocaleString()} chars from this tab.`);
});

document.getElementById('sendBtn').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'snapshot' });
  if (!res?.ok || !res.snapshot) {
    setNotice(res?.error || 'Could not read active tab.');
    return;
  }
  const userAsk = promptInput.value.trim() || 'Summarize and extract actionable items from this page.';
  const body = `${userAsk}\n\nPage: ${res.snapshot.title} (${res.snapshot.url})\n\n${res.snapshot.selection || res.snapshot.text}`;
  setNotice('Sending to KOVA WORK…');
  const sendRes = await chrome.runtime.sendMessage({ type: 'send_to_kova', prompt: body });
  if (sendRes?.ok) {
    setNotice('Sent to local KOVA WORK daemon.');
    promptInput.value = '';
  } else {
    setNotice(sendRes?.error || 'Failed to reach KOVA WORK daemon.');
  }
});

document.getElementById('sidePanelBtn')?.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) await chrome.sidePanel?.open?.({ tabId: tab.id }).catch(() => {});
  window.close();
});

void loadState();

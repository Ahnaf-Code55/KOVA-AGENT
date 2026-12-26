// KOVA WORK Companion v0.2 — MV3 background service worker + live loopback bridge
// - Talks strictly to loopback http://127.0.0.1:48129.
// - Stores bearer token strictly in chrome.storage.session (memory only).
// - Executes fixed, structured DOM actions (zero eval / zero remote code).

const DEFAULT_BASE_URL = 'http://127.0.0.1:48129';
let pollTimer = null;
let pollBusy = false;

function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch {
    return false;
  }
}

async function getConfig() {
  const local = await chrome.storage.local.get({
    daemonUrl: DEFAULT_BASE_URL,
    workspaceId: 'company',
    provider: 'openrouter-api',
    model: 'anthropic/claude-sonnet-4',
    repoCwd: '',
    liveControl: true,
  });
  const session = await chrome.storage.session.get({ bearerToken: '' });
  const baseUrl = isLoopbackUrl(local.daemonUrl) ? local.daemonUrl.replace(/\/+$/, '') : DEFAULT_BASE_URL;
  return {
    baseUrl,
    workspaceId: local.workspaceId || 'company',
    provider: local.provider || 'openrouter-api',
    model: local.model || 'anthropic/claude-sonnet-4',
    repoCwd: local.repoCwd || '',
    liveControl: Boolean(local.liveControl),
    token: session.bearerToken || '',
  };
}

async function checkDaemonHealth() {
  const { baseUrl } = await getConfig();
  try {
    const res = await fetch(`${baseUrl}/health`, { method: 'GET' });
    return { ok: res.ok, baseUrl, status: res.status };
  } catch (err) {
    return { ok: false, baseUrl, error: String(err) };
  }
}

async function extractActiveTabSnapshot(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const sel = window.getSelection?.()?.toString?.() ?? '';
      const rawText = (document.body?.innerText || '').replace(/\s+\n/g, '\n').trim();
      const inputs = [...document.querySelectorAll('input, textarea, select, button')]
        .slice(0, 30)
        .map(el => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || '',
          name: el.getAttribute('name') || '',
          id: el.id || '',
          text: (el.innerText || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().slice(0, 60),
        }));
      return {
        url: location.href,
        title: document.title,
        selection: sel.slice(0, 4000),
        text: rawText.slice(0, 14000),
        controls: inputs,
      };
    },
  });
  return res?.result ?? null;
}

async function runDomAction(tabId, action) {
  if (!action || typeof action !== 'object') throw new Error('Invalid action');
  if (action.kind === 'open_tab') {
    if (typeof action.url !== 'string' || !isSafeHttpUrl(action.url)) {
      throw new Error('Only safe http/https URLs are allowed');
    }
    const created = await chrome.tabs.create({ url: action.url, active: true });
    return { ok: true, tabId: created.id, url: action.url };
  }
  if (action.kind === 'click' && typeof action.selector === 'string') {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [action.selector],
      func: selector => {
        const el = document.querySelector(selector);
        if (!el) return { ok: false, error: `No element matches ${selector}` };
        el.click();
        return { ok: true, tag: el.tagName.toLowerCase() };
      },
    });
    return res?.result;
  }
  if (action.kind === 'fill' && typeof action.selector === 'string' && typeof action.value === 'string') {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [action.selector, action.value],
      func: (selector, value) => {
        const el = document.querySelector(selector);
        if (!el || !('value' in el)) return { ok: false, error: `No fillable element matches ${selector}` };
        el.focus();
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      },
    });
    return res?.result;
  }
  if (action.kind === 'scroll') {
    const dy = Number.isFinite(action.dy) ? Math.max(-4000, Math.min(4000, action.dy)) : 600;
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [dy],
      func: amount => window.scrollBy({ top: amount, behavior: 'smooth' }),
    });
    return { ok: true, dy };
  }
  throw new Error(`Unsupported DOM action: ${String(action.kind)}`);
}

async function handleBridgeJob(job, cfg) {
  let ok = false;
  let result = null;
  let error = null;
  try {
    if (job.action === 'list_tabs') {
      const tabs = await chrome.tabs.query({});
      result = tabs.map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active }));
      ok = true;
    } else if (job.action === 'snapshot') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab');
      result = await extractActiveTabSnapshot(tab.id);
      ok = true;
    } else if (job.action === 'dom_action') {
      if (job.args?.kind === 'open_tab') {
        result = await runDomAction(0, job.args);
      } else {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error('No active tab');
        result = await runDomAction(tab.id, job.args);
      }
      ok = true;
    } else {
      throw new Error(`Unknown job action: ${job.action}`);
    }
  } catch (err) {
    error = String(err);
  }
  await fetch(`${cfg.baseUrl}/v1/extension/result`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.token}`,
    },
    body: JSON.stringify({ id: job.id, ok, result, error }),
  }).catch(() => {});
}

async function pollLoopTick() {
  if (pollBusy) return;
  pollBusy = true;
  try {
    const cfg = await getConfig();
    if (!cfg.token || !cfg.liveControl) return;
    const res = await fetch(`${cfg.baseUrl}/v1/extension/poll`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => ({}));
    if (data?.job?.id) {
      await handleBridgeJob(data.job, cfg);
    }
  } catch {
    // Daemon offline or sleeping — retry softly next tick.
  } finally {
    pollBusy = false;
  }
}

function ensurePollTimer() {
  if (pollTimer !== null) return;
  pollTimer = setInterval(() => { void pollLoopTick(); }, 900);
}

ensurePollTimer();

async function sendToKova(prompt) {
  const { baseUrl, token, workspaceId, provider, model, repoCwd } = await getConfig();
  if (!token) {
    return { ok: false, error: 'Save your daemon bearer token first.' };
  }
  const res = await fetch(`${baseUrl}/v1/runs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      workspaceId,
      provider,
      model,
      repoCwd,
      prompt: String(prompt).slice(0, 24000),
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return { ok: false, error: err.error || `Daemon returned HTTP ${res.status}` };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: true, data };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'kova-open-sidepanel',
      title: 'Open KOVA WORK side panel',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'kova-send-page',
      title: 'Send page to KOVA WORK',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'kova-send-selection',
      title: 'Send selection to KOVA WORK',
      contexts: ['selection'],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'kova-open-sidepanel') {
    await chrome.sidePanel?.open?.({ tabId: tab.id }).catch(() => {});
  } else if (info.menuItemId === 'kova-send-selection' && info.selectionText) {
    await sendToKova(`Context from ${tab.url || 'browser tab'}:\n\n${info.selectionText}`);
  } else if (info.menuItemId === 'kova-send-page') {
    const snap = await extractActiveTabSnapshot(tab.id).catch(() => null);
    if (snap) {
      await sendToKova(`Summarize and help with this page (${snap.title} — ${snap.url}):\n\n${snap.text}`);
    }
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      ensurePollTimer();
      if (msg?.type === 'health') {
        sendResponse(await checkDaemonHealth());
      } else if (msg?.type === 'snapshot') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) return sendResponse({ ok: false, error: 'No active tab' });
        const snap = await extractActiveTabSnapshot(tab.id);
        sendResponse({ ok: true, snapshot: snap });
      } else if (msg?.type === 'list_tabs') {
        const tabs = await chrome.tabs.query({});
        sendResponse({ ok: true, tabs: tabs.map(t => ({ id: t.id, title: t.title, url: t.url, active: t.active })) });
      } else if (msg?.type === 'dom_action') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) return sendResponse({ ok: false, error: 'No active tab' });
        sendResponse(await runDomAction(tab.id, msg.action));
      } else if (msg?.type === 'send_to_kova') {
        sendResponse(await sendToKova(msg.prompt || ''));
      } else if (msg?.type === 'poll_run') {
        const cfg = await getConfig();
        if (!cfg.token) return sendResponse({ ok: false, error: 'Save your daemon bearer token first.' });
        const res = await fetch(`${cfg.baseUrl}/v1/runs/${encodeURIComponent(msg.runId)}`, {
          headers: { Authorization: `Bearer ${cfg.token}` },
        });
        if (!res.ok) return sendResponse({ ok: false, error: `HTTP ${res.status}` });
        sendResponse({ ok: true, snap: await res.json() });
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
  })();
  return true;
});

// KOVA WORK Companion — MV3 background service worker
// Security model:
// - Talks strictly to loopback http://127.0.0.1:<port>.
// - Stores bearer token in chrome.storage.session (memory only; never synced).
// - Executes fixed, structured DOM actions via chrome.scripting (no eval/remote code).

const DEFAULT_BASE_URL = 'http://127.0.0.1:48125';

function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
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
  });
  const session = await chrome.storage.session.get({ bearerToken: '' });
  const baseUrl = isLoopbackUrl(local.daemonUrl) ? local.daemonUrl.replace(/\/+$/, '') : DEFAULT_BASE_URL;
  return {
    baseUrl,
    workspaceId: local.workspaceId || 'company',
    provider: local.provider || 'openrouter-api',
    model: local.model || 'anthropic/claude-sonnet-4',
    repoCwd: local.repoCwd || '',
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
      const inputs = [...document.querySelectorAll('input, textarea, select')]
        .slice(0, 20)
        .map(el => ({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute('type') || '',
          name: el.getAttribute('name') || '',
          id: el.id || '',
          placeholder: el.getAttribute('placeholder') || '',
        }));
      return {
        url: location.href,
        title: document.title,
        selection: sel.slice(0, 4000),
        text: rawText.slice(0, 16000),
        inputs,
      };
    },
  });
  return res?.result ?? null;
}

async function runDomAction(tabId, action) {
  if (!action || typeof action !== 'object') throw new Error('Invalid action');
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

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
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

async function sendToKova(prompt) {
  const { baseUrl, token, workspaceId, provider, model, repoCwd } = await getConfig();
  if (!token) {
    return { ok: false, error: 'Save your daemon bearer token in the popup first.' };
  }
  const res = await fetch(`${baseUrl}/v1/runs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      workspace_id: workspaceId,
      provider,
      model,
      repo_cwd: repoCwd,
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

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'kova-send-selection' && info.selectionText) {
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
      } else {
        sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
  })();
  return true;
});

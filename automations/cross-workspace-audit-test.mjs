// Cross-workspace data-leak repro for Issue #111 (Saif slice).
//
// Creates two throwaway workspaces (audit-a-111 / audit-b-111), seeds them
// with distinct marker data through real Tauri IPC commands, then verifies:
//   - backend isolation for people/messages/meetings/ai_team/usage/history/
//     team_members/relay (same IDs in both workspaces, cross-reads must miss);
//   - invalid workspace ids are rejected;
//   - frontend screens (People/Meetings/AI Team/Overview) show only the
//     active workspace's markers after UI switching, including a rapid
//     A -> B switch stale-flash sample on People.
//
// Requires the debug kova-agent app running with the Vite dev page on
// 127.0.0.1:5173 and WebView2 remote debugging on 9222 (same setup as
// automations/e2e-cdp-driver.mjs):
//   node automations/cross-workspace-audit-test.mjs [report.json]
//
// Seeded rows live in the local app databases; clean up afterwards by
// deleting rows for workspace_id audit-a-111/audit-b-111 and removing those
// entries from workspaces.json (see automations/CROSS-WORKSPACE-AUDIT.md).
import fs from "node:fs";

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const OUT_PATH = process.argv[2];
const WS_A = "audit-a-111";
const WS_B = "audit-b-111";
const NAME_A = "Audit A 111";
const NAME_B = "Audit B 111";
const M = {
  personA: "WS-A-ONLY-PERSON-111",
  personB: "WS-B-ONLY-PERSON-111",
  msgA: "WS-A-ONLY-MSG-111",
  msgB: "WS-B-ONLY-MSG-111",
  meetingA: "WS-A-ONLY-MEETING-111",
  meetingB: "WS-B-ONLY-MEETING-111",
  agentA: "WS-A-ONLY-AGENT-111",
  agentB: "WS-B-ONLY-AGENT-111",
  modelA: "WS-A-ONLY-MODEL-111",
  modelB: "WS-B-ONLY-MODEL-111",
  historyA: "WS-A-ONLY-HISTORY-111",
  historyB: "WS-B-ONLY-HISTORY-111",
  relayA: "WS-A-ONLY-RELAY-111",
  relayB: "WS-B-ONLY-RELAY-111",
};
const ROOM = "audit-room-111";

const report = { issue: 111, startedAt: new Date().toISOString(), checks: [], result: "FAIL" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function record(area, check, pass, detail = "") {
  report.checks.push({ area, check, pass: Boolean(pass), detail: String(detail).slice(0, 300) });
  console.log(`${pass ? "PASS" : "FAIL"}  [${area}] ${check}${detail ? ` — ${String(detail).slice(0, 160)}` : ""}`);
}
const has = (haystack, needle) => JSON.stringify(haystack ?? null).includes(needle);

async function main() {
  const pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
  const page = pages.find((x) => x.type === "page" && x.webSocketDebuggerUrl);
  if (!page) throw new Error("KOVA WebView2 CDP page not found");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
    }
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("CDP connect")));
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable");
  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (res.exceptionDetails) throw new Error("JS exception: " + (res.exceptionDetails.exception?.description || res.exceptionDetails.text));
    return res.result?.value;
  }
  const invokeTry = async (cmd, args = {}) => {
    try {
      const wrapped = await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then((v) => ({ __ok: true, v })).catch((e) => ({ __ok: false, e: String(e) }))`);
      if (wrapped && wrapped.__ok === false) return { ok: false, error: String(wrapped.e).slice(0, 400) };
      return { ok: true, value: wrapped?.v };
    } catch (e) { return { ok: false, error: String(e).slice(0, 400) }; }
  };
  const invoke = async (cmd, args = {}) => { const r = await invokeTry(cmd, args); if (!r.ok) throw new Error(`${cmd} failed: ${r.error}`); return r.value; };
  {
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      try { ready = (await evaluate("typeof window.__TAURI_INTERNALS__")) === "object"; } catch { ready = false; }
      if (ready) break;
      await sleep(250);
    }
    if (!ready) throw new Error("__TAURI_INTERNALS__ not ready");
  }
  const bodyText = () => evaluate("(document.body.innerText || '')");
  const clickButtonByText = async (label) => evaluate(`(() => {
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const btn = Array.from(document.querySelectorAll('button')).find((b) => clean(b.innerText).includes(${JSON.stringify(label)}));
      if (!btn) return { found: false, candidates: Array.from(document.querySelectorAll('button')).map((b) => clean(b.innerText)).filter(Boolean).slice(0, 25) };
      btn.click();
      return { found: true, text: clean(btn.innerText) };
    })()`);

  // ---- Setup: throwaway workspaces ----
  const initial = await invoke("workspace_list");
  report.initialActiveId = initial.activeId;
  for (const [id, name, kind] of [[WS_A, NAME_A, "company"], [WS_B, NAME_B, "personal"]]) {
    if (!(initial.workspaces || []).some((w) => w.id === id)) {
      await invoke("workspace_create", { id, name, kind });
    }
  }

  // ---- Seed both workspaces (same person/agent ids, different markers) ----
  await invoke("people_upsert", { workspaceId: WS_A, id: "audit-person", name: M.personA, role: "Audit A", channel: "internal" });
  await invoke("people_upsert", { workspaceId: WS_B, id: "audit-person", name: M.personB, role: "Audit B", channel: "internal" });
  await invoke("messages_send", { workspaceId: WS_A, personId: "audit-person", body: M.msgA });
  await invoke("messages_send", { workspaceId: WS_B, personId: "audit-person", body: M.msgB });
  const meetingA = await invoke("meetings_create", { workspaceId: WS_A, title: M.meetingA, participants: [] });
  const meetingB = await invoke("meetings_create", { workspaceId: WS_B, title: M.meetingB, participants: [] });
  const agentInput = (name, role) => ({
    id: "audit-agent", name, role, kind: "employee", department: "Audit", icon: "search",
    provider: "AuditProvider", device: "AuditDevice", online: true, status: "Ready",
    permissions: "Read-only", budget: "$1.00", approvals: "Required", actionLabel: "Audit", memory: [],
  });
  await invoke("ai_team_upsert", { workspaceId: WS_A, agent: agentInput(M.agentA, "Audit A role") });
  await invoke("ai_team_upsert", { workspaceId: WS_B, agent: agentInput(M.agentB, "Audit B role") });
  await invoke("usage_record", { workspaceId: WS_A, agentId: "audit-agent", model: M.modelA, inputTokens: 1111, outputTokens: 222, cacheReadTokens: 333, costUsd: 0.11 });
  await invoke("usage_record", { workspaceId: WS_B, agentId: "audit-agent", model: M.modelB, inputTokens: 4444, outputTokens: 555, cacheReadTokens: 666, costUsd: 0.44 });
  await invoke("history_add", { workspaceId: WS_A, agentId: "audit-agent", text: M.historyA });
  await invoke("history_add", { workspaceId: WS_B, agentId: "audit-agent", text: M.historyB });

  // ---- Backend isolation checks ----
  const peopleA = await invoke("people_list", { workspaceId: WS_A });
  const peopleB = await invoke("people_list", { workspaceId: WS_B });
  record("backend/people", "A list has A marker, not B", has(peopleA, M.personA) && !has(peopleA, M.personB), JSON.stringify(peopleA.map((p) => p.name)));
  record("backend/people", "B list has B marker, not A", has(peopleB, M.personB) && !has(peopleB, M.personA), JSON.stringify(peopleB.map((p) => p.name)));

  const msgsA = await invoke("messages_list", { workspaceId: WS_A, personId: "audit-person" });
  const msgsB = await invoke("messages_list", { workspaceId: WS_B, personId: "audit-person" });
  record("backend/messages", "A messages isolated", has(msgsA, M.msgA) && !has(msgsA, M.msgB));
  record("backend/messages", "B messages isolated", has(msgsB, M.msgB) && !has(msgsB, M.msgA));

  const meetingsA = await invoke("meetings_list", { workspaceId: WS_A });
  const meetingsB = await invoke("meetings_list", { workspaceId: WS_B });
  record("backend/meetings", "A meetings isolated", has(meetingsA, M.meetingA) && !has(meetingsA, M.meetingB));
  record("backend/meetings", "B meetings isolated", has(meetingsB, M.meetingB) && !has(meetingsB, M.meetingA));
  const crossNote = await invokeTry("meetings_add_note", { workspaceId: WS_B, meetingId: meetingA.id, note: "cross-write attempt" });
  record("backend/meetings", "cross-workspace add_note does not update A meeting", crossNote.ok && crossNote.value === false, JSON.stringify(crossNote));

  const agentsA = await invoke("ai_team_list", { workspaceId: WS_A });
  const agentsB = await invoke("ai_team_list", { workspaceId: WS_B });
  record("backend/ai_team", "same agent id isolated per workspace (A)", has(agentsA, M.agentA) && !has(agentsA, M.agentB));
  record("backend/ai_team", "same agent id isolated per workspace (B)", has(agentsB, M.agentB) && !has(agentsB, M.agentA));

  const usageA = await invoke("usage_list", { workspaceId: WS_A, limit: 50 });
  const usageB = await invoke("usage_list", { workspaceId: WS_B, limit: 50 });
  const summaryA = await invoke("usage_summary", { workspaceId: WS_A });
  const summaryB = await invoke("usage_summary", { workspaceId: WS_B });
  record("backend/usage", "A usage list isolated", has(usageA, M.modelA) && !has(usageA, M.modelB));
  record("backend/usage", "B usage list isolated", has(usageB, M.modelB) && !has(usageB, M.modelA));
  record("backend/usage", "A summary totals only A models", has(summaryA, M.modelA) && !has(summaryA, M.modelB), JSON.stringify(Object.keys(summaryA.byModel || {})));
  record("backend/usage", "B summary totals only B models", has(summaryB, M.modelB) && !has(summaryB, M.modelA), JSON.stringify(Object.keys(summaryB.byModel || {})));

  const histA = await invoke("history_list", { workspaceId: WS_A, agentId: "audit-agent" });
  const histB = await invoke("history_list", { workspaceId: WS_B, agentId: "audit-agent" });
  record("backend/history", "A history isolated (workspace_id filter)", has(histA, M.historyA) && !has(histA, M.historyB));
  record("backend/history", "B history isolated (workspace_id filter)", has(histB, M.historyB) && !has(histB, M.historyA));

  const teamA = await invoke("team_list_members", { workspaceId: WS_A });
  const teamB = await invoke("team_list_members", { workspaceId: WS_B });
  record("backend/team_members", "team members scoped (both audit workspaces listed without error)", Array.isArray(teamA) && Array.isArray(teamB), `counts A=${teamA.length} B=${teamB.length}`);

  // Relay: same room id in both workspaces.
  const relayStart = await invoke("relay_start", { port: 48120 });
  await invoke("relay_send_message", { workspaceId: WS_A, roomId: ROOM, sender: "audit", body: M.relayA });
  await invoke("relay_send_message", { workspaceId: WS_B, roomId: ROOM, sender: "audit", body: M.relayB });
  const relayA = await invoke("relay_list_messages", { workspaceId: WS_A, roomId: ROOM });
  const relayB = await invoke("relay_list_messages", { workspaceId: WS_B, roomId: ROOM });
  const roomsA = await invoke("relay_list_rooms", { workspaceId: WS_A });
  record("backend/relay", "same room id isolated per workspace (A)", has(relayA, M.relayA) && !has(relayA, M.relayB) && roomsA.includes(ROOM));
  record("backend/relay", "same room id isolated per workspace (B)", has(relayB, M.relayB) && !has(relayB, M.relayA));
  await invoke("relay_stop");

  // Invalid workspace ids must be rejected, not treated as empty/default.
  for (const [area, cmd, args] of [
    ["backend/invalid-id", "people_list", { workspaceId: "../escape" }],
    ["backend/invalid-id", "usage_list", { workspaceId: "" }],
    ["backend/invalid-id", "ai_team_list", { workspaceId: "a/b" }],
    ["backend/invalid-id", "history_list", { workspaceId: "../escape" }],
    ["backend/invalid-id", "team_list_members", { workspaceId: "a/b" }],
  ]) {
    const r = await invokeTry(cmd, args);
    record(area, `${cmd} rejects invalid workspace id`, !r.ok, r.ok ? "unexpectedly ok" : r.error);
  }

  // ---- Frontend screens: switch via UI, check visible markers ----
  // Shell layout (v0.8.13): left rail groups by aria-label; sidebar items per group:
  //   Workspace: KOVA Agent/Report | Communications: Relay chat/People/Agents/Meetings/Webhook server
  //   Work: Tasks/AI Team | Operations: Live dashboard/Governor/Evals/Audit log/Diagnostics
  //   Settings: Workspace settings/Checkpoints/Vault (switcher is a <select> there).
  const RAIL_GROUPS = ["Workspace", "Communications", "Work", "Operations", "Settings"];
  async function clickRail(group) {
    return evaluate(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === ${JSON.stringify(group)});
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }
  async function clickSidebar(label) {
    return evaluate(`(() => {
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const b = Array.from(document.querySelectorAll('button.sidebar-item')).find((x) => clean(x.innerText).includes(${JSON.stringify(label)}));
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }
  async function waitForSidebarItem(label, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const items = await evaluate(`Array.from(document.querySelectorAll('button.sidebar-item')).map((b) => (b.innerText || '').replace(/\\s+/g, ' ').trim())`).catch(() => []);
      if ((items || []).some((t) => t.includes(label))) return items;
      await sleep(200);
    }
    return null;
  }
  async function navToScreen(label) {
    if (await clickSidebar(label)) { await sleep(450); return true; }
    // Rail group switches re-render the sidebar asynchronously (and lag under
    // load); poll for the item after each rail click instead of fixed sleeps.
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const group of RAIL_GROUPS) {
        await clickRail(group);
        const items = await waitForSidebarItem(label, 3000);
        if (items && await clickSidebar(label)) { await sleep(450); return true; }
      }
    }
    const candidates = await evaluate(`Array.from(document.querySelectorAll('button.sidebar-item')).map((b) => (b.innerText || '').replace(/\\s+/g, ' ').trim())`).catch(() => null);
    console.log(`navToScreen(${label}) FAILED; sidebar candidates: ${JSON.stringify(candidates)}`);
    return false;
  }
  async function findWorkspaceSelect(targetId) {
    return evaluate(`(() => {
      const selects = Array.from(document.querySelectorAll('select'));
      const select = selects.find((s) => Array.from(s.options).some((o) => o.value === ${JSON.stringify(targetId)}));
      return select ? { found: true, value: select.value, options: Array.from(select.options).map((o) => o.value) } : { found: false, options: selects.map((s) => Array.from(s.options).map((o) => o.value)) };
    })()`);
  }
  async function waitInternals() {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      try { if ((await evaluate("typeof window.__TAURI_INTERNALS__")) === "object") return true; } catch {}
      await sleep(250);
    }
    return false;
  }
  async function switchViaUi(targetId, targetName, settleMs = 750) {
    await navToScreen("Workspace settings");
    await sleep(400);
    // Close the create-workspace form if a previous run left it open.
    await evaluate(`(() => {
      const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const btn = Array.from(document.querySelectorAll('button')).find((b) => clean(b.innerText) === 'Cancel' && b.getAttribute('aria-expanded') === 'true');
      if (btn) btn.click();
      return Boolean(btn);
    })()`);
    await sleep(250);
    if (!(await findWorkspaceSelect(targetId)).found) {
      // Switcher snapshot was loaded before the throwaway workspaces existed; reload to refresh it.
      await evaluate("location.reload()");
      await sleep(1200);
      await waitInternals();
      await navToScreen("Workspace settings");
      await sleep(500);
    }
    const dispatched = await evaluate(`(() => {
      const select = Array.from(document.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.value === ${JSON.stringify(targetId)}));
      if (!select) return { found: false };
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
      setter.call(select, ${JSON.stringify(targetId)});
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return { found: true, value: select.value };
    })()`);
    if (settleMs > 0) await sleep(settleMs);
    return { ok: Boolean(dispatched?.found), dispatched };
  }

  const screenChecks = [
    { nav: "People", ownA: M.personA, ownB: M.personB },
    { nav: "Meetings", ownA: M.meetingA, ownB: M.meetingB },
    { nav: "AI Team", ownA: M.agentA, ownB: M.agentB },
  ];
  for (const wsInfo of [
    { id: WS_A, name: NAME_A, own: (s) => s.ownA, other: (s) => s.ownB },
    { id: WS_B, name: NAME_B, own: (s) => s.ownB, other: (s) => s.ownA },
  ]) {
    const sw = await switchViaUi(wsInfo.id, wsInfo.name);
    record("frontend/switch", `UI switch to ${wsInfo.name}`, sw.ok, JSON.stringify(sw).slice(0, 200));
    const activeNow = await invoke("workspace_list").catch(() => null);
    record("frontend/switch", `active workspace is ${wsInfo.id} after UI switch`, activeNow?.activeId === wsInfo.id, `activeId=${activeNow?.activeId}`);
    for (const s of screenChecks) {
      const nav = await navToScreen(s.nav);
      await sleep(800);
      const text = await bodyText();
      record("frontend/screen", `${s.nav} in ${wsInfo.id}: own marker visible, other workspace marker absent`,
        Boolean(nav) && text.includes(wsInfo.own(s)) && !text.includes(wsInfo.other(s)),
        `navFound=${nav}`);
    }
    const ov = await navToScreen("KOVA Agent");
    await sleep(700);
    const ovText = await bodyText();
    const otherMarkers = [M.personA, M.personB, M.meetingA, M.meetingB, M.agentA, M.agentB].filter((m) => m !== wsInfo.own(screenChecks[0]) && m !== wsInfo.own(screenChecks[1]) && m !== wsInfo.own(screenChecks[2]));
    record("frontend/screen", `Overview (KOVA Agent) in ${wsInfo.id}: no other-workspace seed markers visible`, Boolean(ov) && otherMarkers.every((m) => !ovText.includes(m)), `navFound=${ov}`);
  }

  // ---- Rapid A -> B -> A stale-flash sample on People ----
  await switchViaUi(WS_A, NAME_A);
  await navToScreen("People");
  await sleep(800);
  await switchViaUi(WS_B, NAME_B, 0);
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const t = await bodyText();
    samples.push({ includesA: t.includes(M.personA), includesB: t.includes(M.personB) });
    await sleep(140);
  }
  await navToScreen("People");
  await sleep(800);
  const settled = await bodyText();
  record("frontend/rapid-switch", "People A->B: no stale A marker in first samples, B settles",
    samples.every((s) => !s.includesA) && settled.includes(M.personB) && !settled.includes(M.personA),
    JSON.stringify(samples));
  report.rapidSamples = samples;

  // Restore original active workspace (best effort).
  try { await switchViaUi(initial.activeId || "company", initial.active?.name || "Company"); } catch {}
  try { await invoke("workspace_switch", { id: initial.activeId || "company" }); } catch {}

  report.result = report.checks.every((c) => c.pass) ? "PASS" : "FAIL";
  report.passed = report.checks.filter((c) => c.pass).length;
  report.total = report.checks.length;
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ result: report.result, passed: report.passed, total: report.total }, null, 2));
  try { ws.close(); } catch {}
  if (report.result !== "PASS") process.exitCode = 1;
}

main().catch((err) => {
  report.error = String(err?.stack || err);
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.error("audit error:", err);
  process.exit(1);
});

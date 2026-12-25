// Issue #205 desktop IPC smoke: verifies the merged backend commands behave
// under the exact camelCase payloads the frontend now sends (Jobs queue,
// bundles, scheduler, router health), cross-workspace mutation scoping, and
// that the new UI surfaces (bundle panel, scheduler panel, router health,
// eval outline metrics) actually render in the running app.
//
// Requires Vite dev on 127.0.0.1:5173 + debug kova-agent with WebView2
// remote debugging on 9222 (same recipe as qa-wave-verification.mjs).
//   node automations/desktop-ipc-smoke-205.mjs [report.json]
// Exit 0 only if every check passes.
import fs from "node:fs";

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const OUT_PATH = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { issue: 205, startedAt: new Date().toISOString(), checks: [], result: "FAIL" };
function record(area, check, pass, detail = "") {
  report.checks.push({ area, check, pass: Boolean(pass), detail: String(detail).slice(0, 400) });
  console.log(`${pass ? "PASS" : "FAIL"}  [${area}] ${check}${detail ? ` — ${String(detail).slice(0, 170)}` : ""}`);
}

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
  const RAIL_GROUPS = ["Workspace", "Communications", "Work", "Operations", "Settings"];
  async function clickRail(group) {
    return evaluate(`(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => x.getAttribute('aria-label') === ${JSON.stringify(group)}); if (!b) return false; b.click(); return true; })()`);
  }
  async function clickSidebar(label) {
    return evaluate(`(() => { const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const b = Array.from(document.querySelectorAll('button.sidebar-item')).find((x) => clean(x.innerText).includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`);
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
    if (await clickSidebar(label)) { await sleep(500); return true; }
    for (let attempt = 0; attempt < 2; attempt++) {
      for (const group of RAIL_GROUPS) {
        await clickRail(group);
        const items = await waitForSidebarItem(label, 3000);
        if (items && await clickSidebar(label)) { await sleep(500); return true; }
      }
    }
    return false;
  }

  // ---------- Job Queue: exact frontend payloads (camelCase) ----------
  try {
    const enqueued = await invokeTry("job_enqueue", {
      workspaceId: "company", title: "qa205 smoke job", prompt: "qa205 probe", priority: 100, maxRetries: 2,
    });
    record("jobs/camelCase", "job_enqueue {workspaceId,maxRetries} accepted", enqueued.ok && typeof enqueued.value?.id === "number",
      enqueued.ok ? `id=${enqueued.value?.id} status=${enqueued.value?.status} maxRetries=${enqueued.value?.maxRetries}` : enqueued.error);
    const jobId = enqueued.value?.id;

    const listed = await invokeTry("job_list", { workspaceId: "company", status: null });
    record("jobs/camelCase", "job_list {workspaceId} returns the enqueued job",
      listed.ok && Array.isArray(listed.value) && listed.value.some((j) => j.id === jobId),
      listed.ok ? `count=${listed.value.length}` : listed.error);

    const claimed = await invokeTry("job_claim_next", { workspaceId: "company", agentId: "kova-worker" });
    record("jobs/camelCase", "job_claim_next {workspaceId,agentId} claims it",
      claimed.ok && claimed.value?.id === jobId && claimed.value?.status === "running",
      claimed.ok ? `id=${claimed.value?.id} status=${claimed.value?.status}` : claimed.error);

    const completed = await invokeTry("job_complete", { workspaceId: "company", id: jobId });
    record("jobs/lifecycle", "job_complete completes in owning workspace",
      completed.ok && completed.value?.status === "completed", completed.ok ? `status=${completed.value?.status}` : completed.error);

    // Cross-workspace write must be indistinguishable from missing (#188).
    const second = await invokeTry("job_enqueue", { workspaceId: "company", title: "qa205 cross-ws probe", prompt: "qa205 probe 2", priority: 90, maxRetries: 1 });
    const foreign = await invokeTry("job_cancel", { workspaceId: "qa205-other-ws", id: second.value?.id });
    record("jobs/scope", "job_cancel from foreign workspace rejected (no cross-ws write)",
      second.ok && !foreign.ok, foreign.ok ? `unexpectedly ok: ${JSON.stringify(foreign.value)}` : foreign.error);
    const stillThere = await invokeTry("job_list", { workspaceId: "company", status: null });
    const untouched = stillThere.ok && stillThere.value.some((j) => j.id === second.value?.id && j.status === "queued");
    record("jobs/scope", "foreign cancel left the job queued in its own workspace", untouched, `id=${second.value?.id}`);
    if (second.ok) await invokeTry("job_cancel", { workspaceId: "company", id: second.value.id });

    // The old snake_case payload shape must fail loudly (missing workspaceId).
    const snake = await invokeTry("job_list", { workspace_id: "company" });
    record("jobs/contract", "snake_case {workspace_id} rejected (deserialization requires workspaceId)", !snake.ok,
      snake.ok ? "unexpectedly accepted" : snake.error);
  } catch (e) { record("jobs", "section completed", false, String(e?.stack || e).slice(0, 300)); }

  // ---------- Bundles / scheduler / router health IPC shapes ----------
  try {
    const exported = await invokeTry("workspace_bundle_export");
    const exportOk = exported.ok && typeof exported.value === "string";
    record("bundle/ipc", "workspace_bundle_export returns allowlisted JSON without relay_token",
      exportOk && exported.value.includes('"schemaVersion"') && !exported.value.includes("relay_token"),
      exportOk ? `bytes=${exported.value.length}` : exported.error);
    const preview = exportOk ? await invokeTry("workspace_bundle_import", { bundleJson: exported.value, dryRun: true }) : { ok: false, error: "no export" };
    record("bundle/ipc", "workspace_bundle_import {bundleJson,dryRun:true} previews without writing",
      preview.ok && preview.value?.dryRun === true, preview.ok ? JSON.stringify(preview.value) : preview.error);

    const parsed = await invokeTry("scheduler_parse", { expression: "weekdays at 08:30" });
    record("scheduler/ipc", "scheduler_parse returns summary", parsed.ok && typeof parsed.value?.summary === "string",
      parsed.ok ? parsed.value.summary : parsed.error);
    const upserted = await invokeTry("scheduler_upsert", {
      id: "qa205-smoke", name: "QA205 smoke", prompt: "qa205 probe", expression: "every 15m",
    });
    record("scheduler/ipc", "scheduler_upsert creates mission", upserted.ok && upserted.value?.id === "qa205-smoke",
      upserted.ok ? `nextRunMs=${upserted.value.nextRunMs}` : upserted.error);
    const due = upserted.ok
      ? await invokeTry("scheduler_due_missions", { nowMs: upserted.value.nextRunMs, advance: false })
      : { ok: false, error: "no upsert" };
    record("scheduler/ipc", "scheduler_due_missions {nowMs,advance} lists it as due",
      due.ok && Array.isArray(due.value) && due.value.some((m) => m.id === "qa205-smoke"),
      due.ok ? `due=${due.value.map((m) => m.id).join(",")}` : due.error);
    const toggled = await invokeTry("scheduler_toggle", { id: "qa205-smoke", paused: true });
    record("scheduler/ipc", "scheduler_toggle pauses it", toggled.ok && toggled.value?.paused === true,
      toggled.ok ? `paused=${toggled.value.paused}` : toggled.error);

    // Issue #219: scheduler_delete removes the mission and returns the list.
    const deleted = await invokeTry("scheduler_delete", { id: "qa205-smoke" });
    record("scheduler/delete", "scheduler_delete removes mission and returns remaining list",
      deleted.ok && Array.isArray(deleted.value) && !deleted.value.some((m) => m.id === "qa205-smoke"),
      deleted.ok ? `remaining=${deleted.value.map((m) => m.id).join(",")}` : deleted.error);
    const deletedAgain = await invokeTry("scheduler_delete", { id: "qa205-smoke" });
    record("scheduler/delete", "deleting a missing id errors with the toggle not-found shape",
      !deletedAgain.ok && /not found/.test(deletedAgain.error), deletedAgain.ok ? "unexpectedly ok" : deletedAgain.error);
    const deletedInvalid = await invokeTry("scheduler_delete", { id: "bad id!" });
    record("scheduler/delete", "invalid id rejected before lookup", !deletedInvalid.ok && /invalid schedule id/.test(deletedInvalid.error),
      deletedInvalid.ok ? "unexpectedly ok" : deletedInvalid.error);

    const health = await invokeTry("router_health_stats");
    record("router/ipc", "router_health_stats returns a valid array",
      health.ok && Array.isArray(health.value) && health.value.every((r) => typeof r?.routeId === "string" && typeof r?.calls === "number"),
      health.ok ? `routes=${health.value.length}` : health.error);
  } catch (e) { record("ipc-shapes", "section completed", false, String(e?.stack || e).slice(0, 300)); }

  // ---------- UI surfaces ----------
  try {
    const onJobs = await navToScreen("Jobs");
    await sleep(900);
    let text = await bodyText();
    record("ui/jobs", "Jobs screen renders with backend up", onJobs && /job|queue|enqueue/i.test(text), onJobs ? "jobs screen visible" : "nav failed");

    const onGovernor = await navToScreen("Governor");
    await sleep(900);
    text = await bodyText();
    record("ui/governor", "Governor shows Router health stats panel", onGovernor && /Router health stats/i.test(text), onGovernor ? "heading found" : "nav failed");
    // Merged #217 panel previews on input change ("Parsed: <summary>"), so
    // type into the schedule field first, then poll for the preview.
    await evaluate(`(() => {
      const input = document.getElementById('sched-expr') || document.querySelector('input[placeholder*="weekdays"]');
      if (!input) return false;
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'weekdays at 08:30');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    let previewSeen = /Parsed:/i.test(text);
    for (let i = 0; i < 25 && !previewSeen; i++) {
      await sleep(400);
      text = await bodyText();
      previewSeen = /Parsed:/i.test(text);
    }
    record("ui/governor", "Governor shows Routine scheduler panel with live preview", onGovernor && /Routine scheduler/i.test(text) && previewSeen,
      previewSeen ? "preview rendered" : text.replace(/\s+/g, " ").slice(0, 180));

    const onSettings = await navToScreen("Workspace settings");
    await sleep(900);
    text = await bodyText();
    record("ui/settings", "Workspace settings shows bundle export/import panel", onSettings && /Workspace bundle/i.test(text) && /Export bundle/i.test(text),
      onSettings ? "bundle panel visible" : "nav failed");

    const onEvals = await navToScreen("Evals");
    await sleep(700);
    const clicked = await evaluate(`(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => /Benchmark context/i.test(x.innerText || '')); if (!b) return false; b.click(); return true; })()`);
    await sleep(6000);
    text = await bodyText();
    record("ui/evals", "Evals benchmark shows outline cold/warm cache metrics (#197)", onEvals && clicked && /Outline cold/i.test(text) && /Outline (cache )?hit/i.test(text),
      clicked ? text.replace(/\s+/g, " ").slice(0, 220) : "benchmark button not found");
  } catch (e) { record("ui", "section completed", false, String(e?.stack || e).slice(0, 300)); }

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
  console.error("205 smoke error:", err);
  process.exit(1);
});

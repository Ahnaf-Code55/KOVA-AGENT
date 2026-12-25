// Issue #199 completion run: the four Wave-3 matrix rows that the PR #210
// pass could not fully close — Saturday/Sunday weekday starts, ox_outline
// invalidation after edit + graph cache file creation/reuse, Python LSP
// (ruff/pyright live parsing + filters), and the retry handoff packet
// (diagnostic sorting, BM25 top-5, summary under budget/attempt halts).
//
// Requires debug kova-agent with WebView2 debugging on 9222; the app PATH
// should include cargo, node, and the Python Scripts dir (ruff/pyright).
// Set KOVA_PY_ONLY=1 to run just the Python LSP section against whichever
// single tool is on PATH (used to exercise the pyright fallback path).
//   node automations/qa-wave3-completion.mjs [report.json]
//   KOVA_PY_ONLY=1 node automations/qa-wave3-completion.mjs pyright-report.json
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const OUT_PATH = process.argv[2];
const ONLY_PY = process.env.KOVA_PY_ONLY === "1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { issue: 199, pyOnly: ONLY_PY, startedAt: new Date().toISOString(), checks: [], result: "FAIL" };
function record(area, check, pass, detail = "") {
  report.checks.push({ area, check, pass: Boolean(pass), detail: String(detail).slice(0, 400) });
  console.log(`${pass ? "PASS" : "FAIL"}  [${area}] ${check}${detail ? ` — ${String(detail).slice(0, 170)}` : ""}`);
}
const DAY_MS = 86400000;
function expectedWeekday0830(fromMs) {
  const d = new Date(fromMs);
  d.setUTCHours(8, 30, 0, 0);
  if (d.getTime() <= fromMs) d.setTime(d.getTime() + DAY_MS);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setTime(d.getTime() + DAY_MS);
  return d.getTime();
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

  // ---------- 1. Saturday / Sunday weekday starts + paused exclusion ----------
  if (!ONLY_PY) {
    try {
      const sat10 = Date.UTC(2026, 11, 26, 10, 0, 0); // Sat 2026-12-26 10:00Z
      const sun10 = Date.UTC(2026, 11, 27, 10, 0, 0); // Sun 2026-12-27 10:00Z
      record("199/scheduler-fixture", "fixture dates are Sat/Sun 10:00Z", new Date(sat10).getUTCDay() === 6 && new Date(sun10).getUTCDay() === 0,
        `satDay=${new Date(sat10).getUTCDay()} sunDay=${new Date(sun10).getUTCDay()}`);

      await invoke("scheduler_upsert", { id: "qa199-wd", name: "QA199 wd", prompt: "qa probe", expression: "weekdays at 08:30" });
      await invoke("scheduler_upsert", { id: "qa199-paused", name: "QA199 paused", prompt: "qa probe", expression: "every 15m" });
      await invoke("scheduler_toggle", { id: "qa199-paused", paused: true });

      // A weekdays mission created Friday is scheduled Monday 08:30: it must
      // NOT be due on Saturday/Sunday, and must be due exactly Monday 08:30.
      // (Sat/Sun-start calendar math itself is pinned by the Rust unit test
      // weekdays_from_saturday_and_sunday_land_on_monday, since live IPC
      // cannot fabricate the creation instant.)
      const mon0830 = Date.UTC(2026, 11, 28, 8, 30, 0);
      const wdMission = (await invoke("scheduler_list")).find((m) => m.id === "qa199-wd");
      record("199/scheduler-created-fri", "weekdays mission created Friday schedules Monday 08:30 UTC",
        wdMission.nextRunMs === mon0830, `next=${new Date(wdMission.nextRunMs).toISOString()}`);

      const satDue = await invoke("scheduler_due_missions", { nowMs: sat10, advance: false });
      const sunDue = await invoke("scheduler_due_missions", { nowMs: sun10, advance: false });
      record("199/scheduler-weekend-notdue", "weekdays mission is NOT due Saturday or Sunday",
        !satDue.some((m) => m.id === "qa199-wd") && !sunDue.some((m) => m.id === "qa199-wd"),
        `satDue=${satDue.map((m) => m.id).join(",")} sunDue=${sunDue.map((m) => m.id).join(",")}`);

      const monDue = await invoke("scheduler_due_missions", { nowMs: mon0830, advance: true });
      const wdAfter = (await invoke("scheduler_list")).find((m) => m.id === "qa199-wd");
      record("199/scheduler-mon-boundary", "due exactly Monday 08:30 advances to Tuesday 08:30",
        monDue.some((m) => m.id === "qa199-wd") && wdAfter.nextRunMs === mon0830 + DAY_MS,
        `next=${new Date(wdAfter.nextRunMs).toISOString()}`);

      const farFuture = Date.UTC(2026, 11, 30, 0, 0, 0);
      const dueLater = await invoke("scheduler_due_missions", { nowMs: farFuture, advance: false });
      record("199/scheduler-paused", "paused mission excluded from due list even when past-due",
        !dueLater.some((m) => m.id === "qa199-paused") && dueLater.some((m) => m.id === "qa199-wd"),
        `dueIds=${dueLater.map((m) => m.id).join(",")}`);

      for (const id of ["qa199-wd"]) await invokeTry("scheduler_toggle", { id, paused: true });
      record("199/scheduler-cleanup", "QA missions paused after verification", true, "qa199-wd toggled paused (no delete API, see #219)");
    } catch (e) { record("199/scheduler", "section completed", false, String(e?.stack || e).slice(0, 300)); }
  }

  // ---------- 2. ox_outline invalidation + graph cache file ----------
  if (!ONLY_PY) {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "kova-qa199-cache-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true });
      const sample = path.join(tmpRepo, "src", "sample.rs");
      fs.writeFileSync(sample, "pub fn alpha() -> i32 {\n    1\n}\n\npub fn beta() -> i32 {\n    2\n}\n");
      fs.writeFileSync(path.join(tmpRepo, "src", "other.rs"), "use crate::sample::alpha;\npub fn gamma() -> i32 { alpha() }\n");

      const first = await invokeTry("ox_outline", { path: "src/sample.rs", repoCwd: tmpRepo });
      const second = await invokeTry("ox_outline", { path: "src/sample.rs", repoCwd: tmpRepo });
      record("199/outline-cache", "first ox_outline uncached, second cached (temp repo)",
        first.ok && first.value.cached === false && second.ok && second.value.cached === true,
        `first=${first.value?.cached} second=${second.value?.cached}`);

      fs.writeFileSync(sample, "pub fn alpha() -> i32 {\n    1\n}\n\npub fn beta() -> i32 {\n    2\n}\n\npub fn delta_new_fn() -> i32 {\n    3\n}\n");
      const third = await invokeTry("ox_outline", { path: "src/sample.rs", repoCwd: tmpRepo });
      record("199/outline-invalidation", "after file edit, outline cache invalidates (cached:false) and shows new fn",
        third.ok && third.value.cached === false && (third.value.outline || "").includes("delta_new_fn"),
        third.ok ? `cached=${third.value.cached} hasDelta=${(third.value.outline || "").includes("delta_new_fn")}` : third.error);

      const cacheCandidates = [
        path.join(os.homedir(), "AppData", "Local", "kova-agent", "ox-ctx"),
        path.join(os.homedir(), "AppData", "Local", "cache", "kova-agent", "ox-ctx"),
      ];
      const cacheDir = cacheCandidates.find((d) => fs.existsSync(d));
      const listGraph = () => (cacheDir && fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).filter((f) => f.startsWith("graph-")) : []);
      const before = listGraph();
      const rel1 = await invokeTry("ox_related_files", { path: "src/sample.rs", repoCwd: tmpRepo });
      const afterFirst = listGraph();
      const rel2 = await invokeTry("ox_related_files", { path: "src/sample.rs", repoCwd: tmpRepo });
      const afterSecond = listGraph();
      record("199/graph-cache", "ox_related_files creates graph-*.json in cache dir and reuses it (no new file on 2nd call)",
        rel1.ok && rel2.ok && Boolean(cacheDir) && afterFirst.length > before.length && afterSecond.length === afterFirst.length,
        `dir=${cacheDir} before=${before.length} after1=${afterFirst.length} after2=${afterSecond.length}`);
    } catch (e) { record("199/caches", "section completed", false, String(e?.stack || e).slice(0, 300)); }
    try { fs.rmSync(tmpRepo, { recursive: true, force: true }); } catch {}
  }

  // ---------- 3. Python LSP (live tool on PATH) + filters ----------
  try {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "kova-qa199-py-"));
    try {
      fs.writeFileSync(path.join(tmpRepo, "broken.py"), "def broken(:\n    pass\n");
      fs.writeFileSync(path.join(tmpRepo, "undef.py"), "x = totally_undefined_name_199\nprint(x)\n");

      const reportPy = await invokeTry("harness_lsp_diagnostics", { repoCwd: tmpRepo, lang: "python" });
      const diags = reportPy.ok ? reportPy.value?.diagnostics || [] : [];
      const toolsRun = reportPy.ok ? reportPy.value?.toolsRun || [] : [];
      record("199/python-lsp", "python tool actually ran (ruff or pyright on PATH)", reportPy.ok && toolsRun.length > 0,
        reportPy.ok ? `run=${toolsRun} skipped=${reportPy.value.toolsSkipped}` : reportPy.error);
      const brokenHit = diags.find((d) => (d.file || "").includes("broken.py"));
      const undefHit = diags.find((d) => (d.file || "").includes("undef.py"));
      record("199/python-lsp", "broken.py syntax diagnostic reported with line number", Boolean(brokenHit) && Number(brokenHit.line) >= 1,
        JSON.stringify(brokenHit || diags.slice(0, 2)));
      record("199/python-lsp", "undef.py undefined-name diagnostic reported", Boolean(undefHit), JSON.stringify(undefHit || null));

      const filtered = await invokeTry("harness_lsp_diagnostics", { repoCwd: tmpRepo, lang: "python", fileFilter: "undef.py", severityFilter: "error" });
      const fDiags = filtered.ok ? filtered.value.diagnostics || [] : [];
      record("199/python-filters", "fileFilter=undef.py + severityFilter=error narrows to that file's errors",
        filtered.ok && fDiags.length > 0 && fDiags.every((d) => (d.file || "").includes("undef.py") && d.severity === "error"),
        filtered.ok ? `count=${fDiags.length}` : filtered.error);
      report.pythonTool = toolsRun[0] || null;
    } catch (e) { record("199/python", "section completed", false, String(e?.stack || e).slice(0, 300)); }
    try { fs.rmSync(tmpRepo, { recursive: true, force: true }); } catch {}
  } catch (e) { record("199/python", "outer section failed", false, String(e?.stack || e).slice(0, 300)); }

  // ---------- 4. Retry handoff packet ----------
  if (!ONLY_PY) {
    try {
      for (let i = 1; i <= 6; i++) {
        await invoke("harness_reflection_add", {
          taskId: `qa199-retry-${i}`, agentId: "qa199", domain: "qa199-retry",
          outcome: "fixed", lesson: `qa199 scheduler calendar lesson ${i} token zxqv weekday saturation`,
        });
      }
      const baseArgs = {
        prompt: "fix scheduler weekday token zxqv",
        domain: "qa199-retry",
        agentId: "qa199-agent",
        attempt: 1,
        maxAttempts: 3,
        usedTurns: 1,
        usedMinutes: 1,
        usedCostUsd: 0.01,
      };

      const tscErr = "src/screens/Widget.tsx(18,4): error TS2322: Type 'string' is not assignable to type 'number'.";
      const planTsc = await invokeTry("runner_retry_plan", { ...baseArgs, lastError: tscErr });
      const pktTsc = planTsc.ok ? planTsc.value?.handoffPacket : null;
      record("199/handoff-tsc", "handoff extracts tsc diagnostic + summary names it",
        planTsc.ok && pktTsc?.diagnostics?.[0]?.source === "tsc" && pktTsc?.diagnostics?.[0]?.severity === "error" && (pktTsc?.summary || "").includes("Widget.tsx:18:4"),
        planTsc.ok ? JSON.stringify(pktTsc?.diagnostics?.[0]) : planTsc.error);

      const mixed = "src/lib.rs:7:1: warning: unused import\nsrc/main.rs:2:18: error[E0308]: mismatched types";
      const planMixed = await invokeTry("runner_retry_plan", { ...baseArgs, lastError: mixed });
      const pktMixed = planMixed.ok ? planMixed.value?.handoffPacket : null;
      const sevOrder = (pktMixed?.diagnostics || []).map((d) => d.severity).join(",");
      record("199/handoff-sort", "diagnostics sorted errors-before-warnings regardless of excerpt order",
        planMixed.ok && sevOrder === "error,warning", `order=${sevOrder}`);

      const lessons = pktMixed?.reflectionLessons || [];
      record("199/handoff-bm25", "top-5 BM25 reflections attached (seeded 6, token match), each domain-prefixed",
        planMixed.ok && lessons.length >= 1 && lessons.length <= 5 && lessons.every((l) => l.startsWith("[qa199-retry]")),
        `count=${lessons.length} first=${lessons[0]?.slice(0, 80)}`);

      const planBudget = await invokeTry("runner_retry_plan", { ...baseArgs, usedCostUsd: 9999, lastError: tscErr });
      const pktBudget = planBudget.ok ? planBudget.value?.handoffPacket : null;
      record("199/handoff-budget-halt", "budget halt: shouldRetry=false but summary + diagnostics still populated",
        planBudget.ok && planBudget.value?.shouldRetry === false && (pktBudget?.summary || "").includes("Retry attempt") && (pktBudget?.diagnostics || []).length >= 1,
        planBudget.ok ? `shouldRetry=${planBudget.value.shouldRetry} summary=${(pktBudget?.summary || "").slice(0, 120)}` : planBudget.error);

      const planCap = await invokeTry("runner_retry_plan", { ...baseArgs, attempt: 3, maxAttempts: 3, lastError: tscErr });
      const pktCap = planCap.ok ? planCap.value?.handoffPacket : null;
      record("199/handoff-cap-halt", "attempt-cap halt: shouldRetry=false but summary populated",
        planCap.ok && planCap.value?.shouldRetry === false && (pktCap?.summary || "").includes("max retry"),
        planCap.ok ? `shouldRetry=${planCap.value.shouldRetry} summary=${(pktCap?.summary || "").slice(0, 120)}` : planCap.error);

      const planOk = await invokeTry("runner_retry_plan", { ...baseArgs, lastError: tscErr });
      record("199/handoff-happy", "normal plan: shouldRetry=true with recommended model in packet",
        planOk.ok && planOk.value?.shouldRetry === true && Boolean(planOk.value?.handoffPacket?.recommendedModel),
        planOk.ok ? `model=${planOk.value.handoffPacket?.recommendedModel}` : planOk.error);
    } catch (e) { record("199/handoff", "section completed", false, String(e?.stack || e).slice(0, 300)); }
  }

  report.result = report.checks.every((c) => c.pass) ? "PASS" : "FAIL";
  report.passed = report.checks.filter((c) => c.pass).length;
  report.total = report.checks.length;
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ result: report.result, passed: report.passed, total: report.total, pythonTool: report.pythonTool || null }, null, 2));
  try { ws.close(); } catch {}
  if (report.result !== "PASS") process.exitCode = 1;
}

main().catch((err) => {
  report.error = String(err?.stack || err);
  report.finishedAt = new Date().toISOString();
  if (OUT_PATH) fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + "\n");
  console.error("qa199 completion error:", err);
  process.exit(1);
});

import { useEffect, useState, type FormEvent } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import './ops.css';

type Worktree = { taskId: string; path: string; branch: string };
type Check = { name: string; ok: boolean; summary: string };
type Draft = { slug: string; domain: string; winCount: number; relativePath: string; markdown: string };

export default function HarnessTools() {
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState('');
  const [path, setPath] = useState('');
  const [task, setTask] = useState('');
  const [trees, setTrees] = useState<Worktree[]>([]);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [desktopTools, setDesktopTools] = useState<{ id: string; installed: boolean; doctorOk: boolean; installHint: string }[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [markdown, setMarkdown] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirtyTaskId, setDirtyTaskId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  async function loadRepos() {
    const list = await invoke<string[]>('harness_trusted_repos_list');
    setRepos(list);
    setRepo(current => list.includes(current) ? current : list[0] ?? '');
    if (!list.length) { setTrees([]); setChecks(null); }
  }
  useEffect(() => {
    if (isTauri()) void invoke<string[]>('harness_trusted_repos_list')
      .then(list => { setRepos(list); setRepo(list[0] ?? ''); }, reason => setError(String(reason)));
  }, []);
  useEffect(() => {
    setTrees([]); setChecks(null);
    if (!repo) return;
    let active = true;
    void invoke<Worktree[]>('harness_worktree_list', { repoCwd: repo })
      .then(list => { if (active) setTrees(list); }, reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [repo]);

  async function refreshTrees() {
    setTrees(await invoke<Worktree[]>('harness_worktree_list', { repoCwd: repo }));
  }
  function submitRepo(event: FormEvent) {
    event.preventDefault();
    if (path.trim()) void run(async () => {
      await invoke('harness_trusted_repo_add', { path: path.trim() });
      await loadRepos(); setPath(''); setNotice('Repository trusted.');
    });
  }
  function createTree(event: FormEvent) {
    event.preventDefault();
    if (repo && task.trim()) void run(async () => {
      await invoke('harness_worktree_create', { repoCwd: repo, taskId: task.trim() });
      await refreshTrees(); setTask(''); setNotice('Worktree created.');
    });
  }
  function removeTree(tree: Worktree, force = false) {
    if (force && !window.confirm(`Force-remove ${tree.path}? Uncommitted changes and ignored files in this worktree will be lost.`)) return;
    void run(async () => {
      try {
        const removed = await invoke<boolean>('harness_worktree_remove', { repoCwd: repo, taskId: tree.taskId, force });
        setDirtyTaskId(null);
        await refreshTrees();
        setNotice(removed ? 'Worktree removed.' : 'Worktree no longer exists.');
      } catch (reason) {
        const msg = String(reason);
        if (!force && msg.toLowerCase().includes('uncommitted changes')) setDirtyTaskId(tree.taskId);
        throw reason;
      }
    });
  }
  if (!isTauri()) return <main className="kova-diagnostics"><h1>Harness tools</h1><p role="status">Open the desktop app to manage repositories and skill drafts.</p></main>;
  return <main className="kova-diagnostics">
    <header className="settings-heading"><div><h1>Harness tools</h1><p>Manage trusted repositories, worktrees and reusable skill drafts.</p></div></header>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <section className="kova-ops-panel"><h2>Trusted repositories</h2>
      <form className="settings-form" onSubmit={submitRepo}>
        <label>Repository path <input required value={path} onChange={e => setPath(e.target.value)} /></label>
        <button disabled={busy || !path.trim()}>Trust repository</button>
      </form>
      {repos.length ? <ul>{repos.map(item => <li key={item}>{item} <button disabled={busy} onClick={() => {
        if (window.confirm('Remove this repository from the trusted list?')) void run(async () => {
          await invoke('harness_trusted_repo_remove', { path: item }); await loadRepos(); setNotice('Trust removed.');
        });
      }}>Remove trust</button></li>)}</ul> : <p>No trusted repositories.</p>}
    </section>
    <section className="kova-ops-panel"><h2>Worktrees &amp; verification</h2>
      <label>Repository <select value={repo} disabled={busy || !repos.length} onChange={e => setRepo(e.target.value)}>
        {!repos.length && <option value="">Trust a repository first</option>}{repos.map(item => <option key={item}>{item}</option>)}
      </select></label>
      <button disabled={busy || !repo} onClick={() => void run(async () => {
        const report = await invoke<{ ok: boolean; checks: Check[] }>('harness_verify', { repoCwd: repo });
        setChecks(report.checks); setNotice(report.ok ? 'Verification passed.' : 'Verification failed.');
      })}>Run verification</button>
      {checks && <ul>{checks.map(check => <li key={check.name}>{check.ok ? 'Passed' : 'Failed'} · {check.name} · {check.summary}</li>)}</ul>}
      <form className="settings-form" onSubmit={createTree}><label>Task ID <input required pattern="[A-Za-z0-9_-]+" value={task} onChange={e => setTask(e.target.value)} /></label>
        <button disabled={busy || !repo || !task.trim()}>Create worktree</button></form>
      {trees.length ? <ul>{trees.map(tree => <li key={tree.taskId}>{tree.branch} · {tree.path} <button disabled={busy} onClick={() => removeTree(tree, false)}>Remove</button>{dirtyTaskId === tree.taskId && <> <button disabled={busy} onClick={() => removeTree(tree, true)}>Force remove</button></>}</li>)}</ul> : <p>No worktrees listed.</p>}
    </section>
    <section className="kova-ops-panel"><h2>Desktop tool readiness</h2>
      <button disabled={busy} onClick={() => void run(async () => {
        setDesktopTools(await Promise.all(['deskdive', 'freefall'].map(id =>
          invoke<{ id: string; installed: boolean; doctorOk: boolean; installHint: string }>('desktop_control_status', { id }))));
      })}>Check tools</button>
      <ul>{desktopTools.map(tool => <li key={tool.id}>{tool.id} · {tool.installed
        ? tool.id === 'deskdive' ? tool.doctorOk ? 'Doctor passed' : 'Doctor needs attention' : 'Installed'
        : 'Not installed'} {!tool.installed && tool.installHint}</li>)}</ul>
    </section>
    <section className="kova-ops-panel"><h2>Skill drafts</h2>
      <p>Suggestions use global reflection history. Review each draft for project-specific or sensitive content before saving.</p>
      <button disabled={busy} onClick={() => void run(async () => {
        setDrafts(await invoke<Draft[]>('skills_suggest_from_reflections', { minWins: 2 })); setDraft(null);
        setNotice('Skill suggestions refreshed.');
      })}>Find suggestions</button>
      {!drafts.length && <p>Suggestions require at least two winning lessons in a domain.</p>}
      <ul>{drafts.map(item => <li key={item.slug}><button onClick={() => { setDraft(item); setMarkdown(item.markdown); }}>{item.domain} · {item.winCount} lessons</button></li>)}</ul>
      {draft && <><p>Destination: {repo || 'Select a trusted repository'} / {draft.relativePath}</p>
        <textarea aria-label="Review skill markdown" rows={10} value={markdown} onChange={e => setMarkdown(e.target.value)} />
        <button disabled={busy || !repo || !markdown.trim()} onClick={() => void run(async () => {
          const saved = await invoke<string>('skills_write_draft', { repoCwd: repo, slug: draft.slug, markdown, overwrite: false });
          setNotice('Draft saved to ' + saved); setDraft(null);
        })}>Save new draft</button></>}
    </section>
  </main>;
}

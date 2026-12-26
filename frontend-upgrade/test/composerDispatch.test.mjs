import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EXECUTION_MODE_LABEL,
  dispatchComposerPrompt,
  executionModeLabel,
  isCodingPrompt,
  resolveComposerDispatch,
} from '../src/composerDispatch.ts';
import {
  DEFAULT_LAST_MODEL,
  loadLastModel,
  saveLastModel,
  selectionFromPromptModel,
} from '../src/lastModel.ts';

const routes = [
  { id: 'route-fast', provider: 'openai', model: 'gpt-4o', tier: 'balanced', enabled: true, secretName: 'openai_key' },
  { id: 'route-off', provider: 'anthropic', model: 'claude', tier: 'frontier', enabled: false, secretName: null },
];

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, value); },
    removeItem: key => { map.delete(key); },
  };
}

test('execution-mode labels are plain language and distinct', () => {
  assert.equal(executionModeLabel('direct'), EXECUTION_MODE_LABEL.direct);
  assert.equal(executionModeLabel('tools'), EXECUTION_MODE_LABEL.tools);
  assert.match(EXECUTION_MODE_LABEL.direct, /Direct completion/);
  assert.match(EXECUTION_MODE_LABEL.direct, /no tools/);
  assert.match(EXECUTION_MODE_LABEL.tools, /Coding tools/);
});

test('coding-prompt heuristic catches repository requests but not greetings', () => {
  assert.equal(isCodingPrompt('Read README.md and summarize it.'), true);
  assert.equal(isCodingPrompt('Fix the failing test in src/app.ts'), true);
  assert.equal(isCodingPrompt('@files check this'), true);
  assert.equal(isCodingPrompt('hello there'), false);
  assert.equal(isCodingPrompt('   '), false);
});

test('resolveComposerDispatch routes configured routes to direct and everything else to the engine', () => {
  assert.equal(resolveComposerDispatch({ modelKey: 'route-fast', routes, available: true }).kind, 'direct');
  assert.equal(resolveComposerDispatch({ modelKey: 'route-off', routes, available: true }).kind, 'engine');
  assert.equal(resolveComposerDispatch({ modelKey: 'route-fast', routes, available: false }).kind, 'engine');
  assert.equal(resolveComposerDispatch({ modelKey: 'openrouter-api::anthropic/claude-sonnet-4', routes, available: true }).kind, 'engine');
  assert.equal(resolveComposerDispatch({ modelKey: undefined, routes, available: true }).kind, 'engine');
});

test('mocked desktop direct choice calls only agent_run_start with the selected route', async () => {
  const calls = [];
  const sessions = [];
  const result = await dispatchComposerPrompt({
    invoke: async (command, args) => {
      calls.push({ command, args });
      return { runId: 'run-direct-1' };
    },
    modelKey: 'route-fast',
    routes,
    available: true,
    workspaceId: 'company_1',
    prompt: 'Read README.md and summarize it.',
    effort: 'High',
    onStartSession: message => sessions.push(message),
  });

  assert.equal(result.path, 'direct');
  assert.equal(result.runId, 'run-direct-1');
  assert.equal(sessions.length, 0, 'direct choice must not also start an engine session');
  assert.deepEqual(calls, [{
    command: 'agent_run_start',
    args: {
      workspaceId: 'company_1',
      routeId: 'route-fast',
      prompt: 'Read README.md and summarize it.',
      effort: 'high',
    },
  }]);
});

test('mocked desktop tool-capable choice calls only the engine session path', async () => {
  const calls = [];
  const sessions = [];
  const result = await dispatchComposerPrompt({
    invoke: async (command, args) => {
      calls.push({ command, args });
      return { runId: 'should-not-run' };
    },
    modelKey: 'openrouter-api::anthropic/claude-sonnet-4',
    routes,
    available: true,
    workspaceId: 'company_1',
    prompt: 'Read README.md and summarize it.',
    onStartSession: message => sessions.push(message),
  });

  assert.equal(result.path, 'engine');
  assert.equal(calls.length, 0, 'tool-capable choice must not call agent_run_start');
  assert.deepEqual(sessions, ['Read README.md and summarize it.']);
});

test('saved direct and tool-capable selections survive reopening the app', () => {
  const store = memoryStorage();
  const base = {
    ...DEFAULT_LAST_MODEL,
    modelKey: 'gemini-api::gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    label: 'Google Gemini · Gemini 2.5 Pro',
    engineProviderId: 'gemini-api',
    engineModel: 'gemini-2.5-pro',
  };

  const routeSelection = selectionFromPromptModel(
    { key: 'route-fast', name: 'gpt-4o', group: 'Configured routes' },
    base,
  );
  assert.ok(routeSelection);
  assert.equal(saveLastModel(routeSelection, store), true);
  const reopenedRoute = loadLastModel(store);
  assert.equal(reopenedRoute?.modelKey, 'route-fast');
  assert.equal(reopenedRoute?.engineProviderId, 'gemini-api');
  assert.equal(resolveComposerDispatch({ modelKey: reopenedRoute?.modelKey, routes, available: true }).kind, 'direct');

  const engineSelection = selectionFromPromptModel(
    { key: 'openrouter-api::anthropic/claude-sonnet-4', name: 'Claude Sonnet 4', group: 'OpenRouter' },
    base,
  );
  assert.ok(engineSelection);
  assert.equal(saveLastModel(engineSelection, store), true);
  const reopenedEngine = loadLastModel(store);
  assert.equal(reopenedEngine?.modelKey, 'openrouter-api::anthropic/claude-sonnet-4');
  assert.equal(resolveComposerDispatch({ modelKey: reopenedEngine?.modelKey, routes, available: true }).kind, 'engine');
});

test('HomeComposer and PromptBar surface execution mode before and after sending', () => {
  const composer = readFileSync(new URL('../src/HomeComposer.tsx', import.meta.url), 'utf8');
  const promptBar = readFileSync(new URL('../src/components/PromptBar.tsx', import.meta.url), 'utf8');
  assert.match(composer, /resolveComposerDispatch/);
  assert.match(composer, /startDirectCompletion/);
  assert.match(composer, /execution: 'direct'/);
  assert.match(composer, /execution: 'tools'/);
  assert.match(composer, /Switch to coding tools/);
  assert.match(composer, /EXECUTION_MODE_LABEL\.direct/);
  assert.match(promptBar, /Direct completion · no tools/);
  assert.match(promptBar, /Coding tools/);
  assert.match(promptBar, /prompt-bar__pick-mode/);
  assert.match(promptBar, /prompt-bar__row-mode/);

  const engineRun = readFileSync(new URL('../src/KovaWorkRun.tsx', import.meta.url), 'utf8');
  assert.match(engineRun, /invoke<EngineHandle>\('engine_run_start',\s*\{[\s\S]*?provider:\s*engineProviderId,[\s\S]*?model,[\s\S]*?repoCwd:\s*targetRepo/);
});

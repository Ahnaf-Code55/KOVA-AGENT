/** Execution-mode labels and dispatch decisions for the home composer (Issue #280). */

import {
  agentRunStartPayload,
  parseAgentRunStart,
  type AgentRunRoute,
  type AgentRunStartPayload,
} from './agentRun.ts';

export type ModelExecutionMode = 'direct' | 'tools';

export const EXECUTION_MODE_LABEL: Record<ModelExecutionMode, string> = {
  direct: 'Direct completion · no tools',
  tools: 'Coding tools · trusted repo',
};

export const EXECUTION_MODE_SHORT: Record<ModelExecutionMode, string> = {
  direct: 'Direct · no tools',
  tools: 'Coding tools',
};

export function executionModeLabel(mode: ModelExecutionMode): string {
  return EXECUTION_MODE_LABEL[mode];
}

/** Heuristic used only to offer a tool-capable model; it never blocks sending. */
export function isCodingPrompt(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (/@(?:files|code|git|docs)\b/i.test(value)) return true;
  return /\b(?:read|open|edit|write|create|delete|rename|refactor|implement|fix|debug|test|run|build|compile|grep|search|find|repo|repository|codebase|file|files|readme|package\.json|src\/|git|diff|commit|patch)\b/i.test(value);
}

export type ComposerDispatch =
  | { kind: 'direct'; route: AgentRunRoute }
  | { kind: 'engine' };

/**
 * A configured route id selects direct completion (agent_run_start). Every
 * other model choice goes through the native engine (engine_run_start).
 */
export function resolveComposerDispatch(input: {
  modelKey?: string | null;
  routes: readonly AgentRunRoute[];
  available: boolean;
}): ComposerDispatch {
  if (input.available && input.modelKey) {
    const route = input.routes.find(candidate => candidate.enabled && candidate.id === input.modelKey);
    if (route) return { kind: 'direct', route };
  }
  return { kind: 'engine' };
}

export async function startDirectCompletion(input: {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  workspaceId: string | null | undefined;
  route: AgentRunRoute;
  prompt: string;
  effort?: string;
}): Promise<{ payload: AgentRunStartPayload; runId: string }> {
  const payload = agentRunStartPayload({
    workspaceId: input.workspaceId,
    routeId: input.route.id,
    prompt: input.prompt,
    effort: input.effort,
  });
  const raw = await input.invoke('agent_run_start', payload);
  const started = parseAgentRunStart(raw);
  return { payload, runId: started.runId };
}

export type ComposerDispatchResult =
  | { path: 'direct'; runId: string; payload: AgentRunStartPayload }
  | { path: 'engine' };

/**
 * Single-prompt dispatch used by the composer and mocked desktop tests. A
 * direct choice calls only agent_run_start; a tool-capable choice calls only
 * onStartSession, which hands the prompt to engine_run_start.
 */
export async function dispatchComposerPrompt(input: {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  modelKey?: string | null;
  routes: readonly AgentRunRoute[];
  available: boolean;
  workspaceId?: string | null;
  prompt: string;
  effort?: string;
  onStartSession?: (message: string) => void;
}): Promise<ComposerDispatchResult> {
  const decision = resolveComposerDispatch({
    modelKey: input.modelKey,
    routes: input.routes,
    available: input.available,
  });
  if (decision.kind === 'direct') {
    const started = await startDirectCompletion({
      invoke: input.invoke,
      workspaceId: input.workspaceId,
      route: decision.route,
      prompt: input.prompt,
      effort: input.effort,
    });
    return { path: 'direct', ...started };
  }
  input.onStartSession?.(input.prompt);
  return { path: 'engine' };
}

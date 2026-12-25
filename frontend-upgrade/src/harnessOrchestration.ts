/** Frontend contracts for closed-loop harness orchestration (Issue #250, §21.5). */

export const HARNESS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const HARNESS_MAX_REPO_CHARS = 1024;
export const HARNESS_MAX_PATTERNS = 32;
export const HARNESS_MAX_PATTERN_CHARS = 512;
export const HARNESS_MAX_FILES = 50;
export const HARNESS_MAX_FILE_CHARS = 200;
export const HARNESS_MAX_RISKS = 20;
export const HARNESS_MAX_RISK_CHARS = 240;
export const HARNESS_MAX_GOAL_CHARS = 500;
export const HARNESS_MAX_NEXT_STEP_CHARS = 500;
export const HARNESS_MAX_PROMPT_CHARS = 4000;
export const HARNESS_MAX_ERROR_CHARS = 4000;
export const HARNESS_MAX_ATTEMPTS = 5;

export type HarnessCheckpoint = {
  id: string;
  commit: string;
  label: string;
  createdAt: number;
};

export type HarnessWorktree = {
  taskId: string;
  path: string;
  branch: string;
};

export type GateCheck = {
  name: string;
  ok: boolean;
  summary: string;
};

export type VerifyReport = {
  ok: boolean;
  cwd: string;
  checks: GateCheck[];
};

export type FileLease = {
  taskId: string;
  agentId: string;
  patterns: string[];
  claimedAt: number;
};

export type LeaseConflict = {
  requestedPattern: string;
  heldByAgent: string;
  heldByTask: string;
  heldPattern: string;
};

export type HandoffPacket = {
  taskId: string;
  fromAgent: string;
  toAgent: string;
  goal: string;
  filesChanged: string[];
  verifyStatus: string;
  openRisks: string[];
  nextStep: string;
  createdAt: number;
};

export type RunnerStartResult = {
  taskId: string;
  checkpoint: HarnessCheckpoint;
  worktree: HarnessWorktree;
  leaseCount: number;
};

export type RunnerFinishResult = {
  taskId: string;
  verified: boolean;
  report: VerifyReport;
  handoff: HandoffPacket;
};

export type RetryHandoffPacket = {
  attempt: number;
  maxAttempts: number;
  recommendedModel: string | null;
  reflectionLessons: string[];
  diagnostics: unknown[];
  summary: string;
};

export type RunnerRetryPlan = {
  shouldRetry: boolean;
  attempt: number;
  maxAttempts: number;
  reason: string;
  handoffPacket: RetryHandoffPacket;
};

export function validateHarnessId(raw: unknown, label = 'ID'): string {
  if (typeof raw !== 'string') throw new Error(`Enter a ${label}.`);
  const value = raw.trim();
  if (!HARNESS_ID_PATTERN.test(value)) {
    throw new Error(`${label} must be 1–64 characters using letters, numbers, - or _.`);
  }
  return value;
}

export function validateHarnessRepoPath(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Select a trusted repository.');
  const value = raw.trim();
  if (!value) throw new Error('Select a trusted repository.');
  if (value.length > HARNESS_MAX_REPO_CHARS || value.includes('\0')) {
    throw new Error('Repository path is invalid or too long.');
  }
  return value;
}

function normalizePattern(raw: string): string {
  let value = raw.trim().replace(/\\/g, '/');
  while (value.startsWith('./')) value = value.slice(2);
  return value.replace(/\/+$/, '');
}

export function parsePatternList(raw: unknown): string[] {
  if (typeof raw !== 'string') throw new Error('Enter at least one file pattern.');
  if (raw.includes('\0')) throw new Error('File patterns must not contain NUL.');
  const patterns: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const pattern = normalizePattern(part);
    if (!pattern) continue;
    if (pattern.length > HARNESS_MAX_PATTERN_CHARS) {
      throw new Error(`Each file pattern must be ${HARNESS_MAX_PATTERN_CHARS} characters or fewer.`);
    }
    if (!patterns.includes(pattern)) patterns.push(pattern);
  }
  if (!patterns.length) throw new Error('Enter at least one file pattern.');
  if (patterns.length > HARNESS_MAX_PATTERNS) {
    throw new Error(`Use ${HARNESS_MAX_PATTERNS} file patterns or fewer.`);
  }
  return patterns;
}

function parseBoundedList(
  raw: unknown,
  label: string,
  maxItems: number,
  maxChars: number,
  allowEmpty: boolean,
): string[] {
  if (typeof raw !== 'string') {
    if (allowEmpty) return [];
    throw new Error(`Enter ${label}.`);
  }
  if (raw.includes('\0')) throw new Error(`${label} must not contain NUL.`);
  const items: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const value = part.trim();
    if (!value) continue;
    if (value.length > maxChars) {
      throw new Error(`Each ${label.replace(/s$/, '')} must be ${maxChars} characters or fewer.`);
    }
    if (!items.includes(value)) items.push(value);
  }
  if (items.length > maxItems) throw new Error(`Use ${maxItems} ${label} or fewer.`);
  if (!allowEmpty && !items.length) throw new Error(`Enter ${label}.`);
  return items;
}

export function parseFileList(raw: unknown): string[] {
  return parseBoundedList(raw, 'files changed', HARNESS_MAX_FILES, HARNESS_MAX_FILE_CHARS, true);
}

export function parseRiskList(raw: unknown): string[] {
  return parseBoundedList(raw, 'open risks', HARNESS_MAX_RISKS, HARNESS_MAX_RISK_CHARS, true);
}

export function validateHarnessText(
  raw: unknown,
  label: string,
  maxChars: number,
  required = true,
): string {
  if (typeof raw !== 'string') {
    if (!required && raw === undefined) return '';
    throw new Error(`Enter ${label}.`);
  }
  const value = raw.trim();
  if (required && !value) throw new Error(`Enter ${label}.`);
  if (value.length > maxChars) throw new Error(`${label} must be ${maxChars} characters or fewer.`);
  if (value.includes('\0')) throw new Error(`${label} must not contain NUL.`);
  return value;
}

export function validateRetryNumbers(input: {
  attempt: unknown;
  maxAttempts: unknown;
  usedTurns: unknown;
  usedMinutes: unknown;
  usedCostUsd: unknown;
}): { attempt: number; maxAttempts: number; usedTurns: number; usedMinutes: number; usedCostUsd: number } {
  const toNumber = (value: unknown): number => typeof value === 'string' && value.trim() ? Number(value) : value as number;
  const attempt = toNumber(input.attempt);
  if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1) {
    throw new Error('Attempt must be a whole number of 1 or more.');
  }
  const maxAttempts = toNumber(input.maxAttempts);
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > HARNESS_MAX_ATTEMPTS) {
    throw new Error(`Max attempts must be a whole number between 1 and ${HARNESS_MAX_ATTEMPTS}.`);
  }
  const usedTurns = toNumber(input.usedTurns);
  if (typeof usedTurns !== 'number' || !Number.isInteger(usedTurns) || usedTurns < 0) {
    throw new Error('Used turns must be a whole number of 0 or more.');
  }
  const usedMinutes = toNumber(input.usedMinutes);
  if (typeof usedMinutes !== 'number' || !Number.isFinite(usedMinutes) || usedMinutes < 0) {
    throw new Error('Used minutes must be 0 or more.');
  }
  const usedCostUsd = toNumber(input.usedCostUsd);
  if (typeof usedCostUsd !== 'number' || !Number.isFinite(usedCostUsd) || usedCostUsd < 0) {
    throw new Error('Used cost must be 0 or more.');
  }
  return { attempt, maxAttempts, usedTurns, usedMinutes, usedCostUsd };
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function parseCheckpoint(value: unknown): HarnessCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed checkpoint summary.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' || !record.id ||
    typeof record.commit !== 'string' || !record.commit ||
    typeof record.label !== 'string' ||
    typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)
  ) {
    throw new Error('The backend returned a malformed checkpoint summary.');
  }
  return { id: record.id, commit: record.commit, label: record.label, createdAt: record.createdAt };
}

function parseWorktree(value: unknown): HarnessWorktree {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed worktree summary.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.taskId !== 'string' || !record.taskId ||
    typeof record.path !== 'string' || !record.path ||
    typeof record.branch !== 'string'
  ) {
    throw new Error('The backend returned a malformed worktree summary.');
  }
  return { taskId: record.taskId, path: record.path, branch: record.branch };
}

export function parseVerifyReport(value: unknown): VerifyReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed verification report.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.ok !== 'boolean' || typeof record.cwd !== 'string' || !Array.isArray(record.checks)) {
    throw new Error('The backend returned a malformed verification report.');
  }
  const checks: GateCheck[] = [];
  for (const item of record.checks) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('The backend returned a malformed verification check.');
    }
    const check = item as Record<string, unknown>;
    if (
      typeof check.name !== 'string' ||
      typeof check.ok !== 'boolean' ||
      typeof check.summary !== 'string'
    ) {
      throw new Error('The backend returned a malformed verification check.');
    }
    checks.push({ name: check.name, ok: check.ok, summary: check.summary });
  }
  return { ok: record.ok, cwd: record.cwd, checks };
}

export function parseRunnerStartResult(value: unknown): RunnerStartResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed runner start result.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.taskId !== 'string' || !record.taskId ||
    typeof record.leaseCount !== 'number' || !Number.isInteger(record.leaseCount) || record.leaseCount < 0
  ) {
    throw new Error('The backend returned a malformed runner start result.');
  }
  return {
    taskId: record.taskId,
    checkpoint: parseCheckpoint(record.checkpoint),
    worktree: parseWorktree(record.worktree),
    leaseCount: record.leaseCount,
  };
}

export function parseHandoffPacket(value: unknown): HandoffPacket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed handoff packet.');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.taskId !== 'string' || !record.taskId ||
    typeof record.fromAgent !== 'string' ||
    typeof record.toAgent !== 'string' ||
    typeof record.goal !== 'string' ||
    !isStringArray(record.filesChanged) ||
    typeof record.verifyStatus !== 'string' ||
    !isStringArray(record.openRisks) ||
    typeof record.nextStep !== 'string' ||
    typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)
  ) {
    throw new Error('The backend returned a malformed handoff packet.');
  }
  return {
    taskId: record.taskId,
    fromAgent: record.fromAgent,
    toAgent: record.toAgent,
    goal: record.goal,
    filesChanged: record.filesChanged,
    verifyStatus: record.verifyStatus,
    openRisks: record.openRisks,
    nextStep: record.nextStep,
    createdAt: record.createdAt,
  };
}

export function parseRunnerFinishResult(value: unknown): RunnerFinishResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed runner finish result.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.taskId !== 'string' || !record.taskId || typeof record.verified !== 'boolean') {
    throw new Error('The backend returned a malformed runner finish result.');
  }
  return {
    taskId: record.taskId,
    verified: record.verified,
    report: parseVerifyReport(record.report),
    handoff: parseHandoffPacket(record.handoff),
  };
}

export function parseLeases(value: unknown): FileLease[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed lease list.');
  const leases: FileLease[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('The backend returned a malformed lease.');
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.taskId !== 'string' || !record.taskId ||
      typeof record.agentId !== 'string' || !record.agentId ||
      !isStringArray(record.patterns) ||
      !isFiniteNonNegative(record.claimedAt)
    ) {
      throw new Error('The backend returned a malformed lease.');
    }
    leases.push({
      taskId: record.taskId,
      agentId: record.agentId,
      patterns: record.patterns,
      claimedAt: record.claimedAt,
    });
  }
  return leases;
}

export function parseLeaseConflicts(value: unknown): LeaseConflict[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed lease conflict list.');
  const conflicts: LeaseConflict[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('The backend returned a malformed lease conflict.');
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.requestedPattern !== 'string' ||
      typeof record.heldByAgent !== 'string' ||
      typeof record.heldByTask !== 'string' ||
      typeof record.heldPattern !== 'string'
    ) {
      throw new Error('The backend returned a malformed lease conflict.');
    }
    conflicts.push({
      requestedPattern: record.requestedPattern,
      heldByAgent: record.heldByAgent,
      heldByTask: record.heldByTask,
      heldPattern: record.heldPattern,
    });
  }
  return conflicts;
}

export function parseHandoffs(value: unknown): HandoffPacket[] {
  if (!Array.isArray(value)) throw new Error('The backend returned a malformed handoff list.');
  return value.map(parseHandoffPacket);
}

export function parseRunnerRetryPlan(value: unknown): RunnerRetryPlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The backend returned a malformed retry plan.');
  }
  const record = value as Record<string, unknown>;
  const packet = record.handoffPacket;
  if (
    typeof record.shouldRetry !== 'boolean' ||
    typeof record.attempt !== 'number' || !Number.isInteger(record.attempt) || record.attempt < 0 ||
    typeof record.maxAttempts !== 'number' || !Number.isInteger(record.maxAttempts) || record.maxAttempts < 0 ||
    typeof record.reason !== 'string' ||
    !packet || typeof packet !== 'object' || Array.isArray(packet)
  ) {
    throw new Error('The backend returned a malformed retry plan.');
  }
  const p = packet as Record<string, unknown>;
  if (
    typeof p.attempt !== 'number' || !Number.isInteger(p.attempt) ||
    typeof p.maxAttempts !== 'number' || !Number.isInteger(p.maxAttempts) ||
    !(p.recommendedModel === null || typeof p.recommendedModel === 'string') ||
    !isStringArray(p.reflectionLessons) ||
    !Array.isArray(p.diagnostics) ||
    typeof p.summary !== 'string'
  ) {
    throw new Error('The backend returned a malformed retry handoff packet.');
  }
  return {
    shouldRetry: record.shouldRetry,
    attempt: record.attempt,
    maxAttempts: record.maxAttempts,
    reason: record.reason,
    handoffPacket: {
      attempt: p.attempt,
      maxAttempts: p.maxAttempts,
      recommendedModel: p.recommendedModel as string | null,
      reflectionLessons: p.reflectionLessons,
      diagnostics: p.diagnostics,
      summary: p.summary,
    },
  };
}

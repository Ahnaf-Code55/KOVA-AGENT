export type Lease = { taskId: string; agentId: string; patterns: string[] };
export type Handoff = { taskId: string; fromAgent: string; toAgent: string; verifyStatus: string };
export type Conflict = { requestedPattern: string; heldByAgent: string; heldByTask: string };

export const MALFORMED_HARNESS_DATA = 'The backend returned malformed harness data.';
export const MALFORMED_LEASE_CONFLICTS = 'The backend returned malformed lease conflicts.';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isLease(value: unknown): value is Lease {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const lease = value as Record<string, unknown>;
  return isNonEmptyString(lease.taskId) &&
    isNonEmptyString(lease.agentId) &&
    Array.isArray(lease.patterns) &&
    lease.patterns.every(isNonEmptyString);
}

export function isHandoff(value: unknown): value is Handoff {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const handoff = value as Record<string, unknown>;
  return isNonEmptyString(handoff.taskId) &&
    isNonEmptyString(handoff.fromAgent) &&
    isNonEmptyString(handoff.toAgent) &&
    typeof handoff.verifyStatus === 'string';
}

export function isConflict(value: unknown): value is Conflict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const conflict = value as Record<string, unknown>;
  return isNonEmptyString(conflict.requestedPattern) &&
    isNonEmptyString(conflict.heldByAgent) &&
    isNonEmptyString(conflict.heldByTask);
}

/** All-or-nothing validation: mixed or malformed lists must surface an error, never be dropped. */
export function parseLeaseList(value: unknown): Lease[] {
  if (!Array.isArray(value) || !value.every(isLease)) throw new Error(MALFORMED_HARNESS_DATA);
  return value.map((lease) => ({ taskId: lease.taskId, agentId: lease.agentId, patterns: [...lease.patterns] }));
}

export function parseHandoffList(value: unknown): Handoff[] {
  if (!Array.isArray(value) || !value.every(isHandoff)) throw new Error(MALFORMED_HARNESS_DATA);
  return value.map((handoff) => ({
    taskId: handoff.taskId,
    fromAgent: handoff.fromAgent,
    toAgent: handoff.toAgent,
    verifyStatus: handoff.verifyStatus,
  }));
}

export function parseConflictList(value: unknown): Conflict[] {
  if (!Array.isArray(value) || !value.every(isConflict)) throw new Error(MALFORMED_LEASE_CONFLICTS);
  return value.map((conflict) => ({
    requestedPattern: conflict.requestedPattern,
    heldByAgent: conflict.heldByAgent,
    heldByTask: conflict.heldByTask,
  }));
}

export type HarnessEventLike = { id: number; kind: string };

/** Filter events by kind; 'all' returns the input unchanged (same reference). */
export function filterEventsByKind<T extends { kind: string }>(events: T[], kind: string): T[] {
  if (!kind || kind === 'all') return events;
  return events.filter((event) => event.kind === kind);
}

/** Sorted unique event kinds present in the list. */
export function uniqueEventKinds<T extends { kind: string }>(events: T[]): string[] {
  return [...new Set(events.map((event) => event.kind))].sort();
}

/** Merge buffered events into the displayed list, deduplicating by id. */
export function mergeBufferedEvents<T extends { id: number }>(displayed: T[], buffered: T[]): T[] {
  const seen = new Set(displayed.map((event) => event.id));
  const result = [...displayed];
  for (const event of buffered) {
    if (!seen.has(event.id)) {
      seen.add(event.id);
      result.push(event);
    }
  }
  return result;
}

/** Deduplicate events by id, keeping first occurrence. */
export function deduplicateEvents<T extends { id: number }>(events: T[]): T[] {
  const seen = new Set<number>();
  const result: T[] = [];
  for (const event of events) {
    if (!seen.has(event.id)) {
      seen.add(event.id);
      result.push(event);
    }
  }
  return result;
}

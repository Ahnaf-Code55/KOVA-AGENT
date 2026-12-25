export type HarnessEvent = {
  id: number;
  kind: string;
  actor: string;
  ts: number;
  payload: Record<string, unknown>;
};

export type EventStreamStatus = {
  running: boolean;
  port: number;
  url: string;
  subscribers: number;
  buffered: number;
  droppedEvents: number;
};

/** Mirrors src-tauri/src/events.rs EventStreamStatus (serde camelCase). */
export function isEventStreamStatus(value: unknown): value is EventStreamStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const status = value as Record<string, unknown>;
  return typeof status.running === 'boolean' &&
    typeof status.port === 'number' && Number.isInteger(status.port) && status.port >= 0 && status.port <= 65535 &&
    typeof status.url === 'string' &&
    typeof status.subscribers === 'number' && Number.isInteger(status.subscribers) && status.subscribers >= 0 &&
    typeof status.buffered === 'number' && Number.isInteger(status.buffered) && status.buffered >= 0 &&
    typeof status.droppedEvents === 'number' && Number.isInteger(status.droppedEvents) && status.droppedEvents >= 0;
}

export function parseEventStreamStatus(value: unknown): EventStreamStatus {
  if (!isEventStreamStatus(value)) throw new Error('Malformed event stream status response.');
  return value as EventStreamStatus;
}

export const LIVE_EVENT_KINDS = [
  'task_started', 'task_finished', 'lease_claimed', 'lease_released', 'verify_finished',
  'handoff_write', 'usage_ingested', 'usage_alert', 'breaker_tripped', 'breaker_recovered',
  'retry_checkpoint', 'retry_verify', 'retry_reflect', 'retry_complete', 'retry_stopped',
] as const;

export const LIVE_EVENT_LIMIT = 64;
export const LIVE_BUFFER_LIMIT = 200;

export function isHarnessEvent(value: unknown, kind?: string): value is HarnessEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return Number.isSafeInteger(event.id) &&
    typeof event.kind === 'string' &&
    (kind === undefined || event.kind === kind) &&
    typeof event.actor === 'string' &&
    typeof event.ts === 'number' && Number.isFinite(event.ts) &&
    !!event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload);
}

export function eventKindLabel(kind: string): string {
  return kind.replaceAll('_', ' ');
}

/** Newest-first, deduplicated by id and bounded. */
export function mergeLiveEvents(
  current: HarnessEvent[],
  incoming: HarnessEvent[],
  limit = LIVE_EVENT_LIMIT,
): HarnessEvent[] {
  const byId = new Map<number, HarnessEvent>();
  for (const event of current) byId.set(event.id, event);
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()]
    .sort((a, b) => b.ts - a.ts || b.id - a.id)
    .slice(0, Math.max(0, limit));
}

export function filterLiveEvents(events: HarnessEvent[], kindFilter: string): HarnessEvent[] {
  return kindFilter === 'all' ? events : events.filter((event) => event.kind === kindFilter);
}

export type LiveEventBuffer = {
  push(event: HarnessEvent): void;
  flush(): HarnessEvent[];
  clear(): void;
  size(): number;
};

/** Buffers incoming SSE events while the view is paused so nothing is lost. */
export function createLiveEventBuffer(limit = LIVE_BUFFER_LIMIT): LiveEventBuffer {
  let items: HarnessEvent[] = [];
  return {
    push(event) {
      items = mergeLiveEvents(items, [event], limit);
    },
    flush() {
      const pending = items;
      items = [];
      return pending;
    },
    clear() {
      items = [];
    },
    size() {
      return items.length;
    },
  };
}

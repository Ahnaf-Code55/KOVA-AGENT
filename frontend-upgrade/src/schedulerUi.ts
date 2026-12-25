export const SCHEDULER_MISSION_CAP = 64;
export const SCHEDULER_ID_MAX = 64;
export const SCHEDULER_NAME_MAX = 80;
export const SCHEDULER_PROMPT_MAX = 2000;
export const SCHEDULER_TARGET_MAX = 64;

const ID_RE = /^[A-Za-z0-9_-]+$/;
const TARGET_RE = /^(?:notification|relay:[A-Za-z0-9_-]+|job_queue)$/;
const WEEKDAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

/** Matches Rust `ParsedSchedule` in `src-tauri/src/scheduler.rs`. */
export type ParsedSchedule = {
  raw: string;
  kind: string;
  intervalSecs: number | null;
  hour: number | null;
  minute: number | null;
  weekday: string | null;
  summary: string;
};

/** Matches Rust `ScheduledMission` in `src-tauri/src/scheduler.rs`. */
export type ScheduledMission = {
  id: string;
  name: string;
  prompt: string;
  schedule: ParsedSchedule;
  target: string;
  paused: boolean;
  nextRunMs: number;
  updatedAt: number;
};

export function isSchedulerMissionId(value: string): boolean {
  return value.length > 0 && value.length <= SCHEDULER_ID_MAX && ID_RE.test(value);
}

export function isSchedulerTarget(value: string): boolean {
  return value.length > 0 && value.length <= SCHEDULER_TARGET_MAX && TARGET_RE.test(value);
}

export function isParsedSchedule(value: unknown): value is ParsedSchedule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return typeof p.raw === 'string' &&
    typeof p.kind === 'string' && p.kind.length > 0 &&
    (p.intervalSecs === null || (typeof p.intervalSecs === 'number' && Number.isFinite(p.intervalSecs) && p.intervalSecs > 0)) &&
    (p.hour === null || (typeof p.hour === 'number' && Number.isInteger(p.hour) && p.hour >= 0 && p.hour <= 23)) &&
    (p.minute === null || (typeof p.minute === 'number' && Number.isInteger(p.minute) && p.minute >= 0 && p.minute <= 59)) &&
    (p.weekday === null || (typeof p.weekday === 'string' && WEEKDAYS.has(p.weekday))) &&
    typeof p.summary === 'string' && p.summary.length > 0;
}

export function isScheduledMission(value: unknown): value is ScheduledMission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  return typeof m.id === 'string' && isSchedulerMissionId(m.id) &&
    typeof m.name === 'string' && m.name.length > 0 &&
    typeof m.prompt === 'string' && m.prompt.length > 0 &&
    isParsedSchedule(m.schedule) &&
    typeof m.target === 'string' && isSchedulerTarget(m.target) &&
    typeof m.paused === 'boolean' &&
    typeof m.nextRunMs === 'number' && Number.isFinite(m.nextRunMs) && m.nextRunMs >= 0 &&
    typeof m.updatedAt === 'number' && Number.isFinite(m.updatedAt) && m.updatedAt >= 0;
}

export function parseParsedSchedule(value: unknown): ParsedSchedule {
  if (!isParsedSchedule(value)) throw new Error('Malformed schedule parse result.');
  return value;
}

export function parseScheduledMission(value: unknown): ScheduledMission {
  if (!isScheduledMission(value)) throw new Error('Malformed scheduled mission response.');
  return value;
}

export function parseScheduledMissionList(value: unknown): ScheduledMission[] {
  if (!Array.isArray(value) || !value.every(isScheduledMission)) {
    throw new Error('Malformed scheduled mission list.');
  }
  return value;
}

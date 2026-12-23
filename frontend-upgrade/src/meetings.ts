export type MeetingRecord = {
  id: string;
  workspaceId: string;
  title: string;
  status: string;
  participants: string[];
  notes: string;
  createdAt: number;
};

export const MEETING_MAX_TITLE = 140;
export const MEETING_MAX_PARTICIPANTS = 32;
export const MEETING_MAX_PARTICIPANT_CHARS = 64;
export const MEETING_MAX_NOTE_BYTES = 8 * 1024;
const MEETING_ID_PATTERN = /^[A-Za-z0-9_.@-]{1,96}$/;

function truncateChars(value: string, maxChars: number): string {
  return Array.from(value).slice(0, maxChars).join('');
}

/** Mirrors the backend MeetingRecord shape and id constraints. */
export function isMeetingRecord(value: unknown): value is MeetingRecord {
  if (!value || typeof value !== 'object') return false;
  const meeting = value as Record<string, unknown>;
  return typeof meeting.id === 'string' && MEETING_ID_PATTERN.test(meeting.id) &&
    typeof meeting.workspaceId === 'string' && MEETING_ID_PATTERN.test(meeting.workspaceId) &&
    typeof meeting.title === 'string' &&
    meeting.title.trim().length > 0 &&
    Array.from(meeting.title.trim()).length <= MEETING_MAX_TITLE &&
    typeof meeting.status === 'string' &&
    Array.isArray(meeting.participants) &&
    meeting.participants.length <= MEETING_MAX_PARTICIPANTS &&
    meeting.participants.every((participant) => typeof participant === 'string') &&
    typeof meeting.notes === 'string' &&
    typeof meeting.createdAt === 'number' &&
    Number.isFinite(meeting.createdAt);
}

/** Parse comma/newline-separated participant names using the backend limits. */
export function parseParticipantsInput(input: string): string[] {
  const seen = new Set<string>();
  const participants: string[] = [];
  for (const raw of input.split(/[\n,]+/)) {
    const participant = truncateChars(raw.trim(), MEETING_MAX_PARTICIPANT_CHARS);
    if (!participant || seen.has(participant)) continue;
    seen.add(participant);
    participants.push(participant);
    if (participants.length >= MEETING_MAX_PARTICIPANTS) break;
  }
  return participants;
}

export function sortMeetings(meetings: MeetingRecord[]): MeetingRecord[] {
  return [...meetings].sort(
    (a, b) => b.createdAt - a.createdAt || a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
}

export function meetingStatusLabel(status: string): string {
  if (status === 'scheduled') return 'Scheduled';
  if (status === 'live') return 'Live';
  if (status === 'ended') return 'Ended';
  return status || 'Unknown';
}

export function formatMeetingTime(ms: number): string {
  const value = new Date(ms);
  return Number.isNaN(value.getTime()) ? 'Unknown time' : value.toLocaleString();
}

export function meetingNoteUtf8Bytes(note: string): number {
  return new TextEncoder().encode(note).length;
}

/** Mirrors `meetings_add_note`'s newline append without re-sending existing notes. */
export function appendMeetingNote(current: string, note: string): string {
  const clean = note.trim();
  if (!clean) return current;
  return current ? `${current}\n${clean}` : clean;
}

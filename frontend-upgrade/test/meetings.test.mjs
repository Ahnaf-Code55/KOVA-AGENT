import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendMeetingNote,
  formatMeetingTime,
  isMeetingRecord,
  MEETING_MAX_NOTE_BYTES,
  MEETING_MAX_PARTICIPANTS,
  meetingNoteUtf8Bytes,
  meetingStatusLabel,
  parseParticipantsInput,
  sortMeetings,
} from '../src/meetings.ts';

const meeting = {
  id: 'mtg-1000-1',
  workspaceId: 'company',
  title: 'Release review',
  status: 'scheduled',
  participants: ['Maya', 'Rafi'],
  notes: '',
  createdAt: 1000,
};

test('meeting guards accept backend records and reject malformed values', () => {
  assert.equal(isMeetingRecord(meeting), true);
  assert.equal(isMeetingRecord({ ...meeting, id: 'bad id' }), false);
  assert.equal(isMeetingRecord({ ...meeting, workspaceId: '../personal' }), false);
  assert.equal(isMeetingRecord({ ...meeting, title: '  ' }), false);
  assert.equal(isMeetingRecord({ ...meeting, title: 'a'.repeat(141) }), false);
  assert.equal(isMeetingRecord({ ...meeting, participants: 'Maya' }), false);
  assert.equal(isMeetingRecord({
    ...meeting,
    participants: Array.from({ length: MEETING_MAX_PARTICIPANTS + 1 }, (_, i) => `P${i}`),
  }), false);
  assert.equal(isMeetingRecord({ ...meeting, notes: 42 }), false);
  assert.equal(isMeetingRecord({ ...meeting, createdAt: Number.NaN }), false);
});

test('participant parsing trims, deduplicates, truncates and caps names', () => {
  assert.deepEqual(
    parseParticipantsInput(' Maya, Rafi\nMaya,  , Karan '),
    ['Maya', 'Rafi', 'Karan'],
  );
  assert.equal(parseParticipantsInput('a'.repeat(100))[0].length, 64);
  const many = Array.from({ length: 50 }, (_, i) => `Person ${i}`).join(',');
  assert.equal(parseParticipantsInput(many).length, MEETING_MAX_PARTICIPANTS);
});

test('meeting ordering, labels and time formatting stay deterministic', () => {
  const newer = { ...meeting, id: 'mtg-2000-2', title: 'Design sync', createdAt: 2000 };
  const older = { ...meeting, id: 'mtg-1000-1' };
  assert.deepEqual(
    sortMeetings([older, newer]).map((item) => item.id),
    ['mtg-2000-2', 'mtg-1000-1'],
  );
  assert.equal(meetingStatusLabel('scheduled'), 'Scheduled');
  assert.equal(meetingStatusLabel('live'), 'Live');
  assert.equal(meetingStatusLabel('ended'), 'Ended');
  assert.equal(meetingStatusLabel('archived'), 'archived');
  assert.equal(formatMeetingTime(Number.NaN), 'Unknown time');
});

test('meeting notes append like the backend and enforce the byte limit', () => {
  assert.equal(appendMeetingNote('', '  First note  '), 'First note');
  assert.equal(appendMeetingNote('First note', 'Second note'), 'First note\nSecond note');
  assert.equal(appendMeetingNote('First note', '   '), 'First note');
  assert.equal(meetingNoteUtf8Bytes('héllo'), 6);
  assert.equal(MEETING_MAX_NOTE_BYTES, 8192);
});

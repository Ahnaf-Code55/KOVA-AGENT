import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKPOINT_DIFF_FILE_LIMIT,
  REPLAY_EVENT_LIMIT,
  formatReplayEvent,
  parseCheckpointDiff,
  parseGitDiffSummary,
  parseReplayDocument,
  validateReplayEventText,
} from '../src/gitReplay.ts';

test('git diff summary validates shape and truncates oversized diffs', () => {
  assert.deepEqual(parseGitDiffSummary({ ok: true, cwd: '/repo', status: ' M file', diff: '+a', truncated: false }), {
    ok: true, cwd: '/repo', status: ' M file', diff: '+a', truncated: false,
  });
  assert.throws(() => parseGitDiffSummary({ ok: true }), /malformed diff summary/);
  const big = parseGitDiffSummary({ ok: true, cwd: '/r', status: '', diff: 'x'.repeat(600 * 1024), truncated: false });
  assert.equal(big.truncated, true);
  assert.equal(big.diff.length, 512 * 1024);
});

test('checkpoint diff preserves unicode/whitespace paths and enforces the 500-file cap', () => {
  const value = {
    id: 'cp-1',
    commit: 'abc123',
    files: [
      { path: 'résumé.txt', status: 'modified', added: 2, removed: 1 },
      { path: ' leading/trailing ', status: 'added', added: 4, removed: 0 },
      { path: 'logo.png', status: 'binary', added: 0, removed: 0 },
    ],
    insertions: 6,
    deletions: 1,
    fileCount: 3,
    truncated: false,
    identical: false,
  };
  const parsed = parseCheckpointDiff(value);
  assert.equal(parsed.files[0].path, 'résumé.txt');
  assert.equal(parsed.files[1].path, ' leading/trailing ');
  assert.equal(parsed.files[2].status, 'binary');
  assert.equal(parsed.truncated, false);

  const manyFiles = Array.from({ length: CHECKPOINT_DIFF_FILE_LIMIT + 7 }, (_, index) => ({
    path: `src/file-${index}.ts`, status: 'modified', added: 1, removed: 1,
  }));
  const capped = parseCheckpointDiff({ ...value, files: manyFiles, fileCount: manyFiles.length, truncated: false });
  assert.equal(capped.files.length, CHECKPOINT_DIFF_FILE_LIMIT);
  assert.equal(capped.fileCount, manyFiles.length);
  assert.equal(capped.truncated, true);

  const identical = parseCheckpointDiff({ ...value, files: [], insertions: 0, deletions: 0, fileCount: 0, identical: true });
  assert.equal(identical.identical, true);
  assert.throws(() => parseCheckpointDiff({ ...value, files: [{ path: 'a', status: 'weird', added: 0, removed: 0 }] }), /malformed checkpoint diff file/);
  assert.throws(() => parseCheckpointDiff({ ...value, fileCount: -1 }), /malformed checkpoint diff/);
});

test('replay history is capped to the newest 200 events', () => {
  const events = Array.from({ length: REPLAY_EVENT_LIMIT + 5 }, (_, index) => ({ index }));
  const parsed = parseReplayDocument({ events });
  assert.equal(parsed.total, 205);
  assert.equal(parsed.events.length, 200);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.events[0].index, 5);
  assert.equal(parsed.events[199].index, 204);
  assert.throws(() => parseReplayDocument({ events: 'nope' }), /malformed replay/);
  assert.throws(() => parseReplayDocument([]), /malformed replay/);
});

test('replay event JSON validation and bounded formatting', () => {
  assert.deepEqual(validateReplayEventText('{"type":"note","n":1}'), { type: 'note', n: 1 });
  assert.deepEqual(validateReplayEventText('[1,2,3]'), [1, 2, 3]);
  assert.throws(() => validateReplayEventText('  '), /Enter a replay event/);
  assert.throws(() => validateReplayEventText('{bad'), /valid JSON/);
  assert.throws(() => validateReplayEventText('"' + 'x'.repeat(40000) + '"'), /too large/);
  assert.equal(formatReplayEvent('x'.repeat(3000)).length, 2000);
  assert.equal(formatReplayEvent(undefined), 'undefined');
});

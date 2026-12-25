import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Issue #250 gap 6: calling and attachment delivery are intentionally unsupported.
// The preview UI must keep honest labels and never claim a call started or files were delivered.
const recent = readFileSync(new URL('../src/screens/Recent.tsx', import.meta.url), 'utf8');

test('Recent call controls keep preview-only no-call messaging', () => {
  assert.match(recent, /calls need a connected calling service\. No call was started\./);
  assert.match(recent, /setCall\('audio'\)/);
  assert.match(recent, /setCall\('video'\)/);
  assert.doesNotMatch(recent, /call started|call connected|connected calling service is available/i);
});

test('Recent attachment controls never claim delivery', () => {
  assert.match(recent, /File sending requires a backend upload service\. Remove attachments to send text\./);
  assert.match(recent, /Attachments are local previews until an upload service is connected\./);
  assert.doesNotMatch(recent, /attachment sent|files? delivered|upload complete/i);
});

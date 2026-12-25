import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PTY_MAX_OUTPUT_CHARS,
  appendPtyOutput,
  isPtySpawnResult,
  parsePtyArgs,
  parsePtyEnv,
  parsePtyExitPayload,
  parsePtySessionList,
  ptyDataEventName,
  ptyExitEventName,
  sanitizePtyOutput,
  validatePtyCommand,
  validatePtyCwd,
  validatePtyDimension,
  validatePtyId,
} from '../src/terminalSessions.ts';

test('PTY session IDs mirror the backend rule', () => {
  assert.equal(validatePtyId(' term-1:/a_2 '), 'term-1:/a_2');
  assert.throws(() => validatePtyId(''), /terminal session ID/);
  assert.throws(() => validatePtyId('bad id'), /Session ID/);
  assert.throws(() => validatePtyId('x'.repeat(129)), /Session ID/);
});

test('PTY command, cwd and dimensions are bounded', () => {
  assert.equal(validatePtyCommand('  /bin/zsh  '), '/bin/zsh');
  assert.throws(() => validatePtyCommand('   '), /command/);
  assert.throws(() => validatePtyCommand('/bin/zsh\0'), /NUL/);
  assert.equal(validatePtyCwd('   '), undefined);
  assert.equal(validatePtyCwd(' ~/project '), '~/project');
  assert.throws(() => validatePtyCwd('bad\0path'), /working directory/);
  assert.equal(validatePtyDimension('80', 'Columns'), 80);
  assert.equal(validatePtyDimension(24, 'Rows'), 24);
  assert.throws(() => validatePtyDimension(0, 'Rows'), /Rows/);
  assert.throws(() => validatePtyDimension(1001, 'Columns'), /Columns/);
  assert.throws(() => validatePtyDimension('12.5', 'Columns'), /Columns/);
});

test('PTY args support quotes and escapes and reject unfinished input', () => {
  assert.deepEqual(parsePtyArgs('-l -c "echo hello world" \'a b\' c\\ d'), ['-l', '-c', 'echo hello world', 'a b', 'c d']);
  assert.deepEqual(parsePtyArgs('   '), []);
  assert.throws(() => parsePtyArgs('"unclosed'), /unclosed quote/);
  assert.throws(() => parsePtyArgs('trailing\\'), /unfinished escape/);
  assert.throws(() => parsePtyArgs(Array.from({ length: 65 }, () => 'a').join(' ')), /64 arguments/);
});

test('PTY env lines mirror the backend blocklist', () => {
  assert.deepEqual(parsePtyEnv('KOVA_MODE=dev\n# comment\n\nEMPTY='), { KOVA_MODE: 'dev', EMPTY: '' });
  assert.throws(() => parsePtyEnv('PATH=/usr/bin'), /blocked/);
  assert.throws(() => parsePtyEnv('LD_PRELOAD=/tmp/x.so'), /blocked/);
  assert.throws(() => parsePtyEnv('GIT_DIR=/tmp/repo'), /blocked/);
  assert.throws(() => parsePtyEnv('NODE_OPTIONS=--eval'), /blocked/);
  assert.throws(() => parsePtyEnv('1BAD=x'), /invalid variable name/);
  assert.throws(() => parsePtyEnv('NO_EQUALS'), /KEY=VALUE/);
});

test('PTY response and event parsers validate shapes', () => {
  assert.equal(isPtySpawnResult({ ok: true, id: 'term-1' }), true);
  assert.equal(isPtySpawnResult({ ok: true, id: 'bad id' }), false);
  assert.equal(isPtySpawnResult({ ok: true }), false);
  assert.deepEqual(parsePtyExitPayload({ id: 'term-1', exitCode: null }), { id: 'term-1', exitCode: null });
  assert.deepEqual(parsePtyExitPayload({ id: 'term-1', exitCode: 7 }), { id: 'term-1', exitCode: 7 });
  assert.equal(parsePtyExitPayload({ id: 'term-1', exitCode: -1 }), null);
  assert.equal(parsePtyExitPayload({ id: 'bad id', exitCode: 0 }), null);
  assert.deepEqual(parsePtySessionList(['b', 'a', 'b', 'bad id', 4]), ['a', 'b']);
  assert.throws(() => parsePtySessionList('nope'), /malformed/);
  assert.equal(ptyDataEventName('term-1'), 'pty:data:term-1');
  assert.equal(ptyExitEventName('term-1'), 'pty:exit:term-1');
});

test('PTY output strips ANSI controls and keeps a bounded tail', () => {
  assert.equal(sanitizePtyOutput('\u001b[31mred\u001b[0m\u0007\n'), 'red\n');
  assert.equal(appendPtyOutput('abc', 'def', 4), 'cdef');
  assert.equal(appendPtyOutput('a'.repeat(PTY_MAX_OUTPUT_CHARS), 'tail').length, PTY_MAX_OUTPUT_CHARS);
  assert.ok(appendPtyOutput('x'.repeat(10), 'tail').endsWith('tail'));
});

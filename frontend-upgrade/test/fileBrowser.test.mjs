import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FS_MAX_WRITE_BYTES,
  guardConfigPatch,
  parseConfigObject,
  parseDirEntries,
  parseStatInfo,
  stringifyConfig,
  validateConfigPatchText,
  validateFileWriteContent,
  validateFsPath,
} from '../src/fileBrowser.ts';

test('filesystem paths reject traversal and NUL', () => {
  assert.equal(validateFsPath(' ~/project/src '), '~/project/src');
  assert.throws(() => validateFsPath('   '), /required/);
  assert.throws(() => validateFsPath('src/../secret'), /traversal/);
  assert.throws(() => validateFsPath('bad\0path'), /Path/);
  assert.throws(() => validateFsPath('x'.repeat(1025)), /Path/);
});

test('directory entries and stats are validated and sorted folders first', () => {
  const entries = parseDirEntries([
    { name: 'zeta.ts', path: '/repo/zeta.ts', isDir: false, size: 10 },
    { name: 'src', path: '/repo/src', isDir: true, size: 0 },
    { name: 'alpha.ts', path: '/repo/alpha.ts', isDir: false, size: 5 },
    { name: 'bad', path: '/repo/bad', isDir: false, size: -1 },
    { name: 'bad2', path: '/repo/bad2', isDir: 'yes', size: 1 },
    null,
  ]);
  assert.deepEqual(entries.map(entry => entry.name), ['src', 'alpha.ts', 'zeta.ts']);
  assert.throws(() => parseDirEntries('nope'), /malformed/);
  assert.deepEqual(parseStatInfo({ exists: true, isDir: false, isFile: true, size: 12, path: '/repo/a' }), {
    exists: true, isDir: false, isFile: true, size: 12, path: '/repo/a',
  });
  assert.throws(() => parseStatInfo({ exists: 'yes' }), /malformed/);
});

test('file writes are bounded at 10 MB', () => {
  assert.equal(validateFileWriteContent('hello'), 'hello');
  assert.throws(() => validateFileWriteContent(4), /text/);
  assert.throws(() => validateFileWriteContent('a'.repeat(FS_MAX_WRITE_BYTES + 1)), /10 MB/);
});

test('config patch validation blocks settings and credential-shaped content', () => {
  assert.deepEqual(validateConfigPatchText('{"ui":{"density":"compact"}}'), { ui: { density: 'compact' } });
  assert.throws(() => validateConfigPatchText('not json'), /valid JSON/);
  assert.throws(() => validateConfigPatchText('[]'), /JSON object/);
  assert.throws(() => validateConfigPatchText('{"settings":{"theme":"dark"}}'), /Workspace settings/);
  assert.throws(() => validateConfigPatchText('{"apiKey":"abc"}'), /credential-named/);
  assert.throws(() => validateConfigPatchText('{"nested":{"access_token":"abc"}}'), /credential-named/);
  assert.throws(() => validateConfigPatchText('{"note":"ghp_abcdef0123456789"}'), /secret or API key/);
  assert.throws(() => validateConfigPatchText('{"header":"Bearer abc.def"}'), /secret or API key/);
  assert.doesNotThrow(() => guardConfigPatch({ label: 'task-runner', theme: 'dark' }));
  assert.throws(() => guardConfigPatch({ nested: ['sk-live-123'] }), /secret or API key/);
  const parsed = parseConfigObject({ theme: 'light' });
  assert.match(stringifyConfig(parsed), /"theme": "light"/);
  assert.throws(() => parseConfigObject(null), /malformed config/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTEXT_MAX_SYNTAX_CHARS,
  MALFORMED_OUTLINE,
  MALFORMED_RELATED_FILES,
  MALFORMED_SYNTAX,
  formatSavedPct,
  normalizeExtension,
  outlineLines,
  parseOutline,
  parseRelatedFiles,
  parseSyntaxCheck,
  previewSyntaxLines,
  sanitizeContextError,
  syntaxErrorLines,
  validateRelativePath,
  validateRepoCwd,
  validateSyntaxContent,
} from '../src/contextExplorer.ts';

test('relative path validation blocks traversal, absolute and drive paths', () => {
  assert.equal(validateRelativePath('  src-tauri/src/lib.rs  '), 'src-tauri/src/lib.rs');
  assert.equal(validateRelativePath('frontend-upgrade/src/App.tsx'), 'frontend-upgrade/src/App.tsx');
  for (const bad of ['', '   ', '../secret.rs', 'src/../secret.rs', 'src\\..\\secret.rs', '/etc/passwd', '\\\\server\\share', 'C:\\Windows\\win.ini', 'c:/secret', 'src/\0/file']) {
    assert.throws(() => validateRelativePath(bad), Error, `expected rejection for ${JSON.stringify(bad)}`);
  }
  assert.throws(() => validateRelativePath('a'.repeat(600)), /valid relative file path/i);
  assert.throws(() => validateRelativePath(42), /relative file path/i);
});

test('repo and extension validation bound inputs', () => {
  assert.equal(validateRepoCwd(undefined), null);
  assert.equal(validateRepoCwd(''), null);
  assert.equal(validateRepoCwd('  /home/user/repo  '), '/home/user/repo');
  assert.throws(() => validateRepoCwd('repo\0bad'), /valid repository path/i);
  assert.throws(() => validateRepoCwd('x'.repeat(1100)), /valid repository path/i);
  assert.equal(normalizeExtension('.TSX'), 'tsx');
  assert.equal(normalizeExtension('json'), 'json');
  assert.throws(() => normalizeExtension(''));
  assert.throws(() => normalizeExtension('../rs'));
  assert.throws(() => normalizeExtension('x'.repeat(20)));
});

test('syntax content validation enforces non-empty and byte/character cap', () => {
  assert.equal(validateSyntaxContent('fn main() {}'), 'fn main() {}');
  assert.throws(() => validateSyntaxContent('   '), /paste code/i);
  assert.throws(() => validateSyntaxContent('x'.repeat(CONTEXT_MAX_SYNTAX_CHARS + 1)), /256 KB/i);
  assert.throws(() => validateSyntaxContent('ok\0bad'), /NUL/i);
});

test('dependency graph guard accepts valid data and rejects malformed or escaped paths', () => {
  const payload = {
    target: 'src/main.ts',
    imports: ['src/api.ts'],
    importedBy: ['src/app.tsx'],
    transitive: ['src/util.ts'],
  };
  const parsed = parseRelatedFiles(payload);
  assert.deepEqual(parsed, payload);
  assert.notEqual(parsed.imports, payload.imports);

  assert.equal(parseRelatedFiles({ ...payload, imports: [] }).imports.length, 0);
  for (const bad of [
    null,
    [],
    { ...payload, target: '../escape.ts' },
    { ...payload, target: '/etc/passwd' },
    { ...payload, imports: 'nope' },
    { ...payload, imports: ['../escape.ts'] },
    { ...payload, imports: ['/abs.ts'] },
    { ...payload, transitive: Array.from({ length: 201 }, (_, i) => `src/f${i}.ts`) },
  ]) {
    assert.throws(() => parseRelatedFiles(bad), new RegExp(MALFORMED_RELATED_FILES.slice(0, 20)));
  }
});

test('outline guard validates stats and exact savedPct bounds', () => {
  const payload = {
    path: 'src/lib.rs',
    totalLines: 100,
    outlineLines: 12,
    originalBytes: 4096,
    outlineBytes: 1024,
    savedPct: 75,
    outline: 'L1: pub fn alpha()\nL20: pub struct Thing',
  };
  assert.deepEqual(parseOutline(payload), payload);
  assert.equal(formatSavedPct(75), '75.00% saved');
  assert.equal(formatSavedPct(12.345), '12.35% saved');
  assert.equal(formatSavedPct(Number.NaN), '0.00% saved');
  assert.deepEqual(outlineLines(payload.outline), ['L1: pub fn alpha()', 'L20: pub struct Thing']);

  for (const bad of [
    null,
    { ...payload, path: '../lib.rs' },
    { ...payload, totalLines: -1 },
    { ...payload, originalBytes: 1.5 },
    { ...payload, savedPct: 101 },
    { ...payload, savedPct: Number.NaN },
    { ...payload, outline: 'L1: x\0bad' },
    { ...payload, outlineLines: '12' },
  ]) {
    assert.throws(() => parseOutline(bad), new RegExp(MALFORMED_OUTLINE.slice(0, 20)));
  }
});

test('syntax check guard validates issue lines and ok consistency', () => {
  const ok = parseSyntaxCheck({ ok: true, language: 'rs', errors: [] });
  assert.deepEqual(ok, { ok: true, language: 'rs', errors: [] });
  const failed = parseSyntaxCheck({
    ok: false,
    language: 'json',
    errors: [{ line: 2, message: 'expected value at line 2' }],
  });
  assert.equal(failed.ok, false);
  assert.deepEqual([...syntaxErrorLines(failed)], [2]);

  for (const bad of [
    null,
    { ok: true, language: 'rs', errors: [{ line: 1, message: 'x' }] },
    { ok: false, language: 'rs', errors: [] },
    { ok: false, language: 'rs', errors: [{ line: 0, message: 'x' }] },
    { ok: false, language: 'rs', errors: [{ line: 1.5, message: 'x' }] },
    { ok: false, language: 'rs', errors: [{ line: 1, message: '' }] },
    { ok: false, language: '../bad', errors: [] },
  ]) {
    assert.throws(() => parseSyntaxCheck(bad), new RegExp(MALFORMED_SYNTAX.slice(0, 20)));
  }
});

test('context errors stay readable and scrub host paths', () => {
  assert.equal(
    sanitizeContextError(new Error('traversal rejected: ../secret')),
    'Path must be relative and stay inside the repository root.',
  );
  assert.equal(
    sanitizeContextError('target path escapes repository root'),
    'Path must be relative and stay inside the repository root.',
  );
  assert.equal(
    sanitizeContextError('failed resolving /home/tanjidur/private/repo/secret.rs: No such file'),
    'The requested file could not be found inside the repository.',
  );
  assert.equal(
    sanitizeContextError('repo_cwd does not exist or is not a directory'),
    'Repository path is invalid or unavailable.',
  );
  assert.equal(
    sanitizeContextError('Command ox_outline not found'),
    'This backend build does not expose the requested context command yet.',
  );
  assert.equal(
    sanitizeContextError('backend crashed reading /home/tanjidur/secret/file and C:\\Users\\me\\secret'),
    'backend crashed reading [path] and [path]',
  );
  assert.ok(sanitizeContextError('x'.repeat(1000)).length <= 240);
  assert.equal(sanitizeContextError(''), 'The context request failed. Try again.');
});

test('syntax preview is bounded and marks only requested lines', () => {
  const many = Array.from({ length: 450 }, (_, i) => `line ${i + 1}`).join('\n');
  const preview = previewSyntaxLines(many);
  assert.equal(preview.lines.length, 400);
  assert.equal(preview.truncated, true);
  assert.equal(previewSyntaxLines('one\ntwo').truncated, false);
  assert.deepEqual([...syntaxErrorLines({ ok: false, language: 'rs', errors: [{ line: 3, message: 'bad' }, { line: 3, message: 'duplicate' }] })], [3]);
});

test('malformed context errors also redact host paths', () => {
  const message = sanitizeContextError('Malformed response from /home/user/private/file.rs');
  assert.equal(message, 'Malformed response from [path]');
});

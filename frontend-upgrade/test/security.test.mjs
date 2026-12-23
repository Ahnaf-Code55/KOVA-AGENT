import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = join(here, '..');
const repoRoot = join(frontendRoot, '..');

function sourceFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(tsx?|html)$/.test(entry)) files.push(path);
  }
  return files;
}

function cspDirectives() {
  const config = JSON.parse(readFileSync(join(repoRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const directives = new Map();
  for (const part of config.app.security.csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) directives.set(tokens[0], tokens.slice(1));
  }
  return directives;
}

test('frontend source has no HTML injection or dynamic code sinks', () => {
  const sinks = [
    /dangerouslySetInnerHTML/,
    /\.innerHTML\b/,
    /\.outerHTML\b/,
    /insertAdjacentHTML/,
    /document\.write\s*\(/,
    /\beval\s*\(/,
    /new\s+Function\s*\(/,
    /javascript:/i,
  ];
  for (const file of sourceFiles(join(frontendRoot, 'src'))) {
    const source = readFileSync(file, 'utf8');
    for (const sink of sinks) {
      assert.doesNotMatch(source, sink, `${file} matches forbidden sink ${sink}`);
    }
  }
  assert.doesNotMatch(readFileSync(join(frontendRoot, 'index.html'), 'utf8'), /javascript:/i);
});

test('Tauri CSP stays on self and the loopback SSE endpoint', () => {
  const csp = cspDirectives();
  assert.deepEqual(csp.get('default-src'), ["'self'"]);
  assert.deepEqual(csp.get('script-src'), ["'self'"]);
  assert.deepEqual(csp.get('connect-src'), [
    "'self'", 'http://127.0.0.1:48125', 'http://localhost:48125',
  ]);
  assert.deepEqual(csp.get('object-src'), ["'none'"]);
  assert.deepEqual(csp.get('base-uri'), ["'self'"]);
  assert.deepEqual(csp.get('frame-src'), ["'none'"]);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(csp.get('form-action'), ["'self'"]);
  assert.ok(csp.get('style-src')?.includes("'unsafe-inline'"));
  assert.ok(!csp.get('script-src')?.some(value => value.includes('unsafe')));
  assert.ok(![...csp.values()].flat().some(value => value === '*' || value.startsWith('https://') || value.startsWith('wss://')));
});

test('Tauri capability is limited to the main window and core defaults', () => {
  const capability = JSON.parse(readFileSync(join(repoRoot, 'src-tauri', 'capabilities', 'default.json'), 'utf8'));
  assert.deepEqual(capability.windows, ['main']);
  assert.deepEqual(capability.permissions, ['core:default']);
  const capabilityFiles = readdirSync(join(repoRoot, 'src-tauri', 'capabilities')).filter(name => name.endsWith('.json'));
  assert.deepEqual(capabilityFiles, ['default.json']);
});

test('frontend dependencies do not include the retired Electron preview', () => {
  const pkg = JSON.parse(readFileSync(join(frontendRoot, 'package.json'), 'utf8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.ok(!Object.keys(deps).some(name => /electron/i.test(name)));
  assert.ok(!Object.keys(pkg.scripts ?? {}).some(name => name === 'desktop'));
  assert.equal(existsSync(join(frontendRoot, 'desktop.cjs')), false);
});

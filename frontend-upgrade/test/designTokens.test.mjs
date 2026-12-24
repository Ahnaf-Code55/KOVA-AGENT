import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const frontendRoot = join(here, '..');
const read = (path) => readFileSync(join(frontendRoot, path), 'utf8');

test('shared design tokens define light, dark, shell, status and v1 screen tokens', () => {
  const tokens = read('src/tokens.css');
  for (const token of [
    '--bg', '--surface', '--line', '--text', '--muted', '--accent', '--soft', '--hover',
    '--rail', '--sidebar', '--shell-active', '--shell-line', '--shell-ink', '--shell-mark',
    '--radius-sm', '--radius-md', '--radius-lg', '--shadow-xs', '--shadow-sm', '--shadow-lg',
    '--topbar-height', '--rail-width', '--sidebar-width', '--success', '--warning', '--danger', '--info',
  ]) {
    assert.match(tokens, new RegExp(`${token}:`), `missing ${token}`);
  }
  assert.match(tokens, /:root\s*\{/);
  assert.match(tokens, /\[data-theme="dark"\]\s*\{/);
  assert.match(tokens, /--accent-ink:/);
  assert.match(tokens, /--focus:/);
});

test('app imports tokens before screen styles and uses the official KOVA mark', () => {
  const main = read('src/main.tsx');
  const tokensImport = main.indexOf("import './tokens.css'");
  const styleImport = main.indexOf("import './style.css'");
  assert.ok(tokensImport >= 0, 'tokens.css must be imported');
  assert.ok(styleImport > tokensImport, 'tokens.css must load before style.css');
  assert.match(main, /kova-logo\.png/);
  assert.equal(existsSync(join(frontendRoot, 'src/assets/kova-logo.png')), true);
});

test('shell and legacy style no longer duplicate the root palette', () => {
  const style = read('src/style.css');
  const shell = read('src/shell.css');
  assert.ok(!style.includes('--accent:#2458ce'));
  assert.ok(!shell.includes('--rail: #e9e9e6'));
  assert.ok(shell.includes('var(--rail-width)'));
  assert.ok(shell.includes('var(--topbar-height)'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EXTENSION_MAX_ARGS,
  EXTENSION_MAX_MANIFEST_CHARS,
  extensionKindLabel,
  formatManifestForDisplay,
  isLoopbackHost,
  parseMcpArgLine,
  parseMcpServer,
  parseMcpServers,
  parseMcpTools,
  parsePluginBundle,
  parsePluginBundles,
  parsePluginInspection,
  validateBundlePath,
  validateExtensionId,
  validateExtensionSecretName,
  validateMcpCommand,
  validateMcpServerInput,
  validateMcpUrl,
} from '../src/extensions.ts';

const screenSource = readFileSync(new URL('../src/screens/Extensions.tsx', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
const settingsSource = readFileSync(new URL('../src/screens/Settings.tsx', import.meta.url), 'utf8');

test('MCP command validation accepts binary names only', () => {
  assert.equal(validateMcpCommand(' ox-ctx '), 'ox-ctx');
  assert.equal(validateMcpCommand('node.exe'), 'node.exe');
  for (const bad of ['/usr/bin/node', 'C:\\tools\\server.exe', '../evil', 'node --inspect', 'node;rm -rf /', '$(id)', 'node`id`', '']) {
    assert.throws(() => validateMcpCommand(bad), /command/i, bad);
  }
});

test('MCP argument parser handles quotes and rejects unclosed/invalid lists', () => {
  assert.deepEqual(parseMcpArgLine('--root "/tmp/my repo" --flag'), ['--root', '/tmp/my repo', '--flag']);
  assert.deepEqual(parseMcpArgLine("--name 'a b'"), ['--name', 'a b']);
  assert.deepEqual(parseMcpArgLine(''), []);
  assert.throws(() => parseMcpArgLine('--root "unclosed'), /unclosed quote/);
  assert.throws(() => parseMcpArgLine(`--bad\nline`), /control characters/);
  assert.throws(() => parseMcpArgLine(Array.from({ length: EXTENSION_MAX_ARGS + 1 }, () => 'x').join(' ')), /32 arguments/);
});

test('MCP URL validation allows HTTPS and loopback HTTP only, without embedded credentials', () => {
  assert.equal(validateMcpUrl('https://mcp.example.com/mcp'), 'https://mcp.example.com/mcp');
  assert.equal(validateMcpUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
  assert.equal(validateMcpUrl('http://localhost:8787/mcp'), 'http://localhost:8787/mcp');
  assert.equal(validateMcpUrl('http://[::1]:8787/mcp'), 'http://[::1]:8787/mcp');
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('example.com'), false);
  for (const bad of [
    'http://mcp.example.com/mcp',
    'ftp://mcp.example.com/mcp',
    'https://user:pass@mcp.example.com/mcp',
    'https://mcp.example.com/mcp?api_key=sk-proj-1234567890',
    'https://mcp.example.com/mcp with space',
    'not a url',
  ]) {
    assert.throws(() => validateMcpUrl(bad), /URL|credentials|https|Vault/, bad);
  }
});

test('Vault secret references reject raw secret-shaped values', () => {
  assert.equal(validateExtensionSecretName('mcp.api_key'), 'mcp.api_key');
  assert.equal(validateExtensionSecretName('github_token'), 'github_token');
  assert.equal(validateExtensionSecretName(''), null);
  assert.equal(validateExtensionSecretName(null), null);
  for (const bad of ['sk-proj-abcdef123456', 'ghp_abcdefghijklmnop', 'bearer abcdef', 'plainvalue', 'bad key', 'a/b']) {
    assert.throws(() => validateExtensionSecretName(bad), /Vault|secret|key/i, bad);
  }
});

test('MCP server input validation separates transports and keeps credentials out', () => {
  assert.deepEqual(validateMcpServerInput({
    id: 'docs', name: 'Docs server', transport: 'stdio', command: 'ox-ctx', args: ['--root', '/repo'], secretName: null,
  }), {
    id: 'docs', name: 'Docs server', transport: 'stdio', command: 'ox-ctx', args: ['--root', '/repo'],
    url: null, secretName: null,
  });
  assert.deepEqual(validateMcpServerInput({
    id: 'remote', name: 'Remote', transport: 'https', command: null, args: [], url: 'https://mcp.example.com/mcp', secretName: 'remote_api_key',
  }), {
    id: 'remote', name: 'Remote', transport: 'https', command: null, args: [],
    url: 'https://mcp.example.com/mcp', secretName: 'remote_api_key',
  });
  assert.throws(() => validateMcpServerInput({
    id: 'remote', name: 'Remote', transport: 'https', command: 'node', url: 'https://mcp.example.com/mcp',
  }), /HTTPS servers use a URL/);
  assert.throws(() => validateMcpServerInput({
    id: 'bad/id', name: 'Bad', transport: 'stdio', command: 'node',
  }), /server ID/);
  assert.throws(() => validateExtensionId('../escape'), /server ID|ID/);
});

test('backend MCP and tool payload parsers filter malformed rows', () => {
  const servers = parseMcpServers([
    { id: 'remote', name: 'Remote', transport: 'https', url: 'https://mcp.example.com/mcp', secretName: 'remote_api_key', enabled: true },
    { id: 'local', name: 'Local', transport: 'stdio', command: 'ox-ctx', args: ['--root', '/repo'], enabled: false },
    { id: 'evil', name: 'Evil', transport: 'stdio', command: 'node;rm -rf /' },
    { id: 'evil-url', name: 'Evil URL', transport: 'https', url: 'https://user:pass@example.com/mcp' },
    { id: 'raw-secret', name: 'Raw secret', transport: 'https', url: 'https://mcp.example.com/mcp', secretName: 'ghp_abcdefghijklmnop' },
    { id: 'ctrl-name', name: 'bad\u0000name', transport: 'stdio', command: 'ox-ctx' },
    { id: 'secret-url', name: 'Secret URL', transport: 'https', url: 'https://example.com/mcp?x=ghp_abcdef' },
  ]);
  assert.deepEqual(servers.map(server => server.id), ['local', 'remote']);
  assert.equal(parseMcpServer({ server: { id: 'local', name: 'Local', transport: 'stdio', command: 'ox-ctx' } }).id, 'local');
  assert.throws(() => parseMcpServer({ id: 'bad/id' }), /malformed/);

  const tools = parseMcpTools([
    { name: 'z_tool', description: '  last  ' },
    { name: 'a_tool', description: 'first' },
    { name: 'bad\nname', description: 'skip' },
    { name: null },
  ]);
  assert.deepEqual(tools, [
    { name: 'a_tool', description: 'first' },
    { name: 'z_tool', description: 'last' },
  ]);
  assert.throws(() => parseMcpTools('nope'), /malformed/);
});

test('bundle path validation blocks traversal and control characters', () => {
  assert.equal(validateBundlePath(' /home/me/plugins/demo '), '/home/me/plugins/demo');
  assert.equal(validateBundlePath('C:\\Users\\me\\skills\\demo'), 'C:\\Users\\me\\skills\\demo');
  for (const bad of ['', '../secret', '/home/me/plugins/../../etc', 'C:\\plugins\\..\\secret', '/tmp/bad\u0000path', '/tmp/bad\npath']) {
    assert.throws(() => validateBundlePath(bad), /path|traversal|control/i, bad);
  }
});

test('plugin manifest parsing validates shape and redacts credential-shaped preview fields', () => {
  const inspection = parsePluginInspection({
    id: 'demo-skill',
    kind: 'skill',
    manifestFile: 'SKILL.md',
    manifest: {
      name: 'Demo skill',
      token: 'super-secret',
      apiKey: 'abc123',
      nested: { authorization: 'Bearer abcdef', note: 'safe' },
      raw: 'ghp_abcdefghijklmnopqrstuvwxyz',
      list: ['sk-proj-1234567890', 'ok'],
    },
  });
  assert.equal(inspection.id, 'demo-skill');
  const preview = formatManifestForDisplay(inspection);
  assert.doesNotMatch(preview, /super-secret|abc123|Bearer abcdef|ghp_abcdefghijklmnopqrstuvwxyz|sk-proj-1234567890/);
  assert.match(preview, /\[redacted\]/);
  assert.match(preview, /"note": "safe"/);
  assert.ok(preview.length <= EXTENSION_MAX_MANIFEST_CHARS);

  assert.throws(() => parsePluginInspection({ id: 'demo', kind: 'plugin', manifestFile: 'run.sh', manifest: {} }), /malformed/);
  assert.throws(() => parsePluginInspection({ id: 'demo', kind: 'plugin', manifestFile: '../plugin.json', manifest: {} }), /malformed/);
  assert.throws(() => parsePluginInspection({ id: 'demo', kind: 'plugin', manifestFile: '/etc/plugin.json', manifest: {} }), /malformed/);
  assert.throws(() => parsePluginInspection({ id: 'demo', kind: 'wat', manifestFile: 'plugin.json', manifest: {} }), /malformed/);
  assert.throws(() => parsePluginInspection({ id: 'demo', kind: 'plugin', manifestFile: 'plugin.json', manifest: [] }), /malformed/);
  assert.throws(() => parsePluginInspection(null), /malformed/);
});

test('plugin bundle parsers and labels match the frontend contract', () => {
  const bundles = parsePluginBundles([
    { id: 's1', name: 'Skill One', kind: 'skill', version: '1.0.0', description: 'desc', enabled: true, path: '/plugins/s1', manifestFile: 'SKILL.md' },
    { id: 'p1', name: 'Plugin One', kind: 'plugin', enabled: false, path: '/plugins/p1', manifestFile: 'plugin.json' },
    { id: 'bad', name: 'Bad manifest', kind: 'plugin', path: '/plugins/bad', manifestFile: 'index.js' },
  ]);
  assert.deepEqual(bundles.map(bundle => bundle.id), ['p1', 's1']);
  assert.equal(parsePluginBundle({ bundle: bundles[0] }).id, 'p1');
  assert.throws(() => parsePluginBundle({ id: 'x' }), /malformed/);
  assert.equal(extensionKindLabel('plugin'), 'Plugin');
  assert.equal(extensionKindLabel('skill'), 'Skill');
});

test('Extensions UI wires all registry IPC commands with camelCase arguments', () => {
  for (const command of [
    'mcp_server_list', 'mcp_server_add', 'mcp_server_set_enabled', 'mcp_server_remove', 'mcp_server_tools',
    'plugin_bundle_list', 'plugin_bundle_inspect', 'plugin_bundle_add', 'plugin_bundle_set_enabled', 'plugin_bundle_remove',
  ]) {
    assert.match(screenSource, new RegExp(command), `Missing ${command}`);
  }
  assert.match(screenSource, /invoke<unknown>\('mcp_server_add',\s*\{[\s\S]*?secretName:/);
  assert.match(screenSource, /invoke<unknown>\('mcp_server_set_enabled',\s*\{\s*id:\s*server\.id,\s*enabled:/);
  assert.match(screenSource, /invoke<unknown>\('plugin_bundle_set_enabled',\s*\{\s*id:\s*bundle\.id,\s*enabled:/);
  assert.doesNotMatch(screenSource, /\b(?:secret_name|manifest_file|set_enabled)\s*:/);
  assert.doesNotMatch(screenSource, /\beval\s*\(|new Function\s*\(/);
  assert.match(screenSource, /formatManifestForDisplay/);
  assert.match(screenSource, /validateMcpServerInput/);
  assert.match(screenSource, /validateBundlePath/);
});

test('Extensions is linked from the sidebar, Settings, and command palette', () => {
  assert.match(mainSource, /import Extensions from '\.\/screens\/Extensions'/);
  assert.match(mainSource, /'Extensions': 'cube'/);
  assert.match(mainSource, /section === 'Extensions' && <Extensions/);
  assert.match(settingsSource, /activeSection === 'extensions' && <ExtensionsSettingsPanel/);
});

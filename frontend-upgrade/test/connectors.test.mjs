import test from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTOR_CATALOG } from '../src/connectorCatalog.ts';
import { validateMcpServerInput } from '../src/extensions.ts';

test('every app connector preset passes strict MCP validation without raw secrets', () => {
  assert.ok(CONNECTOR_CATALOG.length >= 12);
  const seen = new Set();
  for (const preset of CONNECTOR_CATALOG) {
    assert.ok(!seen.has(preset.id), `duplicate connector id: ${preset.id}`);
    seen.add(preset.id);
    const validated = validateMcpServerInput({
      id: preset.id,
      name: preset.name,
      transport: preset.transport,
      command: preset.command,
      args: preset.args,
      url: preset.url,
      secretName: preset.suggestedSecretName,
    });
    assert.equal(validated.id, preset.id);
    if (preset.transport === 'https') {
      assert.ok(
        preset.url?.startsWith('https://') ||
          preset.url?.startsWith('http://127.0.0.1') ||
          preset.url?.startsWith('http://localhost'),
        `${preset.id} must use https:// or loopback http://`,
      );
    } else {
      assert.equal(preset.command, 'npx');
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/screens/Jobs.tsx', import.meta.url), 'utf8');

test('job commands pass the Tauri camelCase arguments', () => {
  for (const [command, keys] of Object.entries({
    job_list: ['workspaceId'],
    job_enqueue: ['workspaceId', 'maxRetries'],
    job_claim_next: ['workspaceId', 'agentId'],
    job_complete: ['workspaceId', 'id'],
    job_fail: ['workspaceId', 'id', 'error'],
    job_cancel: ['workspaceId', 'id'],
  })) {
    const args = source.match(new RegExp(`invoke<unknown>\\('${command}',\\s*\\{([^}]*)\\}`))?.[1];
    assert.ok(args, `Missing ${command} payload`);
    for (const key of keys) assert.match(args, new RegExp(`\\b${key}\\b`), command);
    assert.doesNotMatch(args, /\b(?:workspace_id|max_retries|agent_id)\s*:/, command);
  }
});

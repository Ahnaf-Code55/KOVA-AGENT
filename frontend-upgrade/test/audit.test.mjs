import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const mod = await import(pathToFileURL(path.resolve('src/audit.ts')).href);

test('isAuditEntry accepts valid entry', () => {
  const entry = { id: 'aud-1', timestampMs: 1000, category: 'harness', action: 'lease', actor: 'system', detail: {} };
  assert.equal(mod.isAuditEntry(entry), true);
});

test('isAuditEntry rejects malformed', () => {
  assert.equal(mod.isAuditEntry(null), false);
  assert.equal(mod.isAuditEntry({ id: 'x' }), false);
  assert.equal(mod.isAuditEntry({ id: 'x', timestampMs: -1, category: 'c', action: 'a', actor: 's', detail: {} }), false);
});

test('parseAuditList throws on malformed', () => {
  assert.throws(() => mod.parseAuditList([{ id: 'x' }]), /malformed audit entry/i);
});

test('filterAuditEntries filters by category', () => {
  const entries = [
    { id: '1', timestampMs: 1, category: 'Harness', action: 'a', actor: 's', detail: {} },
    { id: '2', timestampMs: 2, category: 'Runner', action: 'b', actor: 's', detail: {} },
  ];
  const filtered = mod.filterAuditEntries(entries, 'harness');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '1');
});

test('filterAuditEntries returns all when null', () => {
  const entries = [
    { id: '1', timestampMs: 1, category: 'Harness', action: 'a', actor: 's', detail: {} },
    { id: '2', timestampMs: 2, category: 'Runner', action: 'b', actor: 's', detail: {} },
  ];
  assert.equal(mod.filterAuditEntries(entries, null).length, 2);
});

test('auditCategories returns sorted unique', () => {
  const entries = [
    { id: '1', timestampMs: 1, category: 'Runner', action: 'a', actor: 's', detail: {} },
    { id: '2', timestampMs: 2, category: 'Harness', action: 'b', actor: 's', detail: {} },
    { id: '3', timestampMs: 3, category: 'Runner', action: 'c', actor: 's', detail: {} },
  ];
  assert.deepEqual(mod.auditCategories(entries), ['Harness', 'Runner']);
});

test('buildExportFilename produces jsonl name', () => {
  const name = mod.buildExportFilename(1700000000000);
  assert.match(name, /^audit-.*\.jsonl$/);
});

test('parseAuditStats validates', () => {
  const stats = mod.parseAuditStats({ totalEvents: 2, earliestMs: 1, latestMs: 2, byCategory: { harness: 2 } });
  assert.equal(stats.totalEvents, 2);
  assert.equal(stats.byCategory.harness, 2);
});

test('audit guards reject fractional timestamps and incomplete stats', () => {
  assert.equal(mod.isAuditEntry({ id: 'x', timestampMs: 1.5, category: 'c', action: 'a', actor: 's', detail: null }), false);
  assert.equal(mod.isAuditEntry({ id: 'x', timestampMs: 1, category: 'c', action: 'a', actor: 's' }), false);
  assert.equal(mod.isAuditStats({ totalEvents: 1, earliestMs: null, byCategory: {} }), false);
  assert.equal(mod.isAuditStats({ totalEvents: 1.5, earliestMs: null, latestMs: null, byCategory: {} }), false);
  assert.equal(mod.isAuditStats({ totalEvents: 1, earliestMs: null, latestMs: null, byCategory: { harness: -1 } }), false);
});

test('audit filters and filenames are defensive', () => {
  const entries = [
    { id: '1', timestampMs: 1, category: 'Harness', action: 'a', actor: 's', detail: {} },
  ];
  const all = mod.filterAuditEntries(entries, '  ');
  assert.deepEqual(all, entries);
  assert.notEqual(all, entries);
  assert.equal(mod.formatAuditTimestamp(Number.NaN), '—');
  assert.equal(mod.formatAuditTimestamp(1e20), '—');
  assert.doesNotThrow(() => mod.buildExportFilename(Number.NaN));
  assert.match(mod.buildExportFilename(Number.NaN), /^audit-.*\.jsonl$/);
});

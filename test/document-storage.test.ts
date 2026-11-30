import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentStorageService } from '../src/documents/document-storage.service.js';

test('legacy local document objects remain readable and removable', async () => {
  const storage = new DocumentStorageService();
  const key = storage.newStorageKey('.txt');
  const original = Buffer.from('existing local document');
  await storage.store(original, key);
  try {
    const loaded = await storage.downloadFile('LOCAL', key);
    assert.deepEqual(loaded.content, original);
  } finally {
    await storage.remove('LOCAL', key);
  }
});

test('DTOS health check reports missing credentials without making a network request', async () => {
  const storage = new DocumentStorageService();
  if (storage.configured) return;
  const result = await storage.healthCheck();
  assert.equal(result.configured, false);
  assert.equal(result.healthy, false);
});

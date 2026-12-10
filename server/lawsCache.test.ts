import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getChamberActsCacheEntry,
  getChamberActsCached,
  invalidateChamberActsCache,
} from './lawsCache';

function actDoc(id: string, title: string, updatedAt: string) {
  return {
    name: `chambers/cache_test/acts/${id}`,
    fields: {
      title: { stringValue: title },
      shortCode: { stringValue: 'TEST' },
      hierarchyLevel: { integerValue: '3' },
      editionStatus: { stringValue: 'active' },
      chunkCount: { integerValue: '1' },
      updatedAt: { timestampValue: updatedAt },
    },
  };
}

function emptyChunks() {
  return [{ fields: { chunkIndex: { integerValue: '0' }, content: { stringValue: '' } } }];
}

test('shares one Firestore refresh between concurrent requests for the same chamber', async () => {
  const chamberId = 'cache_test';
  invalidateChamberActsCache(chamberId);
  let actReads = 0;
  let chunkReads = 0;
  let releaseRead!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRead = resolve; });
  const deps = {
    listActDocs: async () => {
      actReads += 1;
      await gate;
      return [actDoc('act_1', 'Тестовый акт', '2026-01-01T00:00:00.000Z')];
    },
    listChunkDocs: async () => {
      chunkReads += 1;
      return emptyChunks();
    },
    now: () => 1_000_000,
  };

  const first = getChamberActsCached(chamberId, 'token', deps);
  const second = getChamberActsCached(chamberId, 'token', deps);
  await Promise.resolve();
  releaseRead();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(actReads, 1);
  assert.equal(chunkReads, 1);
  assert.equal(firstResult, secondResult);
  assert.equal(firstResult.length, 1);
  invalidateChamberActsCache(chamberId);
});

test('does not let an older in-flight refresh overwrite an invalidated cache', async () => {
  const chamberId = 'cache_test';
  invalidateChamberActsCache(chamberId);
  let actReads = 0;
  let releaseOldRead!: () => void;
  const oldGate = new Promise<void>((resolve) => { releaseOldRead = resolve; });
  const deps = {
    listActDocs: async () => {
      actReads += 1;
      if (actReads === 1) {
        await oldGate;
        return [actDoc('act_1', 'Старая версия', '2026-01-01T00:00:00.000Z')];
      }
      return [actDoc('act_1', 'Новая версия', '2026-01-02T00:00:00.000Z')];
    },
    listChunkDocs: async () => emptyChunks(),
    now: () => 2_000_000,
  };

  const oldRequest = getChamberActsCached(chamberId, 'token', deps);
  await Promise.resolve();
  invalidateChamberActsCache(chamberId);
  const newResult = await getChamberActsCached(chamberId, 'token', deps);
  releaseOldRead();
  await oldRequest;

  assert.equal(actReads, 2);
  assert.equal(getChamberActsCacheEntry(chamberId)?.acts[0]?.title, 'Новая версия');
  assert.equal(newResult[0]?.title, 'Новая версия');
  invalidateChamberActsCache(chamberId);
});

test('serves the warm chamber cache without additional Firestore reads', async () => {
  const chamberId = 'cache_test';
  invalidateChamberActsCache(chamberId);
  let actReads = 0;
  const deps = {
    listActDocs: async () => {
      actReads += 1;
      return [actDoc('act_1', 'Кэшируемый акт', '2026-01-03T00:00:00.000Z')];
    },
    listChunkDocs: async () => emptyChunks(),
    now: () => 3_000_000,
  };

  const first = await getChamberActsCached(chamberId, 'token', deps);
  const second = await getChamberActsCached(chamberId, 'token', deps);
  assert.equal(actReads, 1);
  assert.equal(first, second);
  invalidateChamberActsCache(chamberId);
});

test('FirestorePermissionError carries status 403 for clean fallback handling', async () => {
  const { FirestorePermissionError } = await import('./lawsCache');
  const err = new FirestorePermissionError('Нет доступа');
  assert.equal(err.status, 403);
  assert.equal(err.name, 'FirestorePermissionError');
  assert.equal(err.message, 'Нет доступа');
});

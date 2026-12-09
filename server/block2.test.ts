import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAnalyzeUserPrompt,
  resolveGenerationProfile,
} from './legalPrompt';
import {
  checkUserDailyLimit,
  clearUserDailyLimits,
  consumeUserDailyRequest,
  getConfiguredDailyUserLimit,
  getPacificDateKey,
} from './rateLimit';
import {
  CHAMBER_ACTS_CACHE_TTL_MS,
  getChamberActsCached,
  invalidateChamberActsCache,
} from './lawsCache';

test('resolveGenerationProfile allocates thinking depth and output caps by mode and query length', () => {
  const shortText = 'Краткий вопрос по ст. 14 ПК SA.';
  const longText = 'Подробная фабула спора. '.repeat(25);
  assert.ok(longText.length >= 400);

  assert.deepEqual(resolveGenerationProfile('consultation', longText), {
    thinking: 'LOW',
    maxOutputTokens: 4000,
  });

  assert.deepEqual(resolveGenerationProfile('analysis', shortText), {
    thinking: 'LOW',
    maxOutputTokens: 6000,
    temperature: 0.3,
  });

  assert.deepEqual(resolveGenerationProfile('analysis', longText), {
    thinking: 'MEDIUM',
    maxOutputTokens: 6000,
    temperature: 0.3,
  });

  assert.deepEqual(resolveGenerationProfile('document', shortText), {
    thinking: 'LOW',
    maxOutputTokens: 8000,
    temperature: 0.3,
  });

  assert.deepEqual(resolveGenerationProfile('document', longText), {
    thinking: 'MEDIUM',
    maxOutputTokens: 8000,
    temperature: 0.3,
  });
});

test('buildAnalyzeUserPrompt places deterministic legal context prefix before variable user query', () => {
  const stableContext = '=== РЕЕСТР ЗАГРУЖЕННЫХ НПА ===\n- Конституция SA';
  const promptA = buildAnalyzeUserPrompt({
    legalContextText: stableContext,
    userQuery: 'Первый запрос о задержании.',
    extraNotes: 'Примечание А',
  });
  const promptB = buildAnalyzeUserPrompt({
    legalContextText: stableContext,
    userQuery: 'Совсем другой вопрос о полномочиях судьи.',
  });

  const marker = '=== МАТЕРИАЛЫ ЗАПРОСА ПОЛЬЗОВАТЕЛЯ ===';
  const prefixA = promptA.slice(0, promptA.indexOf(marker) + marker.length);
  const prefixB = promptB.slice(0, promptB.indexOf(marker) + marker.length);

  assert.equal(prefixA, prefixB);
  assert.ok(promptA.indexOf(stableContext) < promptA.indexOf('Первый запрос о задержании.'));
});

test('rateLimit enforces per-user daily limits by America/Los_Angeles date and exempts owners', () => {
  clearUserDailyLimits();
  assert.equal(getConfiguredDailyUserLimit({}), 40);
  assert.equal(getConfiguredDailyUserLimit({ DAILY_LIMIT_PER_USER: '15' }), 15);

  const day1 = Date.UTC(2026, 11, 9, 10, 0, 0); // Dec 9 Pacific
  const day2 = Date.UTC(2026, 11, 10, 10, 0, 0); // Dec 10 Pacific
  assert.notEqual(getPacificDateKey(day1), getPacificDateKey(day2));

  const first = consumeUserDailyRequest('user-1', {
    isOwner: false,
    limit: 2,
    nowMs: day1,
  });
  assert.equal(first.allowed, true);
  assert.equal(first.remaining, 1);

  const second = consumeUserDailyRequest('user-1', {
    isOwner: false,
    limit: 2,
    nowMs: day1,
  });
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 0);

  const blocked = checkUserDailyLimit('user-1', {
    isOwner: false,
    limit: 2,
    nowMs: day1,
  });
  assert.equal(blocked.allowed, false);

  // Next Pacific day resets allowance cleanly
  const nextDay = checkUserDailyLimit('user-1', {
    isOwner: false,
    limit: 2,
    nowMs: day2,
  });
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.used, 0);

  // Owners are unlimited even with limit: 1
  for (let i = 0; i < 5; i++) {
    const ownerRes = consumeUserDailyRequest('owner-1', {
      isOwner: true,
      limit: 1,
      nowMs: day1,
    });
    assert.equal(ownerRes.allowed, true);
    assert.equal(ownerRes.unlimited, true);
  }

  clearUserDailyLimits();
});

test('lawsCache caches for 5 minutes and reuses unchanged chunks after invalidation', async () => {
  invalidateChamberActsCache();
  let currentNow = 1_000_000;
  let actListCalls = 0;
  let chunkCalls = 0;
  let ukUpdatedAt = '2026-12-09T01:00:00Z';
  let ukText = 'Статья 5. Старая редакция\nТекст 1';

  const deps = {
    now: () => currentNow,
    listActDocs: async () => {
      actListCalls++;
      return [
        {
          name: 'projects/p/databases/d/documents/chambers/ch1/acts/act_uk',
          fields: {
            title: { stringValue: 'УК SA' },
            shortCode: { stringValue: 'УК SA' },
            hierarchyLevel: { integerValue: '3' },
            editionDate: { stringValue: '2026-12-01' },
            editionStatus: { stringValue: 'active' },
            updatedAt: { timestampValue: ukUpdatedAt },
          },
        },
        {
          name: 'projects/p/databases/d/documents/chambers/ch1/acts/act_const',
          fields: {
            title: { stringValue: 'Конституция SA' },
            shortCode: { stringValue: 'КС' },
            hierarchyLevel: { integerValue: '1' },
            editionDate: { stringValue: '2026-01-01' },
            editionStatus: { stringValue: 'active' },
            updatedAt: { timestampValue: '2026-12-01T00:00:00Z' },
          },
        },
      ];
    },
    listChunkDocs: async (_chamberId: string, actId: string) => {
      chunkCalls++;
      if (actId === 'act_const') {
        return [
          {
            fields: {
              chunkIndex: { integerValue: 0 },
              content: { stringValue: 'Статья 1. Конституция\nОснова права.' },
            },
          },
        ];
      }
      return [
        {
          fields: {
            chunkIndex: { integerValue: 0 },
            content: { stringValue: ukText },
          },
        },
      ];
    },
  };

  // Cold fetch loads both acts + chunks in deterministic hierarchy order (const level 1 before uk level 3)
  const first = await getChamberActsCached('ch1', 'tok', deps);
  assert.equal(actListCalls, 1);
  assert.equal(chunkCalls, 2);
  assert.equal(first[0].id, 'act_const');
  assert.equal(first[1].id, 'act_uk');

  // Within 5-minute TTL -> zero Firestore calls
  currentNow += 60_000;
  const second = await getChamberActsCached('ch1', 'tok', deps);
  assert.equal(actListCalls, 1);
  assert.equal(chunkCalls, 2);
  assert.equal(second.length, 2);

  // Explicit invalidation checks metadata, but unchanged updatedAt skips re-reading chunks
  invalidateChamberActsCache('ch1');
  await getChamberActsCached('ch1', 'tok', deps);
  assert.equal(actListCalls, 2);
  assert.equal(chunkCalls, 2);

  // When one act updates its updatedAt past TTL, ONLY that act's chunks are re-fetched
  ukUpdatedAt = '2026-12-09T02:00:00Z';
  ukText = 'Статья 5. Обновлённая редакция\nТекст 2';
  currentNow += CHAMBER_ACTS_CACHE_TTL_MS + 1_000;
  const third = await getChamberActsCached('ch1', 'tok', deps);
  assert.equal(actListCalls, 3);
  assert.equal(chunkCalls, 3);
  assert.match(third[1].fullText, /Обновлённая редакция/);

  invalidateChamberActsCache();
});

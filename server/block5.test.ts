import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAuthGuardCache,
  verifyAnalyzeAccess,
  type FirebaseClientConfig,
} from './authGuard';
import { collectPaginatedDocs } from '../src/utils/pagination';
import {
  generateWithRouter,
  HttpStatusError,
  clearQuarantine,
  isQuarantined,
  type LlmConfig,
} from './llm';
import {
  checkUserDailyLimit,
  clearUserDailyLimits,
  consumeUserDailyRequest,
} from './rateLimit';
import { verifyCitationsAgainstPromptContext } from '../src/utils/citationVerifier';

test('collectPaginatedDocs reads beyond 50 items across multiple pages without truncation', async () => {
  const totalItems = Array.from({ length: 127 }, (_, i) => `doc_${i + 1}`);
  let pageCalls = 0;

  const collected = await collectPaginatedDocs<string>(async (cursor) => {
    pageCalls++;
    const startIdx = cursor ? totalItems.indexOf(cursor) + 1 : 0;
    return totalItems.slice(startIdx, startIdx + 50);
  }, 50);

  assert.equal(collected.length, 127);
  assert.equal(collected[0], 'doc_1');
  assert.equal(collected[126], 'doc_127');
  assert.equal(pageCalls, 3);
});

test('verifyAnalyzeAccess caches identity and access record by uid for 90s and refreshes after TTL', async () => {
  clearAuthGuardCache();
  let fetchCalls = 0;
  let accessRecordCalls = 0;
  let clockMs = 1_000_000;

  const mockConfig: FirebaseClientConfig = {
    projectId: 'test-proj',
    apiKey: 'fake-api-key',
    firestoreDatabaseId: 'test-db',
  };

  const mockFetch: typeof fetch = async (input) => {
    fetchCalls++;
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('accounts:lookup')) {
      return new Response(
        JSON.stringify({
          users: [{ localId: 'uid_judge_1', email: 'judge@orlando.gov', emailVerified: true }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected request in auth guard test: ${url}`);
  };

  // Access records are injected as Admin SDK data; identity uses accounts:lookup fallback.
  const accessReader = async () => { accessRecordCalls++; return { status: 'approved', chamberId: 'orlando_main', permissions: { fullOwner: false, analyze: true } }; };
  const first = await verifyAnalyzeAccess(
    'Bearer test.token.value',
    { requireAnalyzePermission: true, requireSession: false },
    { fetchImpl: mockFetch, now: () => clockMs, config: mockConfig, cacheTtlMs: 90_000, getAccessRecord: accessReader },
  );
  assert.equal(first.ok, true);
  assert.equal(fetchCalls, 1);
  assert.equal(accessRecordCalls, 1);

  // Call 2 within 90s: cached identity and access record, no external calls.
  clockMs += 45_000;
  const second = await verifyAnalyzeAccess(
    'Bearer test.token.value',
    { requireAnalyzePermission: true, requireSession: false },
    { fetchImpl: mockFetch, now: () => clockMs, config: mockConfig, cacheTtlMs: 90_000, getAccessRecord: accessReader },
  );
  assert.equal(second.ok, true);
  assert.equal(fetchCalls, 1);
  assert.equal(accessRecordCalls, 1);

  // Call 3 after TTL expires (>90s): refreshes identity and Admin access record.
  clockMs += 50_000;
  const third = await verifyAnalyzeAccess(
    'Bearer test.token.value',
    { requireAnalyzePermission: true, requireSession: false },
    { fetchImpl: mockFetch, now: () => clockMs, config: mockConfig, cacheTtlMs: 90_000, getAccessRecord: accessReader },
  );
  assert.equal(third.ok, true);
  assert.equal(fetchCalls, 2);
  assert.equal(accessRecordCalls, 2);
});

test('failover on 429 switches immediately to fallback model and applies provider quarantine', async () => {
  clearQuarantine();
  let nowMs = 5_000_000;

  const config: LlmConfig = {
    geminiApiKey: 'primary-key',
    geminiApiKeyBackup: '',
    modelMain: 'gemini-4-hydrogen',
    modelFallback: 'gemini-3.5-flash',
    modelCheck: 'gemini-3.5-flash-lite',
    externalSlots: [],
  };

  const res = await generateWithRouter(
    { prompt: 'Проверь подсудность иска', tier: 'main' },
    {
      config,
      now: () => nowMs,
      sleep: async () => {},
      callGemini: async ({ model }) => {
        if (model === 'gemini-4-hydrogen') {
          throw new HttpStatusError(429, 'RESOURCE_EXHAUSTED rate limit');
        }
        return {
          text: 'Ответ резервной модели',
          usage: { promptTokens: 40, candidatesTokens: 15, cachedTokens: 0, totalTokens: 55 },
        };
      },
    },
  );

  assert.equal(res.meta.model, 'gemini-3.5-flash');
  assert.equal(res.meta.fallbackUsed, true);
  assert.equal(isQuarantined('gemini:primary:gemini-4-hydrogen', nowMs + 10_000), true);
  assert.equal(isQuarantined('gemini:primary:gemini-4-hydrogen', nowMs + 61_000), false);
});

test('citation verifier and per-user daily rate limit guard behave strictly', () => {
  const verified = verifyCitationsAgainstPromptContext(
    'Согласно ст. 10 ТК SA увольнение оформляется приказом, а ст. 999 ТК SA не существует.',
    [
      {
        actId: 'tk_sa',
        actTitle: 'Трудовой кодекс штата Сан-Андреас',
        shortCode: 'ТК SA',
        hierarchyLevel: 3,
        articleNumber: '10',
        heading: 'Порядок увольнения',
        content: 'Статья 10. Увольнение оформляется письменным приказом.',
      },
    ],
  );

  const art10 = verified.find((c) => c.articleNumber === '10');
  const art999 = verified.find((c) => c.articleNumber === '999');
  assert.equal(art10?.found, true);
  assert.equal(art999?.found, false);

  clearUserDailyLimits();
  const limitDay = Date.parse('2026-12-09T20:00:00Z');
  for (let i = 0; i < 3; i++) {
    const consume = consumeUserDailyRequest('user_quota_test', {
      isOwner: false,
      limit: 3,
      nowMs: limitDay,
    });
    assert.equal(consume.allowed, true);
  }
  const blocked = checkUserDailyLimit('user_quota_test', {
    isOwner: false,
    limit: 3,
    nowMs: limitDay,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
});

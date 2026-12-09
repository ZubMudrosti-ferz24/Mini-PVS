import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearMemoryUsageTracker,
  computeUsageSnapshot,
  createEmptyUsageDayState,
  getDailyUsageSummary,
  getNextPacificMidnightIso,
  recordQuotaHit429,
  recordUsageSuccess,
} from './usageTracker';
import {
  estimateContextWindowPercent,
  formatCompactTokens,
  getUsageStatusMeta,
} from '../src/utils/usageFormat';

test('getNextPacificMidnightIso computes exact PT midnight in both PST and PDT', () => {
  // Dec 9, 2026 12:00 UTC -> 04:00 PST (UTC-8), next PT midnight = Dec 10 08:00:00 UTC
  const pstSample = Date.UTC(2026, 11, 9, 12, 0, 0);
  const nextPst = getNextPacificMidnightIso(pstSample);
  assert.equal(nextPst, '2026-12-10T08:00:00.000Z');

  // Jul 15, 2026 12:00 UTC -> 05:00 PDT (UTC-7), next PT midnight = Jul 16 07:00:00 UTC
  const pdtSample = Date.UTC(2026, 6, 15, 12, 0, 0);
  const nextPdt = getNextPacificMidnightIso(pdtSample);
  assert.equal(nextPdt, '2026-07-16T07:00:00.000Z');
});

test('computeUsageSnapshot takes max of token ratio and request ratio and protects owner top-5 list', () => {
  const nowMs = Date.UTC(2026, 11, 9, 15, 0, 0);
  const state = createEmptyUsageDayState('2026-12-09', nowMs);
  state.spentTokens = 250_000; // 25% of 1M
  state.inputTokens = 220_000;
  state.outputTokens = 30_000;
  state.cachedTokens = 110_000;
  state.spentRequests = 82; // 82% of 100 -> wins!
  state.lastRequestTokens = 14_200;
  state.quotaHitAtMs = nowMs - 60_000; // 1 min ago
  state.topExpensiveRequests = [
    {
      id: 'r1',
      timestampMs: nowMs - 2000,
      userEmail: 'judge@example.com',
      mode: 'analysis',
      model: 'gemini-4-hydrogen',
      provider: 'Gemini',
      totalTokens: 14_200,
      inputTokens: 12_000,
      outputTokens: 2_200,
      cachedTokens: 0,
    },
  ];

  const nonOwner = computeUsageSnapshot({
    state,
    budgetTokens: 1_000_000,
    budgetRequests: 100,
    isOwner: false,
    persistent: false,
    promptChars: 12_000,
    mode: 'analysis',
    nowMs,
  });

  assert.equal(nonOwner.percent, 82);
  assert.equal(nonOwner.quotaHit, true);
  assert.equal(nonOwner.persistent, false);
  assert.equal(nonOwner.topExpensiveRequests, undefined);
  assert.ok(nonOwner.contextPercent > 0);

  const owner = computeUsageSnapshot({
    state,
    budgetTokens: 1_000_000,
    budgetRequests: 100,
    isOwner: true,
    persistent: true,
    nowMs: nowMs + 20 * 60 * 1000, // after 15m cooldown
  });

  assert.equal(owner.quotaHit, false);
  assert.equal(owner.persistent, true);
  assert.equal(owner.topExpensiveRequests?.length, 1);
  assert.equal(owner.topExpensiveRequests?.[0].userEmail, 'judge@example.com');
});

test('getUsageStatusMeta enforces all color/text levels and overrides to stop on 429 quotaHit', () => {
  assert.equal(getUsageStatusMeta(12, false).level, 'ok');
  assert.equal(getUsageStatusMeta(12, false).label, 'Спокойно');
  assert.equal(getUsageStatusMeta(50, false).level, 'caution');
  assert.equal(getUsageStatusMeta(50, false).label, 'Внимание');
  assert.equal(getUsageStatusMeta(75, false).level, 'high');
  assert.equal(getUsageStatusMeta(75, false).label, 'Притормозите');
  assert.equal(getUsageStatusMeta(90, false).level, 'stop');
  assert.equal(getUsageStatusMeta(90, false).label, 'Стоп');
  assert.equal(getUsageStatusMeta(4, true).level, 'stop');
  assert.equal(getUsageStatusMeta(4, true).label, 'Стоп');
});

test('memory usage tracker aggregates byModel, keeps top 5 sorted, and marks quotaHit on 429', async () => {
  clearMemoryUsageTracker();
  const baseMs = Date.UTC(2026, 11, 9, 18, 0, 0);

  for (let i = 1; i <= 6; i++) {
    await recordUsageSuccess({
      userEmail: `user${i}@example.com`,
      mode: i % 2 === 0 ? 'document' : 'analysis',
      model: i === 6 ? 'mistral-small-latest' : 'gemini-4-hydrogen',
      provider: i === 6 ? 'Mistral' : 'Gemini',
      promptTokens: 10_000 * i,
      cachedTokens: 4_000 * i,
      candidatesTokens: 1_000 * i,
      totalTokens: 11_000 * i,
      nowMs: baseMs + i * 1000,
    });
  }
  await recordQuotaHit429(baseMs + 7000);

  const summary = await getDailyUsageSummary({
    isOwner: true,
    nowMs: baseMs + 8000,
  });

  assert.equal(summary.spentRequests, 6);
  assert.equal(summary.spentTokens, 11_000 * 21);
  assert.equal(summary.cachedTokens, 4_000 * 21);
  assert.equal(summary.lastRequestTokens, 66_000);
  assert.equal(summary.quotaHit, true);
  assert.equal(summary.byModel.length, 2);
  assert.equal(summary.topExpensiveRequests?.length, 5);
  assert.equal(summary.topExpensiveRequests?.[0].totalTokens, 66_000);
});

test('formatCompactTokens and estimateContextWindowPercent render clean labels', () => {
  assert.equal(formatCompactTokens(740_000), '740k');
  assert.equal(formatCompactTokens(2_000_000), '2M');
  assert.equal(formatCompactTokens(1_500_000), '1.5M');

  const est = estimateContextWindowPercent({
    queryChars: 20_000,
    extraNotesChars: 5_000,
    mode: 'document',
    modelWindowTokens: 1_000_000,
  });
  assert.ok(est.estimatedTokens > 30_000);
  assert.ok(est.contextPercent > 3 && est.contextPercent < 10);
});

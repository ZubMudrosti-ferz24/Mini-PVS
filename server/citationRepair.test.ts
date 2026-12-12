import test from 'node:test';
import assert from 'node:assert/strict';
import { repairCitationsIfNeeded, buildRepairPrompt, collectArticlesForRepair } from './citationRepair';
import { verifyCitationsAgainstPromptContext, type PassedArticleSegment } from '../src/utils/citationVerifier';
import type { LlmGenerateResult } from './llm/types';

const seg = (shortCode: string, n: string, content: string): PassedArticleSegment => ({
  actId: shortCode,
  actTitle: `Акт ${shortCode}`,
  shortCode,
  hierarchyLevel: 3,
  articleNumber: `Ст. ${n}`,
  heading: 'Заголовок',
  content,
  normId: `${shortCode}:ст.${n}`,
});

const selected = [seg('ПК SA', '14', 'Статья 14. Порядок\nСотрудник обязан разъяснить права задержанному до начала обыска.')];
const all = [...selected, seg('ПК SA', '25', 'Статья 25. Бодикамера\nЗапись с бодикамеры обязательна при каждом задержании.')];

const fakeResult = (text: string): LlmGenerateResult =>
  ({
    text,
    usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
    meta: { provider: 'x', providerType: 'gemini', model: 'm', fallbackUsed: false, externalUsed: false },
  }) as unknown as LlmGenerateResult;

const bad = [
  '## 1. Вывод',
  'Позиция.',
  '## 3. Законодательство',
  '- **Ст. 14 ПК SA** — задержание',
  '  Цитата: «Сотрудник вправе не разъяснять права»',
  'Также по ст. 25 ПК SA нужна запись.',
  '## 6. Итог',
  'Итог.',
].join('\n');

test('repair evidence resolves duplicate short codes by stable act ID', () => {
  const first = { ...seg('ПК SA', '14', 'Неверный текст.') };
  const second = { ...seg('ПК SA', '14', 'Правильный текст.'), actId: 'pk_second', actTitle: 'Другой процессуальный кодекс' };
  const picked = collectArticlesForRepair([{
    id: 'x', rawCitation: 'ст. 14 ПК SA', articleNumber: '14', found: true,
    matchedActId: 'pk_second', matchedShortCode: 'ПК SA', matchedArticleLabel: 'Ст. 14',
    status: 'quote_mismatch',
  }], [first, second], [first, second]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].actId, 'pk_second');
  assert.equal(picked[0].content, 'Правильный текст.');
});

test('исправление применяется, если число проблем уменьшилось', async () => {
  const verified = verifyCitationsAgainstPromptContext(bad, selected, { allArticles: all });
  assert.ok(verified.some((v) => v.status === 'quote_mismatch'));
  assert.ok(verified.some((v) => v.status === 'not_in_prompt'));

  const fixed = bad
    .replace('Сотрудник вправе не разъяснять права', 'Сотрудник обязан разъяснить права задержанному до начала обыска.')
    .replace('Также по ст. 25 ПК SA нужна запись.', 'Также по ст. 25 ПК SA нужна запись.\n  Цитата: «Запись с бодикамеры обязательна при каждом задержании.»');
  let seenPrompt = '';
  const out = await repairCitationsIfNeeded({
    text: bad,
    verified,
    selectedArticles: selected,
    allSegments: all,
    system: 'sys',
    enabled: true,
    run: async ({ prompt }) => {
      seenPrompt = prompt;
      return fakeResult(fixed);
    },
  });
  assert.equal(out.repaired, true);
  assert.equal(out.problemsAfter, 0);
  assert.match(seenPrompt, /\[НОРМА ПК SA:ст\.25/);
  assert.match(seenPrompt, /Запись с бодикамеры обязательна/);
});

test('исправление отклоняется, если стало не лучше, слишком короткое или модель упала', async () => {
  const verified = verifyCitationsAgainstPromptContext(bad, selected, { allArticles: all });
  const same = await repairCitationsIfNeeded({
    text: bad, verified, selectedArticles: selected, allSegments: all, system: 's', enabled: true,
    run: async () => fakeResult(bad),
  });
  assert.equal(same.repaired, false);
  assert.equal(same.text, bad);

  const short = await repairCitationsIfNeeded({
    text: bad, verified, selectedArticles: selected, allSegments: all, system: 's', enabled: true,
    run: async () => fakeResult('Коротко.'),
  });
  assert.equal(short.skippedReason, 'too-short');

  const failing = await repairCitationsIfNeeded({
    text: bad, verified, selectedArticles: selected, allSegments: all, system: 's', enabled: true,
    run: async () => { throw new Error('503'); },
  });
  assert.equal(failing.repaired, false);
  assert.match(failing.skippedReason || '', /repair-failed/);
});

test('compact repair prompt trims article evidence but never truncates the original answer', () => {
  const longArticle = seg('ПК SA', '99', 'А'.repeat(5000));
  const original = '## Вывод\\n' + 'Текст ответа. '.repeat(1200);
  const compact = buildRepairPrompt(original, [], [longArticle], { maxChars: original.length + 2500 });
  assert.ok(compact);
  assert.ok(compact.length <= original.length + 2500);
  assert.ok(compact.includes(original));
  assert.ok(compact.includes('[…]'));
  assert.equal(buildRepairPrompt(original, [], [longArticle], { maxChars: 1000 }), null);
});

test('без проблем или при выключенной опции модель не вызывается', async () => {
  let calls = 0;
  const run = async () => { calls++; return fakeResult('x'); };
  const clean = verifyCitationsAgainstPromptContext('Применима ст. 14 ПК SA.', selected, { allArticles: all });
  const a = await repairCitationsIfNeeded({ text: 'Применима ст. 14 ПК SA.', verified: clean, selectedArticles: selected, allSegments: all, system: 's', enabled: true, run });
  const verified = verifyCitationsAgainstPromptContext(bad, selected, { allArticles: all });
  const b = await repairCitationsIfNeeded({ text: bad, verified, selectedArticles: selected, allSegments: all, system: 's', enabled: false, run });
  assert.equal(calls, 0);
  assert.equal(a.repaired, false);
  assert.equal(b.skippedReason, 'disabled');
  assert.match(buildRepairPrompt(bad, verified.filter((v) => v.status !== 'verbatim'), []) || '', /подходящих статей в базе не найдено/);
});

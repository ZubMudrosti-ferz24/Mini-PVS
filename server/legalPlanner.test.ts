import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPlannerPrompt, extractTableOfContents, parsePlannerOutput } from './legalPlanner';

test('оглавление вырезается из контекста до выдержек', () => {
  const ctx = '=== РЕЕСТР ===\n- а\n\n=== ОГЛАВЛЕНИЕ БАЗЫ (x) ===\n[УК SA] ст.1 А; ст.2 Б\n\n=== ВЫДЕРЖКИ ИЗ АКТА: УК (УК SA) ===\nтекст';
  const toc = extractTableOfContents(ctx);
  assert.match(toc, /\[УК SA\] ст\.1 А/);
  assert.doesNotMatch(toc, /ВЫДЕРЖКИ/);
  assert.equal(extractTableOfContents('нет оглавления'), '');
  assert.match(buildPlannerPrompt(toc, 'Дело'), /МАТЕРИАЛЫ ДЕЛА/);
});

test('размер запроса планировщику ограничен даже при большой базе и фабуле', () => {
  const toc = 'ОГЛАВЛЕНИЕ\\n' + 'Статья 1 — Заголовок\\n'.repeat(2000);
  const caseText = 'Материалы дела. '.repeat(2000);
  const prompt = buildPlannerPrompt(toc, caseText);
  assert.ok(prompt.length < 20_000);
  assert.ok(prompt.includes('ОГЛАВЛЕНИЕ'));
  assert.ok(prompt.includes('МАТЕРИАЛЫ ДЕЛА'));
});

test('ответ планировщика разбирается устойчиво: markdown-обёртка, «ст.», мусор', () => {
  const out = parsePlannerOutput('```json\n{"issues":["допустимость доказательств"],"articles":[{"act":"ПК SA","article":"ст. 12.1"},{"act":"УК SA","article":"абв"},{"act":"","article":"14"}],"terms":["превышение полномочий"]}\n```');
  assert.deepEqual(out?.articles, [{ act: 'ПК SA', article: '12.1' }]);
  assert.ok(out?.terms.includes('превышение полномочий'));
  assert.equal(parsePlannerOutput('не json'), null);
  assert.equal(parsePlannerOutput('{"issues":[],"articles":[],"terms":[]}'), null);
});


test('planner explicitly covers substantive and procedural safeguards, not only named articles', () => {
  const prompt = buildPlannerPrompt('[ПК SA] ст.1 Полномочия; ст.2 Доказательства', 'Спор о задержании и первичном обыске');
  assert.match(prompt, /компетенцию и полномочия/);
  assert.match(prompt, /уведомление\/разъяснение прав/);
  assert.match(prompt, /допустимость и оценку доказательств/);
  assert.match(prompt, /Не ограничивайся статьями, прямо названными сторонами/);
});

test('planner rejects malformed article identifiers instead of silently accepting numeric prefixes', () => {
  const out = parsePlannerOutput('{"articles":[{"act":"ПК SA","article":"12.1abc"}],"terms":[]}');
  assert.equal(out, null);
});

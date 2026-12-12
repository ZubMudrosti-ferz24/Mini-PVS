import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeCitationProblems,
  hasCitationProblems,
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from './citationVerifier';
import { parseLegislationText } from './legalParser';
import { computeInspectionHealthStatus } from './inspectionStatus';

function seg(actId: string, shortCode: string, title: string, text: string): PassedArticleSegment[] {
  return parseLegislationText(text).map((a) => ({
    actId,
    actTitle: title,
    shortCode,
    hierarchyLevel: 3,
    articleNumber: a.articleNumber,
    heading: a.heading,
    content: a.content,
    repealed: a.repealed,
    parts: a.parts,
  }));
}

const PK = seg(
  'pk',
  'ПК SA',
  'Процессуальный кодекс SA',
  [
    'Статья 14. Порядок задержания',
    '1. Сотрудник обязан разъяснить права задержанному до начала обыска.',
    '2. Задержанный вправе пригласить адвоката:',
    '1) в любое время;',
    '2) без ограничений.',
    'Статья 20. Старая норма',
    'Утратила силу.',
  ].join('\n'),
);
const UK = seg('uk', 'УК SA', 'Уголовный кодекс SA', 'Статья 14. Превышение полномочий\nНаказывается увольнением со службы.');

test('дословная цитата подтверждается: статус verbatim', () => {
  const text = 'Применима ч. 1 ст. 14 ПК SA.\nЦитата: «Сотрудник обязан разъяснить права задержанному до начала обыска.»';
  const refs = verifyCitationsAgainstPromptContext(text, [...PK, ...UK]);
  const ref = refs.find((r) => r.matchedShortCode === 'ПК SA');
  assert.equal(ref?.status, 'verbatim');
  assert.equal(hasCitationProblems(refs), false);
});

test('перефразированная цитата даёт quote_mismatch и попадает в описание проблем', () => {
  const text = 'По ст. 14 ПК SA задержание допустимо.\nЦитата: «Сотрудник вправе не разъяснять права задержанному при обыске»';
  const refs = verifyCitationsAgainstPromptContext(text, [...PK, ...UK]);
  const ref = refs.find((r) => r.matchedShortCode === 'ПК SA');
  assert.equal(ref?.status, 'quote_mismatch');
  assert.equal(hasCitationProblems(refs), true);
  assert.match(describeCitationProblems(refs), /Приведённая цитата/);
});

test('номер без акта при нескольких кандидатах: ambiguous, а не «первый попавшийся»', () => {
  const refs = verifyCitationsAgainstPromptContext('Нарушена ст. 14, и это очевидно.', [...PK, ...UK]);
  const ref = refs.find((r) => r.articleNumber === '14');
  assert.equal(ref?.found, false);
  assert.equal(ref?.status, 'ambiguous');
});

test('номер без акта при единственном кандидате привязывается к нему', () => {
  const refs = verifyCitationsAgainstPromptContext('Нарушена ст. 20 в части отмены.', [...PK, ...UK]);
  assert.equal(refs[0].found, true);
  assert.equal(refs[0].matchedShortCode, 'ПК SA');
});

test('статья есть в базе, но не выдавалась модели: not_in_prompt; нет нигде: missing', () => {
  const inBaseOnly = seg('gk', 'ГК SA', 'Гражданский кодекс SA', 'Статья 77. Договор\nТекст договора.');
  const refs = verifyCitationsAgainstPromptContext('См. ст. 77 ГК SA и ст. 999 ГК SA.', [...PK], {
    allArticles: [...PK, ...UK, ...inBaseOnly],
  });
  assert.equal(refs.find((r) => r.articleNumber === '77')?.status, 'not_in_prompt');
  assert.equal(refs.find((r) => r.articleNumber === '999')?.status, 'missing');
});

test('несуществующая часть или пункт: part_missing', () => {
  const ok = verifyCitationsAgainstPromptContext('Применяется п. 2 ч. 2 ст. 14 ПК SA.', [...PK, ...UK]);
  assert.notEqual(ok.find((r) => r.matchedShortCode === 'ПК SA')?.status, 'part_missing');
  const bad = verifyCitationsAgainstPromptContext('Применяется ч. 5 ст. 14 ПК SA.', [...PK, ...UK]);
  assert.equal(bad.find((r) => r.matchedShortCode === 'ПК SA')?.status, 'part_missing');
});

test('утратившая силу статья получает статус repealed', () => {
  const refs = verifyCitationsAgainstPromptContext('Применима ст. 20 ПК SA.', [...PK, ...UK]);
  assert.equal(refs.find((r) => r.matchedShortCode === 'ПК SA')?.status, 'repealed');
});

test('повторная ссылка: проблемное упоминание не затирается удачным', () => {
  const text = [
    'Ст. 14 ПК SA.',
    'Цитата: «Сотрудник обязан разъяснить права задержанному до начала обыска.»',
    'Позже: ст. 14 ПК SA.',
    'Цитата: «Сотрудник вправе игнорировать права задержанного во время обыска.»',
  ].join('\n');
  const refs = verifyCitationsAgainstPromptContext(text, [...PK, ...UK]);
  const ref = refs.find((r) => r.matchedShortCode === 'ПК SA');
  assert.equal(ref?.status, 'quote_mismatch');
});

test('inspection health is red for every deterministic problem citation status', () => {
  for (const status of ['quote_mismatch', 'not_in_prompt', 'part_missing', 'repealed', 'ambiguous', 'missing']) {
    const result = computeInspectionHealthStatus({
      hasOutput: true,
      verifiedCitations: [{ found: true, status } as never],
      aiVerification: null,
      verifyingCitations: false,
      styleAudit: null,
    });
    assert.equal(result?.tone, 'red', `status ${status} must be red`);
  }
});

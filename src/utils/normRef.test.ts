import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActCodes,
  buildNormId,
  checkClauseInSegment,
  matchQuoteInArticle,
  parseClauseHint,
} from './normRef';
import { diagnoseAct } from './legalDiagnostics';
import { parseLegislationText } from './legalParser';
import type { LawAct } from '../types/legal';

test('normId строится из шифра акта и номера статьи, дубли шифров различаются', () => {
  const codes = buildActCodes([
    { id: 'a', shortCode: 'ПК SA', title: 'Процессуальный' },
    { id: 'b', shortCode: 'ПК SA', title: 'Другой' },
  ]);
  assert.equal(codes.get('a'), 'ПК SA');
  assert.equal(codes.get('b'), 'ПК SA#2');
  assert.equal(buildNormId('ПК SA', 'Ст. 12.1'), 'ПК SA:ст.12.1');
});

test('цитата: точное совпадение игнорирует регистр, пробелы, кавычки и тире', () => {
  const article =
    'Статья 14. Задержание\nСотрудник обязан — до начала обыска — разъяснить основания задержания.';
  assert.equal(matchQuoteInArticle('«сотрудник ОБЯЗАН - до начала обыска - разъяснить основания задержания»', article), 'exact');
  assert.equal(matchQuoteInArticle('Сотрудник обязан разъяснить основания задержания', article), 'none');
});

test('короткая точная цитата и буквенный пункт распознаются', () => {
  assert.equal(matchQuoteInArticle('«закон»', 'Применяется закон при задержании.'), 'exact');
  assert.deepEqual(parseClauseHint('п. «а» ч. 1'), { part: '1', point: 'а' });
});

test('цитата с многоточием проверяется по фрагментам', () => {
  const article = 'Сотрудник обязан представиться, предъявить удостоверение и разъяснить основания задержания лицу.';
  assert.equal(
    matchQuoteInArticle('Сотрудник обязан представиться [...] разъяснить основания задержания лицу', article),
    'exact',
  );
});

test('перефразированная цитата даёт near или none, но не exact', () => {
  const article = 'Запись с бодикамеры обязательна при каждом задержании гражданина сотрудником патруля.';
  const near = matchQuoteInArticle('Запись с бодикамеры обязательна при каждом задержании гражданина патрулём', article);
  assert.notEqual(near, 'exact');
  assert.equal(matchQuoteInArticle('Видеозапись допускается только по решению суда в любых случаях', article), 'none');
});

test('подсказка части/пункта разбирается и проверяется по разметке статьи', () => {
  assert.deepEqual(parseClauseHint('п. 3 ч. 2'), { part: '2', point: '3' });
  const [art] = parseLegislationText(
    'Статья 14. Задержание\n1. Первая часть.\n2. Вторая часть:\n1) пункт один;\n3) пункт три;',
  );
  assert.equal(checkClauseInSegment(art, { part: '2', point: '3' }), 'yes');
  assert.equal(checkClauseInSegment(art, { part: '5' }), 'no');
  assert.equal(checkClauseInSegment(art, { part: '2', point: '9' }), 'no');
  const [plain] = parseLegislationText('Статья 1. Без частей\nТекст.');
  assert.equal(checkClauseInSegment(plain, { part: '2' }), 'unknown');
});

function makeAct(text: string): Pick<LawAct, 'fullText' | 'articles'> {
  return { fullText: text, articles: parseLegislationText(text) };
}

test('диагностика: нормальный акт ok, пропуски и дубли дают warn, акт без статей bad', () => {
  const good = diagnoseAct(makeAct('Статья 1. А\nТекст\nСтатья 2. Б\nТекст\nСтатья 3. В\nТекст'));
  assert.equal(good.level, 'ok');

  const gaps = diagnoseAct(makeAct('Статья 1. А\nТекст\nСтатья 3. В\nТекст\nСтатья 3. Г\nТекст'));
  assert.equal(gaps.level, 'warn');
  assert.deepEqual(gaps.gaps, ['2']);
  assert.deepEqual(gaps.duplicateNumbers, ['3']);

  const none = diagnoseAct(makeAct('Просто текст без статей'));
  assert.equal(none.level, 'bad');
  const chunked = diagnoseAct(makeAct(('Абзац без статей. '.repeat(60) + '\n\n').repeat(8)));
  assert.equal(chunked.level, 'bad');
  assert.equal(chunked.scheme, 'chunked');
});


test('короткая цитата не считается точной, если совпала только часть другого слова', () => {
  assert.equal(matchQuoteInArticle('закон', 'Действие признано незаконным.'), 'none');
  assert.equal(matchQuoteInArticle('закон', 'Действие соответствует норме: закон.'), 'exact');
});

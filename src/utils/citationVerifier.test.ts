import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCitationsAgainstPromptContext } from './citationVerifier';
import type { PassedArticleSegment } from './citationVerifier';

const articles: PassedArticleSegment[] = [
  {
    actId: 'pk',
    actTitle: 'Процессуальный кодекс SA',
    shortCode: 'ПК SA',
    hierarchyLevel: 3,
    articleNumber: 'Ст. 2.9',
    heading: 'Порядок рассмотрения',
    content: 'Порядок рассмотрения дела определяется настоящим кодексом.',
  },
  {
    actId: 'pk',
    actTitle: 'Процессуальный кодекс SA',
    shortCode: 'ПК SA',
    hierarchyLevel: 3,
    articleNumber: 'Ст. 12',
    heading: 'Общие положения',
    content: 'Закон применяется при рассмотрении дела.',
  },
];

test('verifier captures bare dotted point references without the word статья', () => {
  const refs = verifyCitationsAgainstPromptContext('Нарушен п. 2.9 ПК SA.', articles);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].articleNumber, '2.9');
  assert.equal(refs[0].found, true);
});


test('a parent article reference does not falsely match a numbered subarticle', () => {
  const onlySubarticle = [{ ...articles[0], articleNumber: 'Ст. 2.1' }];
  const refs = verifyCitationsAgainstPromptContext('Нарушена ст. 2 ПК SA.', onlySubarticle, { allArticles: onlySubarticle });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].found, false);
  assert.equal(refs[0].status, 'missing');
});

test('an unrelated nearby act mention does not resolve an otherwise ambiguous citation', () => {
  const twoActs = [
    articles[1],
    { ...articles[1], actId: 'uk', actTitle: 'Уголовный кодекс SA', shortCode: 'УК SA' },
  ];
  const refs = verifyCitationsAgainstPromptContext(
    'В уголовном кодексе есть другие нормы. По ст. 12 применяется правило.',
    twoActs,
    { allArticles: twoActs },
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].found, false);
  assert.equal(refs[0].status, 'ambiguous');
});

test('unknown explicit act abbreviations never cross-match an article from another act', () => {
  for (const text of ['Применяется ст. 12 КЗоСС.', 'Применяется КЗоСС ст. 12.']) {
    const refs = verifyCitationsAgainstPromptContext(text, articles, { allArticles: articles });
    assert.equal(refs.length, 1);
    assert.equal(refs[0].found, false);
    assert.equal(refs[0].status, 'missing');
  }
  const known = verifyCitationsAgainstPromptContext('Применяется ПК SA ст. 12.', articles, { allArticles: articles });
  assert.equal(known.length, 1);
  assert.equal(known[0].found, true);
  assert.equal(known[0].matchedShortCode, 'ПК SA');
});

test('verifier captures short verbatim quotations after a citation', () => {
  const refs = verifyCitationsAgainstPromptContext('Ст. 12 ПК SA\nЦитата: «закон»', articles);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].quote, 'закон');
  assert.equal(refs[0].status, 'verbatim');
});


test('verifier rejects a quote that only matches a substring inside another word', () => {
  const source = [{
    actId: 'test',
    actTitle: 'Тестовый кодекс SA',
    shortCode: 'ТК SA',
    hierarchyLevel: 3,
    articleNumber: 'Ст. 1',
    heading: 'Проверка',
    content: 'Действие признано незаконным.',
  }];
  const refs = verifyCitationsAgainstPromptContext('Ст. 1 ТК SA\nЦитата: «закон»', source);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].status, 'quote_mismatch');
});

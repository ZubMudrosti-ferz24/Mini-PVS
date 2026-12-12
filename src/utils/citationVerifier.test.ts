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

test('verifier captures short verbatim quotations after a citation', () => {
  const refs = verifyCitationsAgainstPromptContext('Ст. 12 ПК SA.\nЦитата: «закон»', articles);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].quote, 'закон');
  assert.equal(refs[0].status, 'verbatim');
});

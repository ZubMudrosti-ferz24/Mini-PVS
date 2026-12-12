import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCitationVerificationPrompt, parseAiVerificationJson } from './citationCheckAi';

test('citation checker parses common JSON object array keys', () => {
  for (const key of ['items', 'results', 'checks', 'verdicts', 'data']) {
    const parsed = parseAiVerificationJson(JSON.stringify({
      [key]: [{ norm: 'ст. 1', claim: 'c', verdict: 'contradicts', comment: 'err' }],
    }));
    assert.equal(parsed.length, 1, key);
    assert.equal(parsed[0].verdict, 'contradicts', key);
  }
});

test('citation checker parses a sole array property in a JSON object', () => {
  const parsed = parseAiVerificationJson(JSON.stringify({
    evaluations: [{ norm: 'ст. 2', claim: 'c', verdict: 'confirmed', comment: 'ok' }],
  }));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].norm, 'ст. 2');
});

test('citation verification prompt requires JSON object with items array', () => {
  const prompt = buildCitationVerificationPrompt('Ответ со ссылкой на ст. 1', []);
  assert.match(prompt, /"items":\s*\[/);
  assert.match(prompt, /JSON-объект/);
});

test('citation checker preserves the requested array when the JSON object has other arrays', () => {
  const parsed = parseAiVerificationJson(JSON.stringify({
    items: [{ norm: 'ст. 3', claim: 'c', verdict: 'contradicts', comment: 'err' }],
    diagnostics: ['model returned structured output'],
  }));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].norm, 'ст. 3');
  assert.equal(parsed[0].verdict, 'contradicts');
});

test('empty citation items are not replaced by unrelated diagnostic arrays', () => {
  const parsed = parseAiVerificationJson(JSON.stringify({
    items: [],
    diagnostics: ['no claims were extracted'],
  }));
  assert.deepEqual(parsed, []);
});

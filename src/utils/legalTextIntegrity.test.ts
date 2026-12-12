import test from 'node:test';
import assert from 'node:assert/strict';
import { getLegalTextIntegrityFingerprint, hasSameLegalTextIntegrity } from './legalTextIntegrity';
test('legal text fingerprint keeps article, part and point references', () => {
  const fingerprint = getLegalTextIntegrityFingerprint('По ч. 2 ст. 12 и п. 2.10 Закона «О полиции».');
  assert.deepEqual(fingerprint.citations, ['ч:2', 'ст:12', 'п:2.10']);
});
test('humanization may rephrase prose but cannot alter legal references or quoted text', () => {
  const before = 'Важно отметить, что ч. 2 ст. 12 ПК применяется. Цитата: «текст нормы без изменений».';
  const safe = 'Часть 2 статьи 12 ПК применяется. Цитата: «текст нормы без изменений».';
  const changedReference = 'Часть 9 статьи 12 ПК применяется. Цитата: «текст нормы без изменений».';
  const changedQuote = 'Часть 2 статьи 12 ПК применяется. Цитата: «изменённый текст нормы».';
  assert.equal(hasSameLegalTextIntegrity(before, safe), true);
  assert.equal(hasSameLegalTextIntegrity(before, changedReference), false);
  assert.equal(hasSameLegalTextIntegrity(before, changedQuote), false);
});

test('humanization cannot remove legal verification warning markers', () => {
  const before = 'Вывод требует осторожности. [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ]';
  const after = 'Вывод требует осторожности.';
  assert.equal(hasSameLegalTextIntegrity(before, before), true);
  assert.equal(hasSameLegalTextIntegrity(before, after), false);
});

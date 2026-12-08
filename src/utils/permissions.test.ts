import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canReadCharterConfig,
  canReadLawsCorpus,
  createEmptyPermissions,
  createFullOwnerPermissions,
  formatPermissionSummary,
  hasEffectivePermission,
  isPrimaryOwnerEmail,
  normalizePermissions,
} from './permissions';

test('isPrimaryOwnerEmail matches kartashowyar777@gmail.com case-insensitively', () => {
  assert.equal(isPrimaryOwnerEmail('kartashowyar777@gmail.com'), true);
  assert.equal(isPrimaryOwnerEmail('  KartashowYar777@GMAIL.com '), true);
  assert.equal(isPrimaryOwnerEmail('other@gmail.com'), false);
  assert.equal(isPrimaryOwnerEmail(null), false);
});

test('normalizePermissions promotes fullOwner and couples edit -> view permissions', () => {
  const full = normalizePermissions({ fullOwner: true, analyze: false });
  assert.deepEqual(full, createFullOwnerPermissions());

  const partial = normalizePermissions({ editLaws: true, editArchive: true });
  assert.equal(partial.viewLaws, true);
  assert.equal(partial.viewArchive, true);
  assert.equal(partial.analyze, false);
  assert.equal(hasEffectivePermission(partial, 'viewLaws'), true);
  assert.equal(hasEffectivePermission(partial, 'editLaws'), true);
  assert.equal(hasEffectivePermission(partial, 'analyze'), false);
});

test('corpus and charter read checks allow analyze-only users to pass context without UI access', () => {
  const analyzeOnly = normalizePermissions({ analyze: true });
  assert.equal(canReadLawsCorpus(analyzeOnly), true);
  assert.equal(canReadCharterConfig(analyzeOnly), true);
  assert.equal(hasEffectivePermission(analyzeOnly, 'viewLaws'), false);

  const empty = createEmptyPermissions();
  assert.equal(canReadLawsCorpus(empty), false);
  assert.equal(canReadCharterConfig(empty), false);
});

test('formatPermissionSummary describes full owner and granular flags cleanly', () => {
  assert.equal(
    formatPermissionSummary(createFullOwnerPermissions()),
    'Полный доступ (уровень владельца)',
  );
  assert.equal(
    formatPermissionSummary(normalizePermissions({ analyze: true, viewLaws: true })),
    'Анализ · НПА (просмотр)',
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { canGrantAccessPermissions } from './accessPolicy';

test('access permission delegation follows least privilege', async (t) => {
  await t.test('manager cannot grant permissions they do not hold', () => {
    assert.equal(canGrantAccessPermissions(
      { manageAccess: true, analyze: true },
      { manageAccess: true, analyze: true, editLaws: true },
      false,
    ), false);
  });

  await t.test('manager can delegate a subset of their own permissions', () => {
    assert.equal(canGrantAccessPermissions(
      { manageAccess: true, analyze: true, viewArchive: true },
      { manageAccess: true, analyze: true },
      false,
    ), true);
  });

  await t.test('manager cannot grant full owner status', () => {
    assert.equal(canGrantAccessPermissions(
      { manageAccess: true, analyze: true },
      { fullOwner: true },
      false,
    ), false);
  });

  await t.test('full owner may assign any permission', () => {
    assert.equal(canGrantAccessPermissions(
      { fullOwner: true },
      { fullOwner: true, manageAccess: true, editCharter: true },
      true,
    ), true);
  });

  await t.test('false and omitted permissions do not count as grants', () => {
    assert.equal(canGrantAccessPermissions(
      { manageAccess: true },
      { manageAccess: true, editLaws: false },
      false,
    ), true);
  });
});

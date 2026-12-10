import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrimaryOwnerIdentity } from './ownerIdentity';

test('primary owner identity prefers configured UID over email', async (t) => {
  await t.test('accepts only the configured UID', () => {
    assert.equal(isPrimaryOwnerIdentity('owner-uid', 'other@example.com', 'owner-uid'), true);
    assert.equal(isPrimaryOwnerIdentity('other-uid', 'kartashowyar777@gmail.com', 'owner-uid'), false);
  });

  await t.test('uses legacy email only while OWNER_UID is not configured', () => {
    assert.equal(isPrimaryOwnerIdentity('legacy-uid', 'KARTASHOWYAR777@gmail.com', ''), true);
    assert.equal(isPrimaryOwnerIdentity('other-uid', 'other@example.com', ''), false);
  });

  await t.test('does not treat an empty UID as a configured owner', () => {
    assert.equal(isPrimaryOwnerIdentity('', 'kartashowyar777@gmail.com', ''), true);
  });
});

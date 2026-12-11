import test from 'node:test';
import assert from 'node:assert/strict';
import { AccessBootstrapError, shouldRevokeOfflineGrantFromAccessPoll } from '../services/chamberService';
import { shouldSignOutAfterSessionCreation } from './authRecovery';

test('authenticated self-access polling revokes offline grant on 401 and 403', () => {
  assert.equal(shouldRevokeOfflineGrantFromAccessPoll(401, true), true);
  assert.equal(shouldRevokeOfflineGrantFromAccessPoll(403, true), true);
});

test('pre-approval polling does not treat a 403 as revocation of an approved offline grant', () => {
  assert.equal(shouldRevokeOfflineGrantFromAccessPoll(403, false), false);
});

test('non-403 responses do not trigger this access-denial cleanup path', () => {
  for (const status of [200, 404, 429, 500, 503]) {
    assert.equal(shouldRevokeOfflineGrantFromAccessPoll(status, true), false);
  }
});

test('access bootstrap preserves HTTP status for revoked-credential recovery', () => {
  const error = new AccessBootstrapError('Требуется повторная авторизация.', 401);
  assert.equal(error.name, 'AccessBootstrapError');
  assert.equal(error.status, 401);
  assert.equal(error.message, 'Требуется повторная авторизация.');
});

test('session creation signs out only when Firebase credentials are rejected', () => {
  assert.equal(shouldSignOutAfterSessionCreation(401), true);
  for (const status of [200, 400, 403, 404, 429, 500, 503]) {
    assert.equal(shouldSignOutAfterSessionCreation(status), false);
  }
});

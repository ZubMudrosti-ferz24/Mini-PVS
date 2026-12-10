import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isRevokedSessionExpired,
  REVOKED_SESSION_RETENTION_MS,
} from './sessionService';

test('revoked session retention policy', async (t) => {
  const now = 2_000_000_000_000;

  await t.test('expires revoked records older than 30 days', () => {
    assert.equal(isRevokedSessionExpired('revoked', now - REVOKED_SESSION_RETENTION_MS - 1, now), true);
  });

  await t.test('keeps revoked records within the 30-day retention window', () => {
    assert.equal(isRevokedSessionExpired('revoked', now - REVOKED_SESSION_RETENTION_MS + 1, now), false);
  });

  await t.test('keeps records exactly at the retention boundary until the next millisecond', () => {
    assert.equal(isRevokedSessionExpired('revoked', now - REVOKED_SESSION_RETENTION_MS, now), true);
  });

  await t.test('never expires active sessions', () => {
    assert.equal(isRevokedSessionExpired('active', now - REVOKED_SESSION_RETENTION_MS - 1, now), false);
  });

  await t.test('ignores missing or invalid revocation timestamps', () => {
    assert.equal(isRevokedSessionExpired('revoked', null, now), false);
    assert.equal(isRevokedSessionExpired('revoked', Number.NaN, now), false);
    assert.equal(isRevokedSessionExpired('revoked', 'old', now), false);
  });
});

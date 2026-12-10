import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOfflineVerificationValid, OFFLINE_CACHE_TTL_MS } from './offlineCache';

describe('offline access verification window', () => {
  it('accepts a successful access check up to exactly 24 hours old', () => {
    const now = 2_000_000_000_000;
    assert.equal(isOfflineVerificationValid(now - OFFLINE_CACHE_TTL_MS, now), true);
  });

  it('rejects an access check older than 24 hours', () => {
    const now = 2_000_000_000_000;
    assert.equal(isOfflineVerificationValid(now - OFFLINE_CACHE_TTL_MS - 1, now), false);
  });

  it('rejects missing, invalid, and future verification timestamps', () => {
    const now = 2_000_000_000_000;
    assert.equal(isOfflineVerificationValid(0, now), false);
    assert.equal(isOfflineVerificationValid(Number.NaN, now), false);
    assert.equal(isOfflineVerificationValid(now + 1, now), false);
  });
});

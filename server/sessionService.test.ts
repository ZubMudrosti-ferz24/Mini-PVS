import test from 'node:test';
import assert from 'node:assert/strict';
import { isFreshAuthAllowedForNewDevice } from './sessionService';

test('removed-device re-enrollment requires a fresh Google authentication', async (t) => {
  await t.test('does not require a fresh login when no removal cutoff exists', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(0, 0, 0), true);
  });

  await t.test('rejects auth performed before the removal cutoff', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(100, 200, 0), false);
  });

  await t.test('rejects auth performed exactly at the removal cutoff', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(200, 200, 0), false);
  });

  await t.test('accepts auth performed after the removal cutoff', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(201, 200, 0), true);
  });

  await t.test('prevents reusing the same fresh auth time for another new device', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(201, 200, 201), false);
  });

  await t.test('rejects missing or invalid auth time when a cutoff exists', () => {
    assert.equal(isFreshAuthAllowedForNewDevice(0, 200, 0), false);
    assert.equal(isFreshAuthAllowedForNewDevice(Number.NaN, 200, 0), false);
  });
});

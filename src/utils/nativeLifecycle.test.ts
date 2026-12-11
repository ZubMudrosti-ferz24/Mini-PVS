import test from 'node:test';
import assert from 'node:assert/strict';
import { combineConnectivity } from '../platform/nativeLifecycle';

test('network access requires a physical link and a reachable API', () => {
  assert.equal(combineConnectivity(true, null), true);
  assert.equal(combineConnectivity(true, true), true);
  assert.equal(combineConnectivity(false, true), false);
  assert.equal(combineConnectivity(true, false), false);
  assert.equal(combineConnectivity(false, false), false);
});

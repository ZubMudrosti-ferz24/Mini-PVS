import test from 'node:test';
import assert from 'node:assert/strict';
import { isUserSessionStateValid } from './sessionService';

const validState = {
  security: { accessState: 'active', sessionVersion: 4 },
  session: {
    status: 'active',
    sessionVersion: 4,
    deviceId: 'device_12345678',
  },
  device: { status: 'active' },
};

test('active session is accepted only when account, session version, and device are active', async (t) => {
  await t.test('accepts a matching active session and device', () => {
    assert.equal(isUserSessionStateValid(validState), true);
  });

  await t.test('accepts legacy security record with no sessionVersion when session version is zero', () => {
    assert.equal(isUserSessionStateValid({
      security: { accessState: 'active' },
      session: { status: 'active', sessionVersion: 0, deviceId: 'device_12345678' },
      device: { status: 'active' },
    }), true);
  });
});

test('revoked or stale sessions are denied', async (t) => {
  await t.test('denies a blocked account even when the session and device are active', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      security: { accessState: 'blocked', sessionVersion: 4 },
    }), false);
  });

  await t.test('denies a revoked session', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      session: { ...validState.session, status: 'revoked' },
    }), false);
  });

  await t.test('denies a session from an older security version', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      session: { ...validState.session, sessionVersion: 3 },
    }), false);
  });

  await t.test('denies a removed device even if its session record still says active', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      device: { status: 'removed' },
    }), false);
  });
});

test('missing and malformed session state fails closed', async (t) => {
  await t.test('denies missing session', () => {
    assert.equal(isUserSessionStateValid({ security: validState.security, device: validState.device }), false);
  });

  await t.test('denies a missing or unknown account security state', () => {
    assert.equal(isUserSessionStateValid({
      session: validState.session,
      device: validState.device,
    }), false);
    assert.equal(isUserSessionStateValid({
      security: { accessState: 'unknown', sessionVersion: 4 },
      session: validState.session,
      device: validState.device,
    }), false);
  });

  await t.test('denies missing device', () => {
    assert.equal(isUserSessionStateValid({ security: validState.security, session: validState.session }), false);
  });

  await t.test('denies malformed device ID', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      session: { ...validState.session, deviceId: '../other-user' },
    }), false);
  });

  await t.test('denies missing session version', () => {
    assert.equal(isUserSessionStateValid({
      ...validState,
      session: { status: 'active', deviceId: 'device_12345678' },
    }), false);
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGoogleAccessToken } from './googleOAuth';

test('verifyGoogleAccessToken sends the access token to Google userinfo and normalizes identity', async () => {
  let requestedUrl = '';
  let authorization = '';
  const identity = await verifyGoogleAccessToken('valid-google-access-token-123456', async (input, init) => {
    requestedUrl = String(input);
    authorization = new Headers(init?.headers).get('Authorization') || '';
    return new Response(JSON.stringify({
      sub: 'google-subject',
      email: 'USER@example.com',
      email_verified: true,
      name: 'Test User',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  assert.equal(requestedUrl, 'https://openidconnect.googleapis.com/v1/userinfo');
  assert.equal(authorization, 'Bearer valid-google-access-token-123456');
  assert.deepEqual(identity, {
    sub: 'google-subject',
    email: 'user@example.com',
    email_verified: true,
    name: 'Test User',
    picture: undefined,
  });
});

test('verifyGoogleAccessToken rejects an invalid token', async () => {
  await assert.rejects(
    verifyGoogleAccessToken('invalid-google-access-token-123456', async () =>
      new Response('{}', { status: 401 })),
    /Google не подтвердил авторизацию/,
  );
});

test('verifyGoogleAccessToken rejects unverified email', async () => {
  await assert.rejects(
    verifyGoogleAccessToken('valid-google-access-token-123456', async () =>
      new Response(JSON.stringify({
        sub: 'google-subject',
        email: 'user@example.com',
        email_verified: false,
      }), { status: 200 })),
    /email не подтверждён/,
  );
});

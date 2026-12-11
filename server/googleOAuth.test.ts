import test from 'node:test';
import assert from 'node:assert/strict';
import { exchangeGoogleOAuthCode, verifyGoogleAccessToken } from './googleOAuth';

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


test('exchangeGoogleOAuthCode sends PKCE code exchange to Google from the server', async () => {
  let requestedUrl = '';
  const submitted = { value: new URLSearchParams() };
  const token = await exchangeGoogleOAuthCode({
    code: 'authorization-code-12345',
    codeVerifier: 'a'.repeat(43),
    redirectUri: 'http://127.0.0.1:43123',
    clientId: '123456789-testclient.apps.googleusercontent.com',
    clientSecret: 'desktop-client-secret',
  }, async (input, init) => {
    requestedUrl = String(input);
    submitted.value = new URLSearchParams(String(init?.body || ''));
    return new Response(JSON.stringify({ access_token: 'google-access-token-123456789' }), { status: 200 });
  });
  assert.equal(requestedUrl, 'https://oauth2.googleapis.com/token');
  assert.equal(submitted.value.get('code'), 'authorization-code-12345');
  assert.equal(submitted.value.get('code_verifier'), 'a'.repeat(43));
  assert.equal(submitted.value.get('redirect_uri'), 'http://127.0.0.1:43123');
  assert.equal(token, 'google-access-token-123456789');
});

test('exchangeGoogleOAuthCode rejects unsafe callback URLs before making a request', async () => {
  await assert.rejects(exchangeGoogleOAuthCode({
    code: 'authorization-code-12345',
    codeVerifier: 'a'.repeat(43),
    redirectUri: 'https://attacker.example/callback',
    clientId: '123456789-testclient.apps.googleusercontent.com',
    clientSecret: 'desktop-client-secret',
  }, async () => { throw new Error('fetch must not run'); }), /Некорректные параметры OAuth/);
});

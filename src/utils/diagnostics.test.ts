import test from 'node:test';
import assert from 'node:assert/strict';
import { clearDiagnosticEntries, diagnosticLog, getDiagnosticEntries, redactDiagnosticText } from '../platform/diagnostics';

test('redacts OAuth and Firebase credentials in URL query strings and fragments', () => {
  const input = 'https://example.test/callback?code=oauth-secret&state=state-secret&key=firebase-api-key#id_token=id-secret';
  const output = redactDiagnosticText(input);

  for (const secret of ['oauth-secret', 'state-secret', 'firebase-api-key', 'id-secret']) {
    assert.equal(output.includes(secret), false, `expected ${secret} to be redacted`);
  }
  assert.match(output, /code=\[REDACTED\]/);
  assert.match(output, /key=\[REDACTED\]/);
});

test('redacts credential fields in JSON-like messages', () => {
  const input = '{"apiKey":"firebase-secret","refreshToken":"refresh-secret","password":"pw-secret","mode":"safe"}';
  const output = redactDiagnosticText(input);

  for (const secret of ['firebase-secret', 'refresh-secret', 'pw-secret']) {
    assert.equal(output.includes(secret), false);
  }
  assert.match(output, /mode/);
  assert.match(output, /safe/);
});

test('redacts bearer credentials and JWT-shaped tokens in errors', () => {
  const jwt = 'a'.repeat(32) + '.' + 'b'.repeat(24) + '.' + 'c'.repeat(24);
  const input = `OAuth failed: Bearer bearer-secret-value; ${jwt}`;
  const output = redactDiagnosticText(input);

  assert.equal(output.includes('bearer-secret-value'), false);
  assert.equal(output.includes(jwt), false);
  assert.match(output, /Bearer \[REDACTED\]/);
  assert.match(output, /\[REDACTED_TOKEN\]/);
});

test('does not alter ordinary diagnostic messages', () => {
  const input = 'API health check failed with HTTP 503';
  assert.equal(redactDiagnosticText(input), input);
});


test('diagnostic log stores only redacted messages and details', () => {
  clearDiagnosticEntries();
  diagnosticLog('ERROR', 'test', 'Request failed: access_token=access-secret', {
    refreshToken: 'refresh-secret',
    endpoint: 'https://example.test/callback?code=oauth-secret',
  });

  const entry = getDiagnosticEntries().at(-1);
  assert.ok(entry);
  for (const secret of ['access-secret', 'refresh-secret', 'oauth-secret']) {
    assert.equal(entry.message.includes(secret), false);
  }
  assert.match(entry.message, /REDACTED/);
  clearDiagnosticEntries();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { getAllowedCorsOrigins, resolveAllowedCorsOrigin } from './cors';

test('CORS allowlist includes configured web and supported native origins', () => {
  const allowed = getAllowedCorsOrigins({
    APP_URL: 'https://mini-pvs.example.com/path',
    CORS_ALLOWED_ORIGINS: 'https://admin.example.com,not-a-url',
  } as NodeJS.ProcessEnv);
  assert.equal(allowed.has('https://mini-pvs.example.com'), true);
  assert.equal(allowed.has('https://admin.example.com'), true);
  assert.equal(allowed.has('capacitor://localhost'), true);
  assert.equal(allowed.has('https://localhost'), true);
  assert.equal(allowed.has('http://tauri.localhost'), true);
});

test('CORS rejects unlisted, malformed, and credential-bearing origins', () => {
  const allowed = new Set(['https://mini-pvs.example.com']);
  assert.equal(resolveAllowedCorsOrigin('https://mini-pvs.example.com', allowed), 'https://mini-pvs.example.com');
  assert.equal(resolveAllowedCorsOrigin('capacitor://localhost'), 'capacitor://localhost');
  assert.equal(resolveAllowedCorsOrigin('https://localhost'), 'https://localhost');
  assert.equal(resolveAllowedCorsOrigin('http://tauri.localhost'), 'http://tauri.localhost');
  assert.equal(resolveAllowedCorsOrigin('capacitor://attacker'), null);
  assert.equal(resolveAllowedCorsOrigin('https://attacker.example', allowed), null);
  assert.equal(resolveAllowedCorsOrigin('https://mini-pvs.example.com.evil.test', allowed), null);
  assert.equal(resolveAllowedCorsOrigin('https://user:pass@mini-pvs.example.com', allowed), null);
  assert.equal(resolveAllowedCorsOrigin(undefined, allowed), null);
});

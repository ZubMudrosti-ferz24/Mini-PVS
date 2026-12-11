import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiRequest } from '../platform/apiTransport';

test('API transport preserves relative requests when no backend URL is configured', () => {
  assert.equal(resolveApiRequest('/api/health'), '/api/health');
});

test('API transport resolves relative API paths against the native backend origin', () => {
  assert.equal(String(resolveApiRequest('/api/health', 'https://api.example.com')), 'https://api.example.com/api/health');
});

test('API transport rejects unsafe backend URLs', () => {
  assert.throws(() => resolveApiRequest('/api/health', 'javascript:alert(1)'));
  assert.throws(() => resolveApiRequest('/api/health', 'https://user:pass@api.example.com'));
  assert.throws(() => resolveApiRequest('/api/health', 'http://api.example.com'));
  assert.throws(() => resolveApiRequest('/api/health', 'https://api.example.com/prefix'));
  assert.equal(String(resolveApiRequest('/api/health', 'http://localhost:3000')), 'http://localhost:3000/api/health');
});

test('API transport does not rewrite non-API or non-string requests', () => {
  assert.equal(resolveApiRequest('/assets/logo.svg'), '/assets/logo.svg');
  const request = new Request('https://example.test/api/health');
  assert.equal(resolveApiRequest(request), request);
});

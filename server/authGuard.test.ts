import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFirestoreAccessDocument,
  extractBearerToken,
  verifyAnalyzeAccess,
} from './authGuard';

test('extractBearerToken extracts token case-insensitively and rejects invalid headers', () => {
  assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(extractBearerToken('bearer  token_123 '), 'token_123');
  assert.equal(extractBearerToken('Basic foo'), null);
  assert.equal(extractBearerToken(undefined), null);
});

test('evaluateFirestoreAccessDocument denies pending, rejected, and non-analyze users', () => {
  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'pending' },
        permissions: {
          mapValue: {
            fields: {
              fullOwner: { booleanValue: false },
              analyze: { booleanValue: true },
            },
          },
        },
      },
    }),
    { approved: false, canAnalyze: false, status: 'pending' },
  );

  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        permissions: {
          mapValue: {
            fields: {
              fullOwner: { booleanValue: false },
              analyze: { booleanValue: false },
            },
          },
        },
      },
    }),
    { approved: true, canAnalyze: false, status: 'approved' },
  );
});

test('evaluateFirestoreAccessDocument allows approved users with analyze or fullOwner', () => {
  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        permissions: {
          mapValue: {
            fields: {
              fullOwner: { booleanValue: false },
              analyze: { booleanValue: true },
            },
          },
        },
      },
    }),
    { approved: true, canAnalyze: true, status: 'approved' },
  );

  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        permissions: {
          mapValue: {
            fields: {
              fullOwner: { booleanValue: true },
              analyze: { booleanValue: false },
            },
          },
        },
      },
    }),
    { approved: true, canAnalyze: true, status: 'approved' },
  );
});

test('verifyAnalyzeAccess returns 401 when Authorization header is missing', async () => {
  const res = await verifyAnalyzeAccess(undefined);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 401);
  }
});

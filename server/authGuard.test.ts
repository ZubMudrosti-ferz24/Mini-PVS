import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateChamberLlmSettingsDocument,
  evaluateFirestoreAccessDocument,
  extractBearerToken,
  verifyAnalyzeAccess,
  verifyOwnerAccess,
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
        chamberId: { stringValue: 'orlando_1' },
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
    {
      approved: false,
      canAnalyze: false,
      canReadLaws: false,
      isFullOwner: false,
      chamberId: 'orlando_1',
      status: 'pending',
    },
  );

  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        chamberId: { stringValue: 'orlando_1' },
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
    {
      approved: true,
      canAnalyze: false,
      canReadLaws: false,
      isFullOwner: false,
      chamberId: 'orlando_1',
      status: 'approved',
    },
  );
});

test('evaluateFirestoreAccessDocument allows approved users with analyze or fullOwner', () => {
  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        chamberId: { stringValue: 'orlando_1' },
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
    {
      approved: true,
      canAnalyze: true,
      canReadLaws: true,
      isFullOwner: false,
      chamberId: 'orlando_1',
      status: 'approved',
    },
  );

  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        chamberId: { stringValue: 'orlando_1' },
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
    {
      approved: true,
      canAnalyze: true,
      canReadLaws: true,
      isFullOwner: true,
      chamberId: 'orlando_1',
      status: 'approved',
    },
  );
});


test('evaluateFirestoreAccessDocument allows law-view-only users to read the corpus without analyze access', () => {
  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      fields: {
        status: { stringValue: 'approved' },
        chamberId: { stringValue: 'orlando_1' },
        permissions: {
          mapValue: {
            fields: {
              fullOwner: { booleanValue: false },
              analyze: { booleanValue: false },
              viewLaws: { booleanValue: true },
              editLaws: { booleanValue: false },
            },
          },
        },
      },
    }),
    {
      approved: true,
      canAnalyze: false,
      canReadLaws: true,
      isFullOwner: false,
      chamberId: 'orlando_1',
      status: 'approved',
    },
  );
});

test('evaluateFirestoreAccessDocument supports Admin SDK records with deny-all client rules', () => {
  assert.deepEqual(
    evaluateFirestoreAccessDocument({
      status: 'approved',
      chamberId: 'orlando_1',
      permissions: {
        fullOwner: false,
        analyze: true,
        viewLaws: false,
        editLaws: false,
      },
    }),
    {
      approved: true,
      canAnalyze: true,
      canReadLaws: true,
      isFullOwner: false,
      chamberId: 'orlando_1',
      status: 'approved',
    },
  );

  assert.equal(
    evaluateFirestoreAccessDocument({
      status: 'blocked',
      chamberId: 'orlando_1',
      permissions: { fullOwner: true, analyze: true },
    }).approved,
    false,
  );
});

test('evaluateChamberLlmSettingsDocument defaults to false unless explicitly true', () => {
  assert.equal(evaluateChamberLlmSettingsDocument(null), false);
  assert.equal(evaluateChamberLlmSettingsDocument({ fields: {} }), false);
  assert.equal(
    evaluateChamberLlmSettingsDocument({
      fields: { allowExternalAi: { booleanValue: false } },
    }),
    false,
  );
  assert.equal(
    evaluateChamberLlmSettingsDocument({
      fields: { allowExternalAi: { booleanValue: true } },
    }),
    true,
  );
});

test('verifyAnalyzeAccess and verifyOwnerAccess return 401 when Authorization header is missing', async () => {
  const res = await verifyAnalyzeAccess(undefined);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 401);
  }

  const ownerRes = await verifyOwnerAccess(undefined);
  assert.equal(ownerRes.ok, false);
  if (!ownerRes.ok) {
    assert.equal(ownerRes.status, 401);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAuthGuardCache,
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


test('verifyAnalyzeAccess enforces the active Mini-PVS device session after Firebase identity verification', async (t) => {
  const deps = {
    config: {
      projectId: 'demo-mini-pvs',
      apiKey: 'test-api-key',
      firestoreDatabaseId: '(default)',
    },
    fetchImpl: (async () => new Response(JSON.stringify({
      users: [{
        localId: 'uid_12345678',
        email: 'member@example.test',
        emailVerified: true,
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch,
    getAccessRecord: async () => ({
      status: 'approved',
      chamberId: 'chamber_123',
      permissions: { analyze: true, fullOwner: false },
    }),
    verifySession: async (_uid: string, sessionId: unknown) => sessionId === 'active-session',
  };

  await t.test('accepts an approved user with an active device session', async () => {
    const result = await verifyAnalyzeAccess(
      'Bearer header.payload.signature',
      { sessionId: 'active-session' },
      deps,
    );
    assert.equal(result.ok, true);
  });

  await t.test('rejects a revoked or unknown device session with 401', async () => {
    const result = await verifyAnalyzeAccess(
      'Bearer header.payload.signature',
      { sessionId: 'revoked-session' },
      deps,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
  });

  await t.test('rejects a missing device session with 401', async () => {
    const result = await verifyAnalyzeAccess(
      'Bearer header.payload.signature',
      {},
      deps,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
  });
});

test('clearAuthGuardCache refreshes a cached access decision after re-approval', async () => {
  const uid = 'uid_reapproval_cache_test';
  const token = 'Bearer reapproval.cache.signature';
  let accessRecord: Record<string, unknown> = {
    status: 'pending',
    chamberId: 'chamber_123',
    permissions: { analyze: true },
  };
  let now = 1_900_000_000_000;
  const deps = {
    config: {
      projectId: 'demo-mini-pvs',
      apiKey: 'test-api-key',
      firestoreDatabaseId: '(default)',
    },
    fetchImpl: (async () => new Response(JSON.stringify({
      users: [{ localId: uid, email: 'member@example.test', emailVerified: true }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch,
    getAccessRecord: async () => accessRecord,
    verifySession: async () => true,
    now: () => now,
    cacheTtlMs: 60_000,
  };

  clearAuthGuardCache(uid);
  const denied = await verifyAnalyzeAccess(token, { sessionId: 'session-new' }, deps);
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.status, 403);

  accessRecord = {
    status: 'approved',
    chamberId: 'chamber_123',
    permissions: { analyze: true },
  };
  clearAuthGuardCache(uid);
  now += 1;
  const approved = await verifyAnalyzeAccess(token, { sessionId: 'session-new' }, deps);
  assert.equal(approved.ok, true);

  clearAuthGuardCache(uid);
});

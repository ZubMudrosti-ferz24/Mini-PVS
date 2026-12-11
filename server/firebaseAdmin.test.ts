import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveFirebaseAdminProjectId } from './firebaseAdmin';

test('Firebase Admin uses the app-configured project when service account belongs elsewhere', () => {
  assert.equal(
    resolveFirebaseAdminProjectId('mini-pvs-production', 'service-account-home-project'),
    'mini-pvs-production',
  );
});

test('Firebase Admin trims configured project IDs before using them', () => {
  assert.equal(resolveFirebaseAdminProjectId('  app-project  ', 'service-account-home-project'), 'app-project');
});

test('Firebase Admin falls back to service-account project only when app config is empty', () => {
  assert.equal(
    resolveFirebaseAdminProjectId('', 'service-account-home-project'),
    'service-account-home-project',
  );
});

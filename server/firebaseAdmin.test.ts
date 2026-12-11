import test from 'node:test';
import assert from 'node:assert/strict';
import { isFirebaseProjectCompatible } from './firebaseAdmin';

test('Firebase Admin and client must target the same Firebase project', () => {
  assert.equal(isFirebaseProjectCompatible('gen-lang-client-0866075325', 'gen-lang-client-0866075325'), true);
  assert.equal(isFirebaseProjectCompatible('other-project', 'gen-lang-client-0866075325'), false);
  assert.equal(isFirebaseProjectCompatible('', 'gen-lang-client-0866075325'), false);
  assert.equal(isFirebaseProjectCompatible('gen-lang-client-0866075325', ''), false);
});

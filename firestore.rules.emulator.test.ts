import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import fs from 'node:fs';
import path from 'node:path';

const projectId = 'demo-mini-pvs';
let env: RulesTestEnvironment;

const protectedDocuments = [
  'accessRequests/user_12345678',
  'users/user_12345678/private/profile',
  'users/user_12345678/private/security',
  'chambers/chamber_123/members/user_12345678',
  'chambers/chamber_123/invites/invite_123',
  'chambers/chamber_123/acts/act_123',
  'chambers/chamber_123/acts/act_123/chunks/chunk_123',
  'chambers/chamber_123/cases/case_123',
  'chambers/chamber_123/settings/llm',
  'chambers/chamber_123/auditLogs/log_123',
  'usage/2026-12-11',
];

before(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host, 'FIRESTORE_EMULATOR_HOST must be set by firebase emulators:exec');
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: host.split(':')[0],
      port: Number(host.split(':')[1]),
      rules: fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8'),
    },
  });
});

after(async () => {
  await env?.cleanup();
});

test('unauthenticated clients cannot read or write any protected document', async () => {
  const db = env.unauthenticatedContext().firestore();
  for (const documentPath of protectedDocuments) {
    await assertFails(getDoc(doc(db, documentPath)));
    await assertFails(setDoc(doc(db, documentPath), { probe: true }));
    await assertFails(deleteDoc(doc(db, documentPath)));
  }
});

test('authenticated clients cannot read or write any protected document', async () => {
  const db = env.authenticatedContext('user_12345678', {
    email: 'member@example.test',
    email_verified: true,
    auth_time: 1_800_000_000,
  }).firestore();

  for (const documentPath of protectedDocuments) {
    await assertFails(getDoc(doc(db, documentPath)));
    await assertFails(setDoc(doc(db, documentPath), { probe: true }));
    await assertFails(deleteDoc(doc(db, documentPath)));
  }
});

test('authenticated clients cannot list protected collections', async () => {
  const db = env.authenticatedContext('user_12345678', {
    email: 'member@example.test',
    email_verified: true,
  }).firestore();

  await assertFails(getDocs(collection(db, 'accessRequests')));
  await assertFails(getDocs(collection(db, 'chambers/chamber_123/acts')));
  await assertFails(getDocs(collection(db, 'chambers/chamber_123/cases')));
  await assertFails(getDocs(collection(db, 'usage')));
});


test('owner identities cannot bypass the server-only Firestore boundary', async () => {
  const legacyOwnerDb = env.authenticatedContext('legacy-owner-uid', {
    email: 'kartashowyar777@gmail.com',
    email_verified: true,
    auth_time: 1_800_000_000,
  }).firestore();
  const configuredOwnerDb = env.authenticatedContext('configured-owner-uid', {
    email: 'owner-alias@example.test',
    email_verified: true,
    auth_time: 1_800_000_000,
  }).firestore();

  for (const db of [legacyOwnerDb, configuredOwnerDb]) {
    await assertFails(getDoc(doc(db, 'accessRequests/legacy-owner-uid')));
    await assertFails(getDoc(doc(db, 'chambers/chamber_123')));
    await assertFails(getDocs(collection(db, 'chambers')));
  }
});

test('server-side Admin SDK bypass is available only through emulator security-disabled context', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const ref = doc(context.firestore(), 'chambers/chamber_123/cases/case_123');
    await setDoc(ref, { outputMarkdown: 'server-only fixture' });
    const snapshot = await getDoc(ref);
    assert.equal(snapshot.exists(), true);
    assert.equal(snapshot.data()?.outputMarkdown, 'server-only fixture');
  });
});

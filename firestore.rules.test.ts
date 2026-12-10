import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const blueprint = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'),
);
const rulesText = fs.readFileSync(
  path.resolve(process.cwd(), 'firestore.rules'),
  'utf8',
);

test('firestore.rules includes default-deny global safety net and v2 rules', () => {
  assert.match(rulesText, /rules_version = '2';/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
});

test('every collection path in firebase-blueprint.json has a matching rule block', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.length >= 9);
  assert.match(rulesText, /match \/accessRequests\/\{userId\}/);
  assert.match(rulesText, /match \/users\/\{userId\}\/private\/profile/);
  assert.match(rulesText, /match \/chambers\/\{chamberId\}/);
  assert.match(rulesText, /match \/members\/\{memberUid\}/);
  assert.match(rulesText, /match \/invites\/\{inviteId\}/);
  assert.match(rulesText, /match \/acts\/\{actId\}/);
  assert.match(rulesText, /match \/chunks\/\{chunkId\}/);
  assert.match(rulesText, /match \/cases\/\{caseId\}/);
  assert.match(rulesText, /match \/settings\/\{settingId\}/);
});

test('rules enforce email verification, path ID validation, and strict keys', () => {
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /function isValidId\(id\)/);
  assert.match(rulesText, /data\.keys\(\)\.hasAll\(/);
  assert.match(rulesText, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesText, /affectedKeys\(\)\.hasOnly\(/);
});

test('access requests and private profiles are server-only', () => {
  assert.match(rulesText, /match \/accessRequests\/\{userId\} \{\s*\/\/ Access records[\s\S]*?allow read, write: if false;/);
  assert.match(rulesText, /match \/users\/\{userId\}\/private\/profile \{\s*\/\/ Private profiles[\s\S]*?allow read, write: if false;/);
  assert.match(rulesText, /match \/chambers\/\{chamberId\} \{\s*\/\/ Chamber metadata[\s\S]*?allow read, write: if false;/);
  assert.match(rulesText, /match \/members\/\{memberUid\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/invites\/\{inviteId\} \{\s*allow read, write: if false;/);
});

test('sensitive chamber data cannot be read or written directly from client SDK', () => {
  assert.match(rulesText, /match \/acts\/\{actId\} \{\s*\/\/ Legal corpus access[\s\S]*?allow read, write: if false;/);
  assert.match(rulesText, /match \/chunks\/\{chunkId\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/cases\/\{caseId\} \{\s*\/\/ Archive data[\s\S]*?allow read, write: if false;/);
  assert.match(rulesText, /match \/settings\/\{settingId\} \{\s*\/\/ Chamber settings[\s\S]*?allow read, write: if false;/);
});

test('granular permission helpers gate acts, archive, charter, and access management', () => {
  assert.match(rulesText, /function canReadActs\(chamberId\)/);
  assert.match(rulesText, /function canEditActs\(chamberId\)/);
  assert.match(rulesText, /function canReadArchive\(chamberId\)/);
  assert.match(rulesText, /function canEditArchive\(chamberId\)/);
  assert.match(rulesText, /function canReadCharter\(chamberId\)/);
  assert.match(rulesText, /function canEditCharter\(chamberId\)/);
  assert.match(rulesText, /function canManageAccessRequests\(\)/);
  assert.match(rulesText, /data\.hierarchyLevel <= 8/);
  assert.match(rulesText, /function isValidChamberLlmSettings\(data, chamberId\)/);
  assert.match(rulesText, /Chamber settings are accessed only through the server API/);
  assert.match(rulesText, /match \/auditLogs\/\{logId\}/);
  assert.match(rulesText, /match \/auditLogs\/\{logId\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /match \/usage\/\{dateKey\}/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAndroidProject } from './prepare-android.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mini-pvs-android-'));
  const app = join(root, 'android', 'app');
  mkdirSync(join(app, 'src', 'main'), { recursive: true });
  writeFileSync(join(root, 'firebase-applet-config.json'), JSON.stringify({
    projectId: 'mini-pvs-test',
    messagingSenderId: '123456789',
    oAuthClientId: 'web-client.apps.googleusercontent.com',
  }));
  writeFileSync(join(app, 'google-services.json'), JSON.stringify({
    project_info: { project_id: 'mini-pvs-test', project_number: '123456789' },
    client: [{
      client_info: { android_client_info: { package_name: 'com.minipvs.portal' } },
      oauth_client: [
        { client_type: 1, client_id: 'android-client.apps.googleusercontent.com' },
        { client_type: 3, client_id: 'web-client.apps.googleusercontent.com' },
      ],
    }],
  }));
  writeFileSync(join(root, 'android', 'variables.gradle'), 'ext {\n    minSdkVersion = 26\n}\n');
  writeFileSync(join(root, 'android', 'build.gradle'), 'buildscript {\n    dependencies {\n        classpath "com.android.tools.build:gradle:8.13.0"\n    }\n}\n');
  writeFileSync(join(app, 'build.gradle'), "apply plugin: 'com.android.application'\n");
  writeFileSync(join(app, 'src', 'main', 'AndroidManifest.xml'), '<manifest><application android:allowBackup="true"></application></manifest>');
  return root;
}

test('prepares Google Sign-In dependencies and disables Android backup', () => {
  const root = fixture();
  try {
    const result = prepareAndroidProject(root);
    assert.equal(result.appId, 'com.minipvs.portal');
    assert.equal(result.firebaseProjectId, 'mini-pvs-test');
    const variables = readFileSync(join(root, 'android', 'variables.gradle'), 'utf8');
    assert.match(variables, /rgcfaIncludeGoogle\s*=\s*true/);
    assert.match(variables, /androidxCredentialsVersion\s*=\s*'1\.3\.0'/);
    const rootGradle = readFileSync(join(root, 'android', 'build.gradle'), 'utf8');
    assert.match(rootGradle, /com\.google\.gms:google-services:4\.6\.0/);
    const appGradle = readFileSync(join(root, 'android', 'app', 'build.gradle'), 'utf8');
    assert.match(appGradle, /com\.google\.gms\.google-services/);
    const manifest = readFileSync(join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /android:allowBackup="false"/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Android preparation is idempotent', () => {
  const root = fixture();
  try {
    prepareAndroidProject(root);
    prepareAndroidProject(root);
    const variables = readFileSync(join(root, 'android', 'variables.gradle'), 'utf8');
    const rootGradle = readFileSync(join(root, 'android', 'build.gradle'), 'utf8');
    const appGradle = readFileSync(join(root, 'android', 'app', 'build.gradle'), 'utf8');
    assert.equal((variables.match(/rgcfaIncludeGoogle/g) || []).length, 1);
    assert.equal((variables.match(/androidxCredentialsVersion/g) || []).length, 1);
    assert.equal((rootGradle.match(/com\.google\.gms:google-services/g) || []).length, 1);
    assert.equal((appGradle.match(/com\.google\.gms\.google-services/g) || []).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects google-services from another Firebase project', () => {
  const root = fixture();
  try {
    const file = join(root, 'android', 'app', 'google-services.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.project_info.project_id = 'wrong-project';
    writeFileSync(file, JSON.stringify(config));
    assert.throws(() => prepareAndroidProject(root), /другому Firebase-проекту/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects a missing Android OAuth client', () => {
  const root = fixture();
  try {
    const file = join(root, 'android', 'app', 'google-services.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.client[0].oauth_client = config.client[0].oauth_client.filter((client) => client.client_type !== 1);
    writeFileSync(file, JSON.stringify(config));
    assert.throws(() => prepareAndroidProject(root), /нет Android OAuth Client/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

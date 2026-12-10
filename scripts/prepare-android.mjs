import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appId = 'com.minipvs.portal';

function ensureGradleVariables(source) {
  const required = [
    ['rgcfaIncludeGoogle', 'true'],
    ['androidxCredentialsVersion', "'1.3.0'"],
  ];
  let result = source;
  const missing = required.filter(([name]) => !new RegExp('\\b' + name + '\\s*=').test(result));
  if (!missing.length) return result;

  const additions = missing.map(([name, value]) => `    ${name} = ${value}`).join('\\n');
  if (/ext\\s*\\{/.test(result)) {
    return result.replace(/ext\\s*\\{/, (match) => `${match}\\n${additions}`);
  }
  return `${result.trimEnd()}\\n\\next {\\n${additions}\\n}\\n`;
}

function ensureGoogleServicesPlugin(rootGradle, appGradle) {
  let root = rootGradle;
  let app = appGradle;

  if (!root.includes('com.google.gms:google-services')) {
    const dependencyBlock = /dependencies\\s*\\{/;
    if (!dependencyBlock.test(root)) {
      throw new Error('Не найден dependencies-блок в android/build.gradle для Google Services Gradle Plugin.');
    }
    root = root.replace(
      dependencyBlock,
      (match) => match + "\\n        classpath 'com.google.gms:google-services:4.6.0'",
    );
  }

  if (!app.includes('com.google.gms.google-services')) {
    app = app.trimEnd() + "\\n\\napply plugin: 'com.google.gms.google-services'\\n";
  }
  return { rootGradle: root, appGradle: app };
}

function disableAndroidBackup(manifestSource) {
  const applicationTag = manifestSource.match(/<application\\b[^>]*>/);
  if (!applicationTag) throw new Error('В AndroidManifest.xml не найден тег application.');
  const tag = applicationTag[0];
  if (/\\bandroid:allowBackup\\s*=/.test(tag)) {
    const updated = tag.replace(/android:allowBackup\\s*=\\s*["'][^"']*["']/, 'android:allowBackup="false"');
    return manifestSource.replace(tag, updated);
  }
  return manifestSource.replace(tag, tag.replace(/>$/, ' android:allowBackup="false">'));
}

export function prepareAndroidProject(root = process.cwd()) {
  const androidPath = resolve(root, 'android');
  const variablesPath = resolve(androidPath, 'variables.gradle');
  const rootGradlePath = resolve(androidPath, 'build.gradle');
  const appGradlePath = resolve(androidPath, 'app/build.gradle');
  const manifestPath = resolve(androidPath, 'app/src/main/AndroidManifest.xml');
  const googleServicesPath = resolve(androidPath, 'app/google-services.json');

  if (![variablesPath, rootGradlePath, appGradlePath, manifestPath].every(existsSync)) {
    throw new Error('Android-проект не найден. Сначала выполните npx cap add android.');
  }
  if (!existsSync(googleServicesPath)) {
    throw new Error('Не найден android/app/google-services.json. Скачайте конфигурацию Android-приложения из Firebase Console.');
  }

  const firebaseConfig = JSON.parse(readFileSync(googleServicesPath, 'utf8'));
  const webFirebaseConfig = JSON.parse(readFileSync(resolve(root, 'firebase-applet-config.json'), 'utf8'));
  if (firebaseConfig.project_info?.project_id !== webFirebaseConfig.projectId
    || String(firebaseConfig.project_info?.project_number) !== String(webFirebaseConfig.messagingSenderId)) {
    throw new Error('google-services.json относится к другому Firebase-проекту, чем firebase-applet-config.json.');
  }

  const registeredApp = firebaseConfig.client?.find(
    (client) => client.client_info?.android_client_info?.package_name === appId,
  );
  if (!registeredApp) {
    throw new Error(`google-services.json не содержит Android-приложение с package name ${appId}. Проверьте Firebase Console.`);
  }

  const androidOAuthClient = registeredApp.oauth_client?.find((client) => client.client_type === 1);
  if (!androidOAuthClient) {
    throw new Error('В google-services.json нет Android OAuth Client. Добавьте SHA-1/SHA-256 debug-ключа в Firebase и скачайте файл повторно.');
  }

  const webOAuthClient = registeredApp.oauth_client?.find((client) => client.client_type === 3);
  if (webFirebaseConfig.oAuthClientId && webOAuthClient?.client_id !== webFirebaseConfig.oAuthClientId) {
    throw new Error('OAuth Web Client ID в google-services.json не совпадает с firebase-applet-config.json.');
  }

  const variables = ensureGradleVariables(readFileSync(variablesPath, 'utf8'));
  writeFileSync(variablesPath, variables);

  const gradle = ensureGoogleServicesPlugin(
    readFileSync(rootGradlePath, 'utf8'),
    readFileSync(appGradlePath, 'utf8'),
  );
  writeFileSync(rootGradlePath, gradle.rootGradle);
  writeFileSync(appGradlePath, gradle.appGradle);

  const manifest = disableAndroidBackup(readFileSync(manifestPath, 'utf8'));
  writeFileSync(manifestPath, manifest);

  return { appId, firebaseProjectId: firebaseConfig.project_info.project_id };
}

const isDirectRun = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const result = prepareAndroidProject();
  console.log(`Android Firebase, Google Sign-In, and no-backup configuration prepared for ${result.appId}.`);
}

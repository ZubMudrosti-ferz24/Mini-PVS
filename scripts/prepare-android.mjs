import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const appId = 'com.minipvs.portal';
const variablesPath = resolve('android/variables.gradle');
const rootGradlePath = resolve('android/build.gradle');
const appGradlePath = resolve('android/app/build.gradle');
const appPath = resolve('android/app');
const manifestPath = resolve('android/app/src/main/AndroidManifest.xml');
const googleServicesPath = resolve(appPath, 'google-services.json');

if (!existsSync(variablesPath) || !existsSync(rootGradlePath)
  || !existsSync(appGradlePath) || !existsSync(appPath) || !existsSync(manifestPath)) {
  throw new Error('Android-проект не найден. Сначала выполните npx cap add android.');
}
if (!existsSync(googleServicesPath)) {
  throw new Error('Не найден android/app/google-services.json. Скачайте конфигурацию Android-приложения из Firebase Console.');
}

const firebaseConfig = JSON.parse(readFileSync(googleServicesPath, 'utf8'));
const webFirebaseConfig = JSON.parse(readFileSync(resolve('firebase-applet-config.json'), 'utf8'));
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

let variables = readFileSync(variablesPath, 'utf8');
if (!/rgcfaIncludeGoogle/.test(variables)) {
  if (/ext\s*\{/.test(variables)) {
    variables = variables.replace(/ext\s*\{/, (match) => `${match}\n    rgcfaIncludeGoogle = true`);
  } else {
    variables += '\next { rgcfaIncludeGoogle = true }\n';
  }
  writeFileSync(variablesPath, variables);
}

let rootGradle = readFileSync(rootGradlePath, 'utf8');
if (!rootGradle.includes('com.google.gms:google-services')) {
  const dependencyBlock = /dependencies\s*\{/;
  if (!dependencyBlock.test(rootGradle)) {
    throw new Error('Не найден dependencies-блок в android/build.gradle для Google Services Gradle Plugin.');
  }
  rootGradle = rootGradle.replace(dependencyBlock, (match) => match + '\n        classpath \'com.google.gms:google-services:4.4.4\'');
  writeFileSync(rootGradlePath, rootGradle);
}

let appGradle = readFileSync(appGradlePath, 'utf8');
if (!appGradle.includes('com.google.gms.google-services')) {
  appGradle += '\n\napply plugin: \'com.google.gms.google-services\'\n';
  writeFileSync(appGradlePath, appGradle);
}

let manifest = readFileSync(manifestPath, 'utf8');
if (/<application[^>]*android:allowBackup="true"/.test(manifest)) {
  manifest = manifest.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
} else if (!/<application[^>]*android:allowBackup=/.test(manifest)) {
  manifest = manifest.replace(/<application\b/, '<application android:allowBackup="false"');
}
writeFileSync(manifestPath, manifest);

console.log('Android Firebase, Google Sign-In, and no-backup configuration prepared.');
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const appId = 'com.minipvs.portal';
const variablesPath = resolve('android/variables.gradle');
const appPath = resolve('android/app');
const googleServicesPath = resolve(appPath, 'google-services.json');

if (!existsSync(variablesPath) || !existsSync(appPath)) {
  throw new Error('Android-проект не найден. Сначала выполните npx cap add android.');
}
if (!existsSync(googleServicesPath)) {
  throw new Error(
    'Не найден android/app/google-services.json. Скачайте конфигурацию Android-приложения из Firebase Console.',
  );
}

const firebaseConfig = JSON.parse(readFileSync(googleServicesPath, 'utf8'));
const registeredApp = firebaseConfig.client?.find(
  (client) => client.client_info?.android_client_info?.package_name === appId,
);
if (!registeredApp) {
  throw new Error(
    `google-services.json не содержит Android-приложение с package name ${appId}. Проверьте Firebase Console.`,
  );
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

console.log('Android Firebase Google Sign-In configuration prepared.');

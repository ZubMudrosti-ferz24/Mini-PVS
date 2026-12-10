import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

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

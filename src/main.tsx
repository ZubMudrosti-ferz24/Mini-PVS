import { diagnosticLog, installDiagnostics } from './platform/diagnostics';
import {createRoot} from 'react-dom/client';
import './index.css';
import { apiFetch, resolveApiRequest } from './platform/apiTransport';
import { initializeNativePlatform } from './platform/nativeBridge';
import {
  initializeNativeLifecycle,
  isDeviceNetworkConnected,
  setApiReachable,
} from './platform/nativeLifecycle';

declare global {
  interface Window {
    __MINIPVS_BOOTED__?: boolean;
  }
}

installDiagnostics();
diagnosticLog('INFO', 'startup', 'Модуль запуска загружен');

const rootElement = document.getElementById('root');
const bootScreen = document.getElementById('boot-screen');
const bootMessage = document.getElementById('boot-message');
const bootTitle = document.getElementById('boot-title');
const bootSpinner = document.querySelector<HTMLElement>('.boot-spinner');
const bootTrack = document.querySelector<HTMLElement>('.boot-track');
const bootNote = document.getElementById('boot-note');
const bootRetry = document.getElementById('boot-retry') as HTMLButtonElement | null;

function setBootMessage(message: string) {
  if (bootMessage) bootMessage.textContent = message;
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForBackend(): Promise<boolean> {
  let attempt = 0;
  let delay = 1800;
  const maxAttempts = 4;

  while (attempt < maxAttempts) {
    if (!isDeviceNetworkConnected()) return false;
    attempt += 1;
    setBootMessage(
      attempt === 1
        ? 'Подключаемся к серверу. Обычно это занимает несколько секунд.'
        : 'Сервер ещё запускается. Повторно проверяем соединение автоматически.',
    );

    const controller = new AbortController();
    const requestTimeout = window.setTimeout(() => {
      diagnosticLog('WARN', 'network', `Тайм-аут проверки API (попытка ${attempt}) после 20 секунд`);
      controller.abort();
    }, 20_000);
    try {
      const response = await apiFetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (response.ok) {
        const payload = await response.json().catch(() => null) as { ok?: boolean } | null;
        if (payload?.ok === true) return true;
      }
    } catch (error) {
      diagnosticLog('WARN', 'network', `Проверка API не удалась (попытка ${attempt})`, error);
    } finally {
      window.clearTimeout(requestTimeout);
    }

    if (!isDeviceNetworkConnected() || attempt >= maxAttempts) return false;
    await wait(delay);
    delay = Math.min(Math.round(delay * 1.35), 12_000);
  }
  return false;
}

async function startApplication() {
  diagnosticLog('INFO', 'startup', 'Начало инициализации Mini-PVS');
  if (!rootElement) throw new Error('Не найден корневой элемент приложения.');
  diagnosticLog('INFO', 'startup', 'Инициализация нативной платформы');
  await initializeNativePlatform();
  diagnosticLog('INFO', 'startup', 'Инициализация сетевого мониторинга');
  await initializeNativeLifecycle();
  diagnosticLog('INFO', 'network', `Адрес проверки API: ${String(resolveApiRequest('/api/health'))}`);
  diagnosticLog('INFO', 'network', 'Проверка доступности API');
  const backendReady = await waitForBackend();
  diagnosticLog(backendReady ? 'INFO' : 'WARN', 'network', backendReady ? 'API доступен' : 'API не ответил на стартовые проверки');
  setApiReachable(backendReady);

  setBootMessage(backendReady
    ? 'Сервер доступен. Загружаем интерфейс Mini-PVS…'
    : 'Сервер временно недоступен. Открываем ранее сохранённые данные…');
  const { default: App } = await import('./App.tsx');
  createRoot(rootElement).render(<App />);
  diagnosticLog('INFO', 'startup', 'Интерфейс React смонтирован');

  window.__MINIPVS_BOOTED__ = true;
  bootScreen?.remove();
}

void startApplication().catch((error: unknown) => {
  diagnosticLog('ERROR', 'startup', 'Не удалось запустить приложение', error);
  if (bootTitle) bootTitle.textContent = 'Не удалось запустить Mini-PVS';
  setBootMessage(error instanceof Error && error.message
    ? error.message
    : 'Не удалось инициализировать приложение. Проверьте установку и повторите запуск.');
  if (bootSpinner) bootSpinner.hidden = true;
  if (bootTrack) bootTrack.hidden = true;
  if (bootNote) bootNote.textContent = 'Приложение не будет перезагружаться бесконечно. После устранения причины нажмите кнопку ниже.';
  if (bootRetry) {
    bootRetry.hidden = false;
    bootRetry.addEventListener('click', () => window.location.reload(), { once: true });
  }
});

import {createRoot} from 'react-dom/client';
import './index.css';
import { apiFetch } from './platform/apiTransport';
import { initializeNativePlatform } from './platform/nativeBridge';
import {
  initializeNativeLifecycle,
  isDeviceNetworkConnected,
  isNetworkOnline,
  setApiReachable,
} from './platform/nativeLifecycle';

declare global {
  interface Window {
    __MINIPVS_BOOTED__?: boolean;
  }
}

const rootElement = document.getElementById('root');
const bootScreen = document.getElementById('boot-screen');
const bootMessage = document.getElementById('boot-message');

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
    const requestTimeout = window.setTimeout(() => controller.abort(), 7000);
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
    } catch {
      // The hosting service may be waking up, restarting, or temporarily unreachable.
    } finally {
      window.clearTimeout(requestTimeout);
    }

    if (!isDeviceNetworkConnected() || attempt >= maxAttempts) return false;
    await wait(delay);
    delay = Math.min(Math.round(delay * 1.35), 12_000);
  }
  return false;
}

function startBackendHealthMonitor(): void {
  let checking = false;
  const check = async () => {
    if (checking) return;
    if (!isDeviceNetworkConnected()) {
      setApiReachable(false);
      return;
    }
    checking = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 7000);
    try {
      const response = await apiFetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => null) as { ok?: boolean } | null;
      setApiReachable(response.ok && payload?.ok === true);
    } catch {
      setApiReachable(false);
    } finally {
      window.clearTimeout(timeout);
      checking = false;
    }
  };

  void check();
  window.setInterval(() => { void check(); }, 15_000);
}

async function startApplication() {
  if (!rootElement) throw new Error('Не найден корневой элемент приложения.');
  await initializeNativePlatform();
  await initializeNativeLifecycle();
  const backendReady = await waitForBackend();
  setApiReachable(backendReady);

  setBootMessage(backendReady
    ? 'Сервер доступен. Загружаем интерфейс Mini-PVS…'
    : 'Сервер временно недоступен. Открываем ранее сохранённые данные…');
  const { default: App } = await import('./App.tsx');
  createRoot(rootElement).render(<App />);

  window.__MINIPVS_BOOTED__ = true;
  bootScreen?.remove();
  startBackendHealthMonitor();
}

void startApplication().catch(() => {
  setBootMessage('Не удалось загрузить интерфейс. Повторяем попытку автоматически…');
  window.setTimeout(() => window.location.reload(), 5000);
});

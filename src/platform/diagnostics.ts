export type DiagnosticLevel = 'INFO' | 'WARN' | 'ERROR';

export interface DiagnosticEntry {
  timestamp: string;
  level: DiagnosticLevel;
  source: string;
  message: string;
}

const STORAGE_KEY = 'mini-pvs-diagnostics-v1';
const MAX_ENTRIES = 600;
const entries: DiagnosticEntry[] = [];
const listeners = new Set<() => void>();
let installed = false;

function redact(value: string): string {
  return value
    .replace(/(access_token|id_token|refresh_token|client_secret|authorization|password|code_verifier|\bcode)\s*[:=]\s*[^\s&,;]+/gi, '$1=[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g, '[REDACTED_TOKEN]');
}

function safeUrl(value: string): string {
  try {
    const parsed = new URL(value, window.location.href);
    return parsed.origin + parsed.pathname;
  } catch {
    return value.split(/[?#]/, 1)[0];
  }
}

function describe(value: unknown): string {
  if (value instanceof Error) {
    const error = value as Error & { code?: unknown; cause?: unknown };
    const parts = [error.name, error.message];
    if (error.code !== undefined) parts.push(`code=${String(error.code)}`);
    if (error.cause !== undefined) parts.push(`cause=${String(error.cause)}`);
    if (error.stack) parts.push(error.stack);
    return redact(parts.join(' | '));
  }
  if (typeof value === 'string') return redact(value);
  try {
    return redact(JSON.stringify(value, (key, item) =>
      /token|secret|password|authorization|verifier|oauth.?code/i.test(key) ? '[REDACTED]' : item,
    ) ?? String(value));
  } catch {
    return redact(String(value));
  }
}

function persist(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)));
  } catch {
    // Diagnostics must never interfere with normal application behavior.
  }
}

function restore(): void {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as DiagnosticEntry[];
    if (Array.isArray(saved)) {
      for (const entry of saved.slice(-MAX_ENTRIES)) {
        if (
          entry && typeof entry.timestamp === 'string' &&
          ['INFO', 'WARN', 'ERROR'].includes(entry.level) &&
          typeof entry.source === 'string' && typeof entry.message === 'string'
        ) entries.push({ ...entry, message: redact(entry.message) });
      }
    }
  } catch {
    // Ignore damaged or unavailable diagnostic storage.
  }
}

export function diagnosticLog(
  level: DiagnosticLevel,
  source: string,
  message: string,
  details?: unknown,
): void {
  entries.push({
    timestamp: new Date().toISOString(),
    level,
    source: redact(source),
    message: redact(message + (details === undefined ? '' : ' — ' + describe(details))),
  });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  persist();
  listeners.forEach((listener) => listener());
}

export function getDiagnosticEntries(): DiagnosticEntry[] {
  return [...entries];
}

export function getDiagnosticEnvironment(): Record<string, unknown> {
  return {
    capturedAt: new Date().toISOString(),
    platform: navigator.platform,
    userAgent: navigator.userAgent,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    online: navigator.onLine,
    cookieEnabled: navigator.cookieEnabled,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory || null,
    screen: { width: screen.width, height: screen.height, pixelRatio: window.devicePixelRatio },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    page: safeUrl(window.location.href),
  };
}

export function clearDiagnosticEntries(): void {
  entries.length = 0;
  diagnosticLog('INFO', 'diagnostics', 'Журнал очищен');
}

export function subscribeDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function installDiagnostics(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  restore();
  diagnosticLog('INFO', 'startup', 'Диагностика запущена', getDiagnosticEnvironment());

  window.addEventListener('error', (event) => {
    const target = event.target;
    if (target && target !== window && 'src' in target) {
      const element = target as HTMLImageElement | HTMLScriptElement | HTMLLinkElement;
      const url = 'src' in element ? element.src : (element as HTMLLinkElement).href;
      diagnosticLog('ERROR', 'resource', 'Не удалось загрузить ресурс', {
        tag: element.tagName,
        url: url ? safeUrl(url) : '',
      });
      return;
    }
    diagnosticLog('ERROR', 'window', event.message || 'Необработанная ошибка окна', {
      file: event.filename ? safeUrl(event.filename) : '',
      line: event.lineno,
      column: event.colno,
      error: event.error,
    });
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    diagnosticLog('ERROR', 'promise', 'Необработанное отклонение Promise', event.reason);
  });

  window.addEventListener('online', () => diagnosticLog('INFO', 'network', 'Сеть доступна'));
  window.addEventListener('offline', () => diagnosticLog('WARN', 'network', 'Сеть недоступна'));

  window.addEventListener('securitypolicyviolation', (event) => {
    diagnosticLog('ERROR', 'csp', 'Браузер заблокировал запрос или ресурс по CSP', {
      directive: event.effectiveDirective,
      blockedURI: event.blockedURI ? safeUrl(event.blockedURI) : '',
      sourceFile: event.sourceFile ? safeUrl(event.sourceFile) : '',
      line: event.lineNumber,
    });
  });

  window.addEventListener('vite:preloadError', (event) => {
    diagnosticLog('ERROR', 'module-loader', 'Не удалось загрузить модуль приложения', (event as Event & { payload?: unknown }).payload);
  });

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const input = args[0];
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = safeUrl(rawUrl);
    const method = args[1]?.method || (input instanceof Request ? input.method : 'GET');
    const startedAt = Date.now();
    try {
      const response = await originalFetch(...args);
      const durationMs = Date.now() - startedAt;
      if (!response.ok || durationMs >= 8000) {
        diagnosticLog(response.ok ? 'WARN' : 'ERROR', 'http', 'Ответ HTTP-запроса', {
          method,
          url,
          status: response.status,
          statusText: response.statusText,
          durationMs,
          contentType: response.headers.get('content-type'),
          requestId: response.headers.get('x-request-id') || response.headers.get('x-correlation-id'),
        });
      }
      return response;
    } catch (error) {
      diagnosticLog('ERROR', 'fetch', `Сетевой запрос не выполнен: ${method} ${url}`, {
        durationMs: Date.now() - startedAt,
        error,
      });
      throw error;
    }
  };

  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);
  console.warn = (...args: unknown[]) => {
    diagnosticLog('WARN', 'console', args.map(describe).join(' '));
    originalWarn(...args);
  };
  console.error = (...args: unknown[]) => {
    diagnosticLog('ERROR', 'console', args.map(describe).join(' '));
    originalError(...args);
  };
}

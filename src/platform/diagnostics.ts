export type DiagnosticLevel = 'INFO' | 'WARN' | 'ERROR';

export interface DiagnosticEntry {
  timestamp: string;
  level: DiagnosticLevel;
  source: string;
  message: string;
}

const entries: DiagnosticEntry[] = [];
const listeners = new Set<() => void>();
let installed = false;

const SENSITIVE_KEY_VALUE =
  /(["']?(?:access[_-]?token|id[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|authorization|password|code[_-]?verifier|oauth[_-]?code|oauth[_-]?state|state|token|secret|key|code)["']?\s*[:=]\s*["']?)[^"'&,\s;}\]]*/gi;
const SENSITIVE_URL_PARAMETER =
  /([?&#](?:access[_-]?token|id[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|authorization|password|code[_-]?verifier|oauth[_-]?code|oauth[_-]?state|state|token|secret|key|code)=)[^&#\s"'<>]*/gi;

export function redactDiagnosticText(value: string): string {
  return value
    .replace(SENSITIVE_KEY_VALUE, '$1[REDACTED]')
    .replace(SENSITIVE_URL_PARAMETER, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g, '[REDACTED_TOKEN]');
}

function describe(value: unknown): string {
  if (value instanceof Error) {
    return redactDiagnosticText([value.name, value.message, value.stack].filter(Boolean).join(' | '));
  }
  if (typeof value === 'string') return redactDiagnosticText(value);

  try {
    const serialized = JSON.stringify(value, (key, item) =>
      /token|secret|password|authorization|verifier|oauth.?code|oauth.?state|api.?key|^key$|^state$/i.test(key)
        ? '[REDACTED]'
        : item,
    );
    return redactDiagnosticText(serialized ?? String(value));
  } catch {
    return redactDiagnosticText(String(value));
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
    source,
    message: redactDiagnosticText(message + (details === undefined ? '' : ' — ' + describe(details))),
  });
  if (entries.length > 1000) entries.splice(0, entries.length - 1000);
  listeners.forEach((listener) => listener());
}

export function getDiagnosticEntries(): DiagnosticEntry[] {
  return [...entries];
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

  diagnosticLog('INFO', 'startup', 'Диагностика запущена', {
    platform: navigator.platform,
    language: navigator.language,
    userAgent: navigator.userAgent,
    online: navigator.onLine,
  });

  window.addEventListener('error', (event) => {
    const target = event.target;
    if (target && target !== window && 'src' in target) {
      const element = target as HTMLImageElement | HTMLScriptElement | HTMLLinkElement;
      diagnosticLog('ERROR', 'resource', 'Ошибка загрузки ресурса', {
        tag: element.tagName,
        url: 'src' in element ? element.src : (element as HTMLLinkElement).href,
      });
      return;
    }
    diagnosticLog('ERROR', 'window', event.message || 'Необработанная ошибка окна', {
      file: event.filename,
      line: event.lineno,
      column: event.colno,
      error: event.error,
    });
  }, true);

  window.addEventListener('unhandledrejection', (event) =>
    diagnosticLog('ERROR', 'promise', 'Необработанное отклонение Promise', event.reason),
  );
  window.addEventListener('online', () => diagnosticLog('INFO', 'network', 'Сеть доступна'));
  window.addEventListener('offline', () => diagnosticLog('WARN', 'network', 'Сеть недоступна'));
  window.addEventListener('securitypolicyviolation', (event) => {
    diagnosticLog('ERROR', 'csp', 'Браузер заблокировал сетевой или ресурсный запрос по CSP', {
      directive: event.effectiveDirective,
      blockedURI: event.blockedURI,
      sourceFile: event.sourceFile,
      line: event.lineNumber,
    });
  });

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const input = args[0];
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
    let safeUrl = rawUrl;
    try {
      const parsed = new URL(rawUrl, window.location.href);
      safeUrl = parsed.origin + parsed.pathname;
    } catch {
      safeUrl = redactDiagnosticText(rawUrl);
    }
    const method = args[1]?.method || (input instanceof Request ? input.method : 'GET');

    try {
      return await originalFetch(...args);
    } catch (fetchError) {
      diagnosticLog('ERROR', 'fetch', `Сетевой запрос отклонён: ${method} ${safeUrl}`, fetchError);
      throw fetchError;
    }
  };

  const warn = console.warn.bind(console);
  const error = console.error.bind(console);
  console.warn = (...args: unknown[]) => {
    diagnosticLog('WARN', 'console', args.map(describe).join(' '));
    warn(...args);
  };
  console.error = (...args: unknown[]) => {
    diagnosticLog('ERROR', 'console', args.map(describe).join(' '));
    error(...args);
  };
}

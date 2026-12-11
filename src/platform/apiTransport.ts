const viteEnv = (import.meta as ImportMeta & {
  env?: Record<string, string | undefined>;
}).env;

function normalizeApiBaseUrl(rawValue: string): string {
  const raw = rawValue.trim();
  if (!raw) return '';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('VITE_API_BASE_URL должен содержать абсолютный URL API.');
  }
  const isLocalHttp = parsed.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (
    (!['http:', 'https:'].includes(parsed.protocol))
    || (parsed.protocol === 'http:' && !isLocalHttp)
    || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash
  ) {
    throw new Error('VITE_API_BASE_URL должен быть HTTPS-адресом API без пути и учётных данных (HTTP разрешён только для localhost).');
  }
  return parsed.origin;
}

function configuredApiBaseUrl(): string {
  return normalizeApiBaseUrl(viteEnv?.VITE_API_BASE_URL || '');
}

/** Resolves API-relative paths for web, Android and Windows builds. */
export function resolveApiRequest(
  input: RequestInfo | URL,
  apiBaseUrl?: string,
): RequestInfo | URL {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return input;
  const baseUrl = apiBaseUrl === undefined
    ? configuredApiBaseUrl()
    : normalizeApiBaseUrl(apiBaseUrl);
  return baseUrl ? new URL(input, baseUrl) : input;
}

export function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(resolveApiRequest(input), init);
}

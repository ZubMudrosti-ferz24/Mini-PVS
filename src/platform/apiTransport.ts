const viteEnv = (import.meta as ImportMeta & {
  env?: Record<string, string | undefined>;
}).env;

function configuredApiBaseUrl(): string {
  const raw = (viteEnv?.VITE_API_BASE_URL || '').trim();
  if (!raw) return '';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('VITE_API_BASE_URL должен содержать абсолютный URL API.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('VITE_API_BASE_URL должен использовать HTTP(S) без учётных данных.');
  }
  return parsed.toString().replace(/\/$/, '');
}

/** Resolves API-relative paths for web, Android and Windows builds. */
export function resolveApiRequest(input: RequestInfo | URL): RequestInfo | URL {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return input;
  const baseUrl = configuredApiBaseUrl();
  return baseUrl ? new URL(input, baseUrl) : input;
}

export function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(resolveApiRequest(input), init);
}

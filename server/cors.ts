const NATIVE_APP_ORIGINS = new Set([
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

function addOrigin(target: Set<string>, value: string | undefined): void {
  const candidate = (value || '').trim();
  if (!candidate) return;
  try {
    const parsed = new URL(candidate);
    if (['http:', 'https:'].includes(parsed.protocol)
      && !parsed.username && !parsed.password) {
      target.add(parsed.origin);
    }
  } catch {
    // Invalid origins are ignored; they never widen the allowlist.
  }
}

export function getAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const allowed = new Set(NATIVE_APP_ORIGINS);
  addOrigin(allowed, env.APP_URL);
  (env.CORS_ALLOWED_ORIGINS || '').split(',').forEach((origin) => addOrigin(allowed, origin));
  return allowed;
}

export function resolveAllowedCorsOrigin(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string> = getAllowedCorsOrigins(),
): string | null {
  if (!origin) return null;
  // Custom native schemes have opaque URL origins in Node; compare them exactly.
  if (allowedOrigins.has(origin)) return origin;
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)
      || parsed.origin !== origin || !allowedOrigins.has(parsed.origin)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

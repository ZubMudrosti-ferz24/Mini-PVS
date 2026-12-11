export interface GoogleUserIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

/** Validate a Google OAuth access token against Google's authenticated userinfo endpoint. */
export async function verifyGoogleAccessToken(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleUserIdentity> {
  if (typeof accessToken !== 'string' || accessToken.length < 20 || accessToken.length > 8192) {
    throw new Error('Некорректный токен Google.');
  }

  const response = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error('Google не подтвердил авторизацию. Выполните вход повторно.');
  }

  const payload = await response.json() as Partial<GoogleUserIdentity>;
  if (
    typeof payload.sub !== 'string' || !payload.sub
    || typeof payload.email !== 'string' || !payload.email
    || payload.email_verified !== true
  ) {
    throw new Error('Google вернул неполные данные или email не подтверждён.');
  }

  return {
    sub: payload.sub,
    email: payload.email.trim().toLowerCase(),
    email_verified: true,
    name: typeof payload.name === 'string' ? payload.name.slice(0, 100) : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture.slice(0, 2048) : undefined,
  };
}

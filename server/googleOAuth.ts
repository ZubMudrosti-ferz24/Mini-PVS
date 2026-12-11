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

export interface GoogleOAuthCodeExchange {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}

/** Exchange a loopback Desktop OAuth authorization code on the server, avoiding Google token-endpoint access from Windows networks. */
export async function exchangeGoogleOAuthCode(
  input: GoogleOAuthCodeExchange,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const { code, codeVerifier, redirectUri, clientId, clientSecret } = input;
  if (
    typeof code !== 'string' || code.length < 10 || code.length > 4096
    || typeof codeVerifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)
    || typeof redirectUri !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(redirectUri)
    || typeof clientId !== 'string' || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)
    || typeof clientSecret !== 'string' || clientSecret.length < 8 || clientSecret.length > 256
  ) {
    throw new Error('Некорректные параметры OAuth-обмена.');
  }

  const response = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = await response.json().catch(() => ({})) as {
    access_token?: string; error?: string; error_description?: string;
  };
  if (!response.ok) {
    throw new Error(payload.error_description || payload.error || 'Google отклонил обмен OAuth-кода.');
  }
  if (typeof payload.access_token !== 'string' || payload.access_token.length < 20 || payload.access_token.length > 8192) {
    throw new Error('Google не вернул корректный Access Token.');
  }
  return payload.access_token;
}


# Render deployment — Windows session API integration

## Current production state

The existing Render service is configured to deploy from `main`. Keep that setting unchanged while this integration branch is being validated. This branch is a candidate for staging only; do not point the production service at it until the checks below pass.

## Required environment configuration for the candidate

Keep the existing Gemini and Cloudflare environment variables. The following server-side values are required for device sessions and server-managed access:

- `FIREBASE_SERVICE_ACCOUNT`: Firebase Admin service-account JSON, entered as a single-line JSON value or base64-encoded JSON in Render Environment. Never commit it or expose it to the frontend.
- `APP_URL`: the exact public web origin for the deployed Mini-PVS frontend.
- `CORS_ALLOWED_ORIGINS`: optional comma-separated list of additional trusted web origins. Native Capacitor and Tauri origins are explicitly allowlisted by the server; do not use wildcard CORS.
- `OWNER_UID`: optional during the compatibility period. When configured, it must be the primary owner's Firebase Authentication UID, not an email address. Enter it directly in Render; do not send it in chat.

The Firebase Admin service account must belong to the same Firebase project used by Mini-PVS and have the required Authentication and Firestore permissions. Do not disable token verification or session checks if Admin initialization fails.

## Native API origin

Windows and Android builds use the public build-time variable `VITE_API_BASE_URL` to target the Render API origin, for example `https://mini-pvs.onrender.com`. It is not a secret. Web deployments continue to use same-origin API requests.

The server accepts only exact configured web origins plus the built-in Capacitor/Tauri origins. Preflight requests allow the Firebase `Authorization` header, JSON content type, and `X-MiniPVS-Session` header. CORS is not an authentication mechanism: Firebase ID-token verification and device-session validation remain mandatory.

## Validation before production

1. Keep the production Render branch on `main`.
2. If a separate Render staging service is available, point only that service at `integration/windows-session-api`.
3. Add the required Firebase Admin and CORS environment values to staging without copying secrets into GitHub.
4. Verify `GET /api/health`.
5. Verify that `POST /api/access/bootstrap` returns an access record for a valid test account and rejects missing/invalid tokens.
6. Verify that `POST /api/auth/session` creates a device session, `GET /api/auth/session` reads it, and revoked sessions are rejected.
7. Verify CORS preflight for the actual Tauri origin and reject an untrusted origin.
8. Test web login, normal analysis, Heavy Mode, streaming, audit logs, and the Windows desktop login flow.
9. Only after all checks pass, review the pull request and schedule a production deployment.

Do not change the production Render branch, deploy this candidate, or apply Firestore rules until the staging and regression checks pass.

## Heavy Mode and Cloudflare

This integration retains the existing `/api/heavy-mode` and `/api/heavy-mode-stream` endpoints and the existing LLM provider router. Cloudflare remains optional and subject to the chamber-level `allowExternalAi` setting. Preserve the current model-priority variables unless intentionally changing provider behavior.

Render Free may sleep while idle; the first request after inactivity can take longer. The client should continue showing its reconnecting state while the server wakes.

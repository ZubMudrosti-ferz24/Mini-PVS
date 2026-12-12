# Render deployment — session security and native clients

## Current production state

The existing Render production service is configured to deploy from `main`. Keep that branch unchanged while this pull request is under review. Do not switch production to a feature branch.

The session-aware backend is a candidate for a separate staging Render service. If staging is unavailable, keep the PR in Draft until a safe test environment can be used.

## Required server environment

Keep the existing Gemini and Cloudflare model/provider variables. Configure these values on the staging service:

- `FIREBASE_SERVICE_ACCOUNT` — Firebase Admin service-account JSON, entered as a single-line JSON value or base64-encoded JSON. It must belong to the same Firebase project used by Mini-PVS and have the required Firebase Authentication and Firestore permissions.
- `APP_URL` — exact public origin of the deployed web application, including scheme and host, with no path.
- `CORS_ALLOWED_ORIGINS` — optional comma-separated list of additional trusted web origins. Only exact origins are accepted.
- `OWNER_UID` — optional during the compatibility period. If set, this must be the primary owner's Firebase Authentication UID, not an email address.

Never commit Firebase service-account JSON, private keys, OAuth client secrets, tokens, or other credentials. Enter secrets directly in Render Environment.

The session endpoints and server-managed access operations require Firebase Admin. Do not disable token verification or device-session checks to work around a missing or invalid service account.

## Native client API configuration

Windows and Android builds use the public build-time variable `VITE_API_BASE_URL` to target the Render API origin, for example `https://mini-pvs.onrender.com`. This is not a secret. Set it in the relevant GitHub Actions build environment; it is not required by the Render server process.

Web builds continue to use same-origin `/api` requests.

The API accepts the exact configured web origins and the built-in Capacitor/Tauri local origins. Preflight requests allow `Authorization`, `Content-Type`, and `X-MiniPVS-Session`. Wildcard CORS is not permitted. CORS is not authentication: protected API routes still verify Firebase ID tokens, permissions, and active device sessions.

## Staging validation sequence

1. Keep the production Render branch set to `main`.
2. Create or use a separate staging Render service and set only that service to `feature/session-security`.
3. Add the Firebase Admin and CORS environment values to staging. Do not copy secrets into GitHub or chat.
4. Verify `GET /api/health`.
5. Verify `POST /api/access/bootstrap` using a valid test account; verify that missing and invalid ID tokens are rejected.
6. Verify `POST /api/auth/session` creates a device session and `GET /api/auth/session` returns it.
7. Verify that a revoked session is rejected and that an untrusted Origin fails CORS.
8. Test web login, access requests, normal analysis, Heavy Mode, streaming, audit logs, and Firestore reads/writes.
9. Test the Windows client after Google OAuth, including bootstrap, device-session creation, app restart/session restoration, logout, and offline read-only behavior.
10. Only after all checks pass should the PR be reviewed for production integration.

Do not change the production Render branch, deploy this branch to production, or apply Firestore rules until staging and regression checks pass.

## Heavy Mode and Cloudflare

The session-aware server retains `/api/heavy-mode` and `/api/heavy-mode-stream` and the existing LLM provider router. Cloudflare remains optional and is eligible only when the chamber-level `allowExternalAi` setting permits it. Preserve the current model-priority variables unless provider behavior is intentionally being changed.

Render Free may sleep while idle. The first request after inactivity can take longer; the client should show a reconnecting state rather than a blank screen.


## Legal reading and citation verification

The legal-analysis pipeline supports the following optional environment variables:

```env
LEGAL_READING_MODE=balanced   # economy / balanced / max
LEGAL_CONTEXT_MAX_CHARS=      # optional exact limit: 15000..400000
LEGAL_PLANNER=1               # 0 disables article planning
LEGAL_AUTO_REPAIR=1           # 0 disables the single citation-repair pass
```

When the full legislation corpus fits the configured budget, the complete corpus is sent. Otherwise, the retriever selects relevant provisions and includes a table of contents. The planner may suggest additional provisions from that table of contents; deterministic retrieval and citation checks remain authoritative.

The server verifies cited article numbers, parts, points, and verbatim quotations against the legal text actually supplied to the model. If a citation is invalid, one bounded repair attempt may run. If a request cannot be safely compacted to fit a provider input limit, the repair attempt is skipped rather than truncating the original answer.

The default main-model priority is Gemini 3.8 Flash, then Cloudflare, then Gemini 3.5 Flash Lite. External-provider eligibility remains controlled by the chamber-level `allowExternalAi` setting.

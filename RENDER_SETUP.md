# Render setup: Heavy mode and Cloudflare Workers AI

This change is deployed from the `feature/heavy-mode-cloudflare` branch. Keep production on `main` until the pull request has been reviewed and merged.

## Required Render environment variables

Keep your existing Firebase and Gemini variables. Add or update:

```env
MODEL_MAIN=gemini-3.5-flash-lite
MODEL_FALLBACK=gemini-3.8-flash
MODEL_CHECK=gemini-3.8-flash

EXT1_NAME=Cloudflare Workers AI
EXT1_BASE_URL=https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1
EXT1_API_KEY=YOUR_CLOUDFLARE_WORKERS_AI_TOKEN
EXT1_MODEL=@cf/google/gemma-4-26b-a4b-it
EXT1_ROLE=both
EXT1_MAX_INPUT_TOKENS=100000

LLM_PRIORITY_MAIN=cloudflare,gemini-3.5-flash-lite,gemini-3.8-flash
LLM_PRIORITY_FALLBACK=gemini-3.8-flash,cloudflare,gemini-3.5-flash-lite
LLM_PRIORITY_CHECK=gemini-3.8-flash,cloudflare,gemini-3.5-flash-lite
```

Replace `YOUR_ACCOUNT_ID` with the Cloudflare account ID and use a Cloudflare API token permitted to run Workers AI. Do not put secrets in GitHub or the frontend.

The existing chamber-level `allowExternalAi` setting still controls whether Cloudflare and other external slots can be called. If it is disabled, the router uses Gemini only.

## Primary owner identity

Mini-PVS now supports a server-side `OWNER_UID` environment variable. Set it in Render Dashboard → service → Environment to the Firebase Authentication UID of the primary owner (not the email address).

Find the UID in Firebase Console → Authentication → Users → select the owner account → User UID. Do not send the UID or any credentials in chat; enter it directly in Render.

When `OWNER_UID` is configured, server-side owner checks use that UID and no longer grant primary-owner status based on the legacy email. Until it is configured, the compatibility fallback remains active so the existing deployment is not locked out. Configure the UID before removing the legacy fallback in a later migration.

## Firebase Admin SDK (required for production)

Set `FIREBASE_SERVICE_ACCOUNT` in Render Dashboard → service → Environment. Supply the service-account JSON as a single line or base64-encoded JSON. Do not commit the key to GitHub, place it in frontend variables, or send it in chat.

Production startup now fails closed if the variable is missing or cannot initialize Firebase Admin. Mini-PVS uses Admin SDK for device/session records, access administration, token revocation, server-side charter reads, audit logs, and other protected server operations. Local development may still use the compatibility auth path, but production must not.

After setting the variable, redeploy and verify that the service starts normally. If it fails at startup, inspect Render logs for the Firebase Admin initialization error and correct the environment variable; do not disable the production check.

## Heavy mode

The new `/api/heavy-mode` endpoint performs three sequential generations:
1. Prosecutor receives the case and the retrieved legal-act context.
2. Defense receives the same case and legal-act context, but does not receive the prosecutor's output.
3. Judge receives the case, legal-act context, both independent positions, and an optional external draft.

One user request is charged to the existing daily request limit. Usage and audit entries are recorded for each of the three model calls.

## Deployment

1. Review the feature branch and merge its pull request into `main` only after tests pass.
2. Add the environment variables above in Render Dashboard → service → Environment.
3. Trigger a deploy from `main`.
4. Verify `/api/health`, then test a normal analysis before testing Heavy mode.
5. Enable external AI for the intended chamber only if you want Cloudflare to be eligible.

Render Free may sleep while idle. The first request after inactivity can take longer.


## Native client foundation (Android / Windows)

The shared frontend now routes API requests through `src/platform/apiTransport.ts`. Web deployments keep same-origin `/api` requests. Native builds can set the Vite build-time variable `VITE_API_BASE_URL` to the HTTPS origin of the Render API (for example, `https://your-service.onrender.com`). This variable is public configuration, not a secret.

The API server allows only the configured web origin (`APP_URL`), optional comma-separated trusted web origins (`CORS_ALLOWED_ORIGINS`), and the exact Capacitor/Tauri local origins used by native shells. It does not enable wildcard origins or credentialed cookies. Native API requests must continue to send Firebase ID tokens and the Mini-PVS device-session header; CORS is not an authentication mechanism.

This is the shared networking foundation, not a claim that native packages are already built. Android and Windows still require platform shells, native Google sign-in, and secure native storage adapters before release.

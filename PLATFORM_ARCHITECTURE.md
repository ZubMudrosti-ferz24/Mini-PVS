# Mini-PVS Platform Architecture

## Goal

Web, Android, and Windows clients share one application core, one Firebase identity model, one server API, and one device/session security model. Platform-specific code is isolated behind small adapters; do not fork authorization logic per client.

## Layers

1. **Application UI** — React screens and workflows. UI components must not call Firebase Admin or access Firestore directly.
2. **Domain services** — chamber, legislation, archive, access-management, and AI workflows. These call the authenticated API client.
3. **Platform ports** — API transport, persistent key/value storage, network status, native sign-in, and lifecycle/splash integration.
4. **Backend** — Express API, Firebase Admin verification, Firestore authorization, device records, session versioning, revocation, and AI provider routing.

## Implemented foundations

- `src/platform/apiTransport.ts` resolves `/api/*` requests against optional `VITE_API_BASE_URL`. Web stays same-origin; packaged clients can point to the Render API.
- `server/cors.ts` provides an explicit origin allowlist. `APP_URL` and `CORS_ALLOWED_ORIGINS` add trusted web origins; known Capacitor and Tauri origins are exact-match entries. Wildcard CORS and credentialed cookies are not enabled.
- `src/platform/storage.ts` defines an asynchronous storage port. The current web adapter uses localStorage. Device ID and Mini-PVS session ID now use this port.
- `src/platform/nativeBridge.ts` defines the native shell contract. The shell must expose `window.__MINIPVS_NATIVE__` with Android/Windows platform identity, OS-backed secure storage methods, and a native Google sign-in method. The bridge is validated and registered before React loads.
- `src/platform/googleSignIn.ts` selects native Google sign-in in packaged clients and keeps the existing Firebase popup flow on Web. Native Google ID/access tokens are exchanged for a Firebase JS Auth credential; the native shell must use the official Google sign-in SDK and never expose client secrets.
- The device/session API remains shared. Firebase ID tokens are sent as bearer tokens and the Mini-PVS session ID is sent in `X-MiniPVS-Session`.
- The web offline cache remains IndexedDB-based and read-only when offline.
- Android startup initializes Capacitor secure storage before Firebase Auth, then initializes native network/foreground listeners before mounting React. API health is monitored separately from the Wi-Fi link: if the API is unreachable (including Wi-Fi without internet or a Render cold start), the app switches to cached read-only mode and automatically returns online after health checks succeed.

## Platform adapters still required before native release

### Android

- Capacitor 8 dependencies and Android shell configuration are now in the repository.
- `src/platform/nativeBridge.ts` connects the native Firebase Authentication plugin and Android Keystore-backed secure storage.
- Firebase JS Auth uses IndexedDB persistence in the Capacitor WebView. Native Google Sign-In is exchanged for a Firebase JS credential so the existing authenticated API client remains authoritative.
- `src/platform/nativeLifecycle.ts` forwards native network and foreground events into the shared application lifecycle.
- `.github/workflows/android-debug.yml` generates a clean Capacitor Android project in CI and uploads a debug APK when the Firebase Android config and HTTPS API origin are configured.
- A Firebase Android app with package `com.minipvs.portal`, Google provider enabled, SHA fingerprints, and the Actions secret/variable are required before the first APK build.
- Native Google Sign-In through Firebase Authentication; do not rely on browser popup login inside the native shell.
- Register a secure storage adapter backed by Android Keystore for device/session identifiers.
- Native network status and splash-screen lifecycle adapters.
- Verify IndexedDB persistence and 24-hour offline expiry in Android WebView.

### Windows

- Tauri shell around the same React/Vite build.
- Implement the `window.__MINIPVS_NATIVE__` bridge using system-browser Google OAuth/deep-link validation and Windows OS-protected storage.
- Google OAuth through the system browser and a validated deep-link return flow.
- Register secure storage backed by Windows Credential Manager / OS-protected storage.
- Native connectivity and startup/recovery integration.
- Use the same `VITE_API_BASE_URL` and server CORS policy.

## Security invariants

- Never store Firebase refresh tokens in Firestore or application-managed storage.
- Never put service-account credentials or AI provider keys in a client build.
- The server derives UID from a verified Firebase ID token; never trust a client-supplied UID for authorization.
- Every protected API call must carry the Firebase bearer token and the device session header.
- Device removal, access blocking, and global logout must revoke server-side sessions; clearing local storage alone is not sufficient.
- Offline access is a temporary read-only allowance, not proof that a remote account remains unblocked. Revalidate immediately after connectivity returns.
- CORS is browser transport policy, not authentication or authorization.

## Release sequence

1. Keep the current Web application as the reference implementation.
2. Complete and pass the shared API/session foundation tests.
3. Add Android shell and native Google sign-in + secure-storage adapters.
4. Run device-level tests for multi-device login, device removal, global logout, offline expiry, and cold-start recovery.
5. Add Windows Tauri shell and its OAuth/storage adapters.
6. Release only after platform-specific CI and security tests pass.

Native packages are not yet implemented by this foundation commit; this document separates completed shared infrastructure from the remaining platform work.

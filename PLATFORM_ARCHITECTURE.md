# Mini-PVS Platform Architecture

## Goal

Web, Android, and Windows clients share one application core, one Firebase identity model, one server API, and one device/session security model. Platform-specific code is isolated behind small adapters; authorization is never forked per client.

## Layers

1. **Application UI** — React screens and workflows. UI components do not access Firestore directly.
2. **Domain services** — chamber, legislation, archive, access-management, and AI workflows. These use the authenticated API client.
3. **Platform ports** — API transport, secure key/value storage, network status, native sign-in, and lifecycle/splash integration.
4. **Backend** — Express API, Firebase Admin verification, Firestore authorization, device records, session versioning, revocation, and AI provider routing.

## Implemented foundations

- `src/platform/apiTransport.ts` resolves `/api/*` requests against optional `VITE_API_BASE_URL`. Web stays same-origin; packaged clients use the HTTPS Render API origin.
- `server/cors.ts` provides an explicit origin allowlist. `APP_URL` and `CORS_ALLOWED_ORIGINS` add trusted web origins; Capacitor and Tauri origins are exact-match entries. Wildcard CORS and credentialed cookies are not enabled.
- `src/platform/storage.ts` defines an asynchronous storage port. Web uses localStorage; Android registers Android Keystore-backed secure storage before Firebase Auth and React initialize.
- `src/platform/nativeBridge.ts` connects Capacitor Android to native Firebase Authentication and `@aparajita/capacitor-secure-storage`. A dedicated `mini-pvs-secure_` namespace isolates Mini-PVS identifiers.
- `src/platform/googleSignIn.ts` uses native Google Sign-In on Android, exchanges the Google ID token for a Firebase JS Auth credential, and retains the existing Firebase popup flow on Web.
- Firebase JS Auth uses IndexedDB persistence inside the Capacitor WebView. Native and JS Firebase sessions are signed out together.
- `src/platform/nativeLifecycle.ts` forwards Android network and foreground events. API reachability is tracked separately from Wi-Fi connectivity; an unavailable API switches the app to cached read-only mode and a health monitor stops once the backend recovers.
- Offline snapshots remain IndexedDB-based and read-only. Their validity is based on the last successful access verification (24 hours), not the snapshot's save time.
- `.github/workflows/android-debug.yml` can generate a clean Capacitor Android project in CI and upload a debug APK after Firebase, API-origin, and persistent debug-signing configuration is supplied.

## Android: remaining before release

- Register Firebase Android app package `com.minipvs.portal`, enable Google Sign-In, register the persistent debug signing key's SHA-1/SHA-256 fingerprints, and provide the matching `google-services.json`.
- Configure the GitHub Actions secrets `GOOGLE_SERVICES_JSON_BASE64` and `ANDROID_DEBUG_KEYSTORE_BASE64`, plus repository variable `VITE_API_BASE_URL`.
- Generate the Android project with Capacitor, validate Firebase project/package/OAuth client identity, and build the debug APK.
- Test native Google Sign-In on a physical device, session persistence after force-close, device removal, access blocking, local/global logout, offline expiry, and Render cold-start recovery.
- Configure release signing outside the repository and create a signed AAB only after device tests pass. Add Play App Signing fingerprints before publishing.

## Windows: implementation in progress

- Tauri 2 desktop shell is scaffolded in `src-tauri/` and points to the shared Vite build.
- Windows installer targets are configured for NSIS (`.exe`) and MSI (`.msi`); the required Windows `icon.ico` is included.
- A Rust storage bridge uses the Windows-native `keyring` backend (Windows Credential Manager) for Mini-PVS device/session metadata. Keys are validated and values are size-limited.
- The shared platform storage port selects the Tauri secure-storage adapter before React starts.
- Firebase JS Auth is initialized with IndexedDB persistence in Tauri.
- Google OAuth uses the system browser, a loopback-only local callback, random state validation, and PKCE S256. The authorization code is exchanged with Google in the Rust process; only the returned Google access token is passed to Firebase JS Auth.
- The packaged Windows CI build is configured with the production API origin and the provided Google Desktop OAuth client ID.
- Windows CI now performs TypeScript checks, tests, and installer builds. A successful installer artifact is still pending.
- Remaining: confirm Windows compilation and installer generation; test Google OAuth against the configured Desktop client; install and test NSIS/MSI on a Windows machine; verify Firebase session persistence, device revocation, global logout, offline read-only mode, and cold-start recovery.
## Security invariants

- Never store Firebase refresh tokens in Firestore or custom application-managed token storage.
- Never put service-account credentials or AI provider keys in a client build.
- The server derives UID from a verified Firebase ID token; never trust a client-supplied UID for authorization.
- Every protected API call carries the Firebase bearer token and Mini-PVS session header.
- Device removal, access blocking, and global logout revoke server-side sessions; clearing local storage alone is insufficient.
- Offline access is temporary and read-only, not proof that a remote account remains unblocked. Revalidate immediately after connectivity returns.
- CORS is browser transport policy, not authentication or authorization.

## Release sequence

1. Keep Web as the reference implementation.
2. Finish the shared API/session security foundation.
3. Generate Android project and debug APK after Firebase/API configuration is supplied.
4. Complete physical-device security, offline, and recovery tests.
5. Complete Windows OAuth configuration and validate the Tauri adapter, system-browser sign-in, and installers on Windows.
6. Release only after platform-specific CI and security tests pass.

Android integration and its build workflow are present, but the Android project is generated on demand and no APK has been built yet. Windows remains planned.

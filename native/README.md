# Native application shells

This folder contains implementation notes for the future Android and Windows packages.

## Android (Capacitor)

The repository root contains `capacitor.config.json` with the application ID, output directory, HTTPS scheme, and native splash-screen defaults. The current React/Vite build is the shared web layer.

Before generating the Android project:

1. Add and pin compatible Capacitor core, CLI, Android, App, Network, and Splash Screen packages.
2. Generate the Android project with Capacitor and commit the native project files.
3. Implement `window.__MINIPVS_NATIVE__` before the web app entrypoint executes:
   - `platform: "android"`
   - `secureStorage.getItem/setItem/removeItem` backed by Android Keystore-protected encrypted storage
   - `auth.signInWithGoogle()` backed by the official Google Identity / Firebase Authentication flow, returning Google ID and access tokens
4. Configure the Vite build with `VITE_API_BASE_URL` pointing at the HTTPS API origin.
5. Verify CORS, Android network security, app signing, and deep links before release.

Do not store service-account credentials, API provider keys, or raw Google client secrets in the Android package. Do not implement the secure-storage bridge using plain preferences or WebView localStorage.

## Windows (Tauri)

Use the same `dist` web build and API transport. Implement the same bridge contract using Windows-protected credential storage and system-browser OAuth with a validated deep-link callback. Keep secrets out of the frontend bundle.

## Current status

The Capacitor configuration and shared TypeScript bridge contract are present. The Android Gradle project, Tauri project, native plugins, app signing, and store packages have not yet been generated.

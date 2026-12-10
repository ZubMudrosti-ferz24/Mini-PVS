# Mini-PVS native applications

The Web, Android, and future Windows clients share the React application, Firebase project, API, and device-session model. Native packages must not introduce a separate authorization path.

## Android: current implementation

The Android client uses Capacitor 8. The repository now includes:

- Capacitor Core / Android / CLI and native App, Network, and Splash Screen plugins.
- Native Firebase Authentication Google provider.
- Android Keystore-backed secure storage through `@aparajita/capacitor-secure-storage`.
- Shared bridge initialization before React and Firebase modules load.
- Firebase JS Auth persistence through IndexedDB inside the Capacitor WebView.
- Native Google Sign-In followed by `signInWithCredential` to establish the same Firebase JS user used by the existing API client.
- Native sign-out paired with Firebase JS sign-out.
- Native connectivity and foreground events; offline startup opens the cached read-only experience.
- A manual GitHub Actions workflow that can produce a debug APK artifact after the Firebase/API build configuration is supplied.

### One-time Firebase configuration

1. In Firebase Console, register an Android app with package name `com.minipvs.portal`.
2. Enable Google as an Authentication provider.
3. Add the SHA-1 and SHA-256 fingerprints for the debug signing certificate to the Android app in Firebase. When publishing to Google Play, add the Play App Signing fingerprints too.
4. Download the Android `google-services.json` for package `com.minipvs.portal`.
5. Base64-encode that file and save it as the GitHub Actions repository secret `GOOGLE_SERVICES_JSON_BASE64`. Do not commit the file to Git.
6. Create one persistent debug signing key (or use the local Android debug keystore with alias `androiddebugkey` and password `android`), register its SHA-1/SHA-256 fingerprints in Firebase, base64-encode the keystore, and save it as the GitHub Actions secret `ANDROID_DEBUG_KEYSTORE_BASE64`. The workflow reuses this exact key so Google Sign-In does not break when a new runner starts. Get its fingerprint with `keytool -list -v -keystore debug.keystore -alias androiddebugkey -storepass android`.
7. Set the GitHub Actions repository variable `VITE_API_BASE_URL` to the HTTPS origin of the Render API, without a path (for example, `https://your-api.onrender.com`).

### Build locally

1. Run `npm install`.
2. Set `VITE_API_BASE_URL` to the HTTPS Render API origin in the build environment.
3. Run `npm run build`, then `npm run android:init` to generate the native project.
4. Copy the Firebase `google-services.json` into `android/app/google-services.json`.
5. Run `npm run android:prepare` to validate Firebase package identity, add the Google Services Gradle plugin, enable the native Google provider, and disable app backup for Keystore-bound session identifiers.
6. Open `android/` in Android Studio or run `cd android && ./gradlew assembleDebug`.

### Build a debug APK with GitHub Actions

Open GitHub → Actions → **Android debug build** → **Run workflow**. The workflow installs dependencies, runs TypeScript/tests, builds the web bundle, generates the Capacitor Android project, restores the stable debug signing key, configures Firebase, syncs native plugins, builds the debug APK, and uploads it as the `mini-pvs-android-debug` artifact.

The workflow intentionally stops if the Firebase file, stable debug keystore, or HTTPS API origin is missing. The preparation script also verifies the Firebase project, Android OAuth client, package ID, and OAuth Web Client ID against the existing web Firebase configuration. It never places Firebase Admin credentials or AI provider keys into the client.

## Android release checklist

- Confirm Google Sign-In works on a physical device using the configured SHA fingerprints.
- Test session persistence after force-close/relaunch.
- Test device removal, account blocking, local logout, and global logout.
- Test offline startup, 24-hour cache expiry, and automatic recovery after connectivity returns.
- Test Render cold start while the app remains on its native startup screen.
- Configure a release signing key outside the repository and produce a signed AAB only after debug-device tests pass.
- Verify Play App Signing fingerprints before release.

## Windows

Windows remains planned. It will use Tauri, the same API and React application, system-browser OAuth with a validated callback, and Windows-protected credential storage. Do not reuse Android plugins or ship WebView localStorage as a substitute for OS-protected storage.

## Security invariants

- No Firebase refresh tokens are written to Firestore or custom app storage.
- No service-account JSON or AI provider keys are bundled in the app.
- The server derives UID from a verified Firebase ID token.
- Every protected API request includes the Firebase bearer token and Mini-PVS session header.
- Offline mode is read-only and temporary; server-side revocation is enforced when connectivity returns.

# TrailMesh on phones

Status and evidence are in `docs/IMPLEMENTATION_STATUS.md`. Security is in
`docs/SECURITY_MODEL.md` §5a.

## How it works

The app is a [Tauri 2](https://v2.tauri.app) shell around the existing React UI, with the
Holochain conductor linked in as a library.

```
Android app process
├─ WebView: the same UI as the browser build (dist/)
│    src/mobile/            bridge to native code, recording → activity
│    src/holochain/         unchanged protocol; session and signing come from native code
├─ src-tauri/src/           two commands for the UI: network_session, sign_zome_call
├─ src-tauri/runtime/       conductor 0.7.2 in-process; installs the bundled hApp
└─ src-tauri/device/        Kotlin: keystore secret, GPS recording service
```

- `src-tauri/` is its own Cargo workspace with its own `Cargo.lock`. Nothing in it can change the
  zome builds, so the DNA hash is the one `npm run holochain:pack` prints.
- The conductor is pinned to the same version as the dev tooling. Update both together.
- The app contains the packed hApp. A new version of the app does not yet update the zomes of an
  installed hApp; see "Not done yet".
- The hApp has two networks: `trailmesh` and `sharing` (`docs/PRIVATE_SHARING.md`). Native code signs
  for each from its own fixed list of functions. An app installed before `sharing` was added does not
  open: save a backup in the old version, uninstall it, install the new one, then restore. That
  creates a new identity.

## Build and test (Android)

You need JDK 21, the Android SDK (platform 36, build-tools 36.0.0), NDK 28.2, and the usual
prerequisites in `docs/DEVELOPMENT_SETUP.md`.

```bash
export ANDROID_HOME=/path/to/android-sdk NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358
export PATH="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"   # macOS: darwin-x86_64
rustup target add aarch64-linux-android x86_64-linux-android
npm run holochain:build && npm run holochain:pack     # the hApp is built into the app
npm run android:build -- --target aarch64             # an installable test APK for phones
npm run android:build -- --target x86_64              # for the emulator
npm run android:test -- path/to/app.apk               # erases TrailMesh from the device first
(cd src-tauri && cargo test -p trailmesh_runtime)     # the conductor part, on your computer
```

Format with `cargo fmt -p trailmesh_runtime -p trailmesh_app -p tauri-plugin-trailmesh-device`. Never use
`cargo fmt --all` here either: it follows the path into `trailmesh_integrity` and changes the DNA hash.

APKs are written to `src-tauri/gen/android/app/build/outputs/apk/`. CI
(`.github/workflows/trailmesh-android.yml`) runs all of this and keeps the phone APK as
`trailmesh-android-test-build`.

These are debug builds: any computer the phone trusts over USB can inspect them. Do not publish
them.

## Connecting phones to each other

Phones find each other through a bootstrap server and connect through a relay. TrailMesh has
neither yet, so by default the app starts Holochain with no servers and stays on its own; Settings
says so. Holochain's own defaults are public test servers, which the app never uses.

To build an app that does connect, set all three when building:

| Variable | Meaning |
|---|---|
| `TRAILMESH_BOOTSTRAP_URL`, `TRAILMESH_RELAY_URL` | `https://` only, except `127.0.0.1` and `10.0.2.2` (the computer running an emulator) |
| `TRAILMESH_NETWORK_SEED` | Apps with different seeds are on different networks |

An installed app keeps the seed it was first started with.

## Recording

The Record button exists only in the installed app. A foreground service reads the phone's GPS once
a second, with a permanent notification, so it continues with the screen off or another app open. It
does not use Google Play services and does not ask for background location access.

Points go straight to a file only the app can read. If the app or phone stops, the recording comes
back as paused. It is deleted when it has been saved to the vault or when the user deletes it. Saving
uses the same dialog, privacy-zone masking and "private by default" rule as a file import.

## iPhone

The same code is meant to serve iPhone, but no iPhone app has been built. What is known:

- iOS does not let apps compile code while running, so zomes must be interpreted. The
  `wasm-interpreter` feature of `src-tauri/runtime` does that.
- Still needed: Swift versions of `src-tauri/device` (Keychain secret, Core Location recording), a
  Mac with Xcode to build, and a paid Apple Developer account to install it on other people's phones.

## Not done yet

- Servers for discovery and relay, chosen and run by the project owner.
- Signing keys and a store listing. The app id `io.github.conortttttt.trailmesh` cannot change after
  the first store release.
- A faster first launch. The phone compiles the zomes once, which took over a minute on the CI emulator.
- Updating an installed hApp's coordinator zomes when the app updates.
- Syncing in the background. Holochain runs while the app is open or recording; otherwise Android may
  stop it at any time.
- Moving an identity to a new phone. Losing the phone loses the identity.

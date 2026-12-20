# Kotlin Multiplatform reference

The reference shares Kotlin source across JVM, JavaScript, WebAssembly, desktop, and mobile builds. Select the Gradle
starter with `workbench init --language kotlin --build-system gradle`. The starter includes the portable JVM,
JavaScript, and WebAssembly targets. The example in this repository includes desktop and mobile targets.

## Native build and run

The checks compile shared sources for the JVM, JavaScript, and WebAssembly. The JavaScript and Wasm Web targets both
run in Node.js and Chromium. The WASI command uses Node.js's WASI runtime. Gradle uses a dedicated home and an
offline repository prepared from checksummed inputs. The Gradle distribution and compiler dependencies have
separate pins.

## Starter checks

The Gradle files own target definitions and dependency verification. Select the `test` role for the JVM, Node.js, and
WASI checks, or `browser` for the Chromium checks. Use the `target-package` role to list the checks for individual
portable packages.

## Desktop and iOS

Run `workbench tools install`, `workbench prepare`, and `workbench check` to check the reference.

`workbench check --role release` packages the targets enabled by the Gradle build. Use
`workbench check --role target-package --list` to find the exact check name for one portable output. In the Workbench repository,
select the reference package with `workbench artifact build kotlin-multiplatform --kind release`. The archive
verifier runs the JVM launcher, JavaScript, WebAssembly, and available native host executable from another directory.
The reference prepares the signed Kotlin/Native compiler on Linux x64 and macOS ARM64.
Linux x64 builds executables for Linux x64, Linux ARM64, and Windows x64. The macOS host builds the ARM64 executable and
the iOS device framework with its selected Xcode. The iOS Simulator check requires an installed simulator runtime.

## Android

The Android application uses the same word-count implementation in a separate Gradle build. Select an Android SDK with
the platform and build-tools versions listed in that order in `android-app/sdk.json` through `ANDROID_HOME`. Start an Android emulator and set `ANDROID_SERIAL` when
several emulators are connected. From the Workbench repository root, run the acquisition and emulator checks.

```sh
reference=examples/languages/kotlin/gradle
workbench tools install --path "$reference"
workbench check --path "$reference" --check "Prepare Kotlin Android SDK inputs"
workbench check --path "$reference" --check "Kotlin Android APK on an emulator"
```

The emulator check assembles, installs, and launches the debug APK. The APK is under
`android-build/outputs/apk/debug` in the build directory reported by Workbench.

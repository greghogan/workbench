# Kotlin Multiplatform reference

The reference shares Kotlin source across JVM, JavaScript, WebAssembly, desktop, and mobile builds. Select the Gradle
starter with `workbench init --language kotlin --build-system gradle`. The starter includes the portable JVM and Node.js
targets. The example in this repository includes the additional targets.

## Native build and run

The checks compile shared sources for the JVM, JavaScript, and WebAssembly. The JavaScript and Wasm Web targets both
run in Node.js and Chromium. The WASI command uses Node.js's WASI runtime. Gradle uses a dedicated home and an
offline repository prepared from checksummed inputs. The Gradle distribution and compiler dependencies have
separate pins.

## Desktop and iOS

Run `workbench tools install`, `workbench prepare`, and `workbench check` to check the reference.

`workbench check --role release` packages the Wasm modules and their launchers. Run each packaged `.mjs` launcher
with Node.js from any directory. The reference prepares the signed Kotlin/Native compiler on Linux x64 and macOS ARM64.
Linux x64 builds executables for Linux x64, Linux ARM64, and Windows x64. The macOS host builds the ARM64 executable and
the iOS device framework with its selected Xcode. The iOS Simulator check requires an installed simulator runtime.

## Android

The Android application uses the same word-count implementation in a separate Gradle build. Select an Android SDK with
platform 36 and build tools 36.0.0 through `ANDROID_HOME`. From the Workbench repository root, prepare its verified
dependencies and assemble the debug APK with the pinned JDK and Gradle.

```sh
reference=examples/languages/kotlin/gradle
launcher="$PWD/bin/workbench.mjs"
node "$launcher" shell --path "$reference" -- node "$launcher" kotlin-gradle-exec android-prepare
node "$launcher" shell --path "$reference" -- node "$launcher" kotlin-gradle-exec android-package
```

The APK is under `android-build/outputs/apk/debug` in the build directory reported by Workbench. To check the app, start
an Android emulator and use the same shell to run `android-app/check-emulator.mjs` with Node.js. Set `ANDROID_SERIAL`
when multiple emulators are connected.

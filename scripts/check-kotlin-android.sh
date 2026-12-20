#!/usr/bin/env bash
set -euo pipefail

reports=${1:?Select a diagnostic report directory}
[[ ${DISPOSABLE_RUNNER:-} == 1 && -c /dev/kvm ]] || {
  echo "Kotlin Android diagnostics require a disposable Linux x64 runner with KVM." >&2
  exit 1
}

sdk=${ANDROID_HOME:?Select an Android SDK with ANDROID_HOME}
sdkmanager=$(find "$sdk/cmdline-tools" -path '*/bin/sdkmanager' | sort | tail -1)
[[ -x "$sdkmanager" ]] || { echo "The selected SDK requires Android command-line tools." >&2; exit 1; }
avdmanager="$(dirname "$sdkmanager")/avdmanager"
image='system-images;android-35;google_apis;x86_64'
export ANDROID_AVD_HOME
ANDROID_AVD_HOME=$(mktemp -d "${RUNNER_TEMP:?Select a runner scratch directory}/kotlin-avd.XXXXXXXX")
export ANDROID_SERIAL=emulator-5554
mkdir -p "$ANDROID_AVD_HOME"
sudo chown "$(id -u)" /dev/kvm
"$sdkmanager" --install platform-tools 'platforms;android-36' 'build-tools;36.0.0' emulator "$image"
printf 'no\n' | "$avdmanager" create avd --name workbench-kotlin --package "$image"
adb="$sdk/platform-tools/adb"
"$sdk/emulator/emulator" -avd workbench-kotlin -port 5554 -no-window -no-audio -no-boot-anim \
  -gpu swiftshader -memory 2048 -cores 2 -no-snapshot >"$reports/android-emulator.log" 2>&1 &
emulator=$!
trap '"$adb" -s "$ANDROID_SERIAL" emu kill || kill "$emulator" || true; wait "$emulator" || true' EXIT

date +%s >"$reports/setup-finish"
reference=examples/languages/kotlin/gradle
launcher="$PWD/bin/workbench.mjs"
node "$launcher" project add .
node "$launcher" tools install --path "$reference"
node "$launcher" check --path "$reference" --check "Prepare Kotlin Android SDK inputs"
timeout 180 bash -c 'until test "$("$1" -s "$ANDROID_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1; do sleep 2; done' workbench "$adb"
node "$launcher" check --path "$reference" --check "Kotlin Android APK on an emulator"

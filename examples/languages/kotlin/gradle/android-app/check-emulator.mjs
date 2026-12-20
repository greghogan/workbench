import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const build = process.env.WORKBENCH_BUILD_DIR;
if (!sdk || !build) throw new Error("Select the Android SDK and run the check through Workbench");

const adb = join(sdk, "platform-tools/adb");
const command = (args, timeout = 15_000) =>
  execFileSync(adb, args, { encoding: "utf8", timeout, maxBuffer: 1024 * 1024 });
const emulators = [...command(["devices"]).matchAll(/^(emulator-\d+)\s+device\s*$/gm)].map((entry) => entry[1]);
const serial = process.env.ANDROID_SERIAL ?? (emulators.length === 1 ? emulators[0] : undefined);
if (!serial || !emulators.includes(serial)) throw new Error("Select a running Android emulator with ANDROID_SERIAL");
const device = (args, timeout) => command(["-s", serial, ...args], timeout);
const app = "org.example.workbench.kotlin";
const apk = join(build, "android-build/outputs/apk/debug/workbench-kotlin-android-debug.apk");

device(["install", "-r", apk], 60_000);
device(["shell", "am", "force-stop", app]);
const started = device(["shell", "am", "start", "-W", "-n", `${app}/.MainActivity`]);
assert.match(started, /Status: ok/);

// Query the test app's process so earlier emulator logs cannot make this run pass.
const deadline = Date.now() + 15_000;
while (Date.now() < deadline) {
  const pid = device(["shell", "pidof", app]).trim();
  if (/^\d+$/.test(pid)) {
    const output = device(["logcat", "-d", "--pid=" + pid, "-s", "WorkbenchKotlin:I"]);
    if (output.includes("Word count: 3")) {
      console.log("Verified the Kotlin APK on Android Emulator.");
      process.exit(0);
    }
  }
  await delay(250);
}
throw new Error("The Kotlin APK did not report the expected word count");

import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const build = process.env.WORKBENCH_BUILD_DIR;
const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT;
if (!sdk || !build || !distribution) throw new Error("Select the Android SDK and run the check through Workbench");

const adb = join(sdk, "platform-tools/adb");
const app = "org.example.workbench.kotlin";
const apk = join(build, "android-build/outputs/apk/debug/workbench-kotlin-android-debug.apk");
const { withManagedProcesses } = await import(pathToFileURL(join(distribution, "scripts/managed-process.mjs")).href);

await withManagedProcesses(async ({ run, defer }) => {
  const command = (args, timeout = 15_000, cleanup = false) =>
    run(adb, args, { capture: true, limit: 1024 * 1024, timeout, cleanup });
  const emulators = [...(await command(["devices"])).matchAll(/^(emulator-\d+)\s+device\s*$/gm)].map((entry) => entry[1]);
  const serial = process.env.ANDROID_SERIAL ?? (emulators.length === 1 ? emulators[0] : undefined);
  if (!serial || !emulators.includes(serial)) throw new Error("Select a running Android emulator with ANDROID_SERIAL");
  const device = (args, timeout, cleanup) => command(["-s", serial, ...args], timeout, cleanup);
  await device(["install", "-r", apk], 60_000);
  await device(["shell", "am", "force-stop", app]);
  defer(() => device(["shell", "am", "force-stop", app], 15_000, true), "shutdown");
  assert.match(await device(["shell", "am", "start", "-W", "-n", `${app}/.MainActivity`]), /Status: ok/);

  // Query the test app's process so earlier emulator logs cannot make this run pass.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const output = await device(["shell", `pidof ${app} || true`]);
    if (/^\d+$/.test(output)) {
      const logs = await device(["logcat", "-d", "--pid=" + output, "-s", "WorkbenchKotlin:I"]);
      if (logs.includes("Word count: 3")) {
        console.log("Verified the Kotlin APK on Android Emulator.");
        return;
      }
    }
    await delay(250);
  }
  throw new Error("The Kotlin APK did not report the expected word count");
});

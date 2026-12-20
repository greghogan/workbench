import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [deviceFramework, simulatorFramework] = process.argv.slice(2);
if (process.platform !== "darwin" || process.arch !== "arm64" || !deviceFramework || !simulatorFramework)
  throw new Error("The iOS check needs Xcode on macOS ARM64 and both Kotlin framework outputs");

const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT;
if (!distribution) throw new Error("Run the iOS check through Workbench");
const { withManagedProcesses } = await import(pathToFileURL(join(distribution, "scripts/managed-process.mjs")).href);

await withManagedProcesses(async ({ run: execute, defer }) => {
  const run = (args, timeout = 30_000, cleanup = false) =>
    execute("xcrun", args, { capture: true, limit: 1024 * 1024, timeout, cleanup });
  const deviceBinary = join(deviceFramework, "WorkbenchWords.framework/WorkbenchWords");
  await run(["lipo", deviceBinary, "-verify_arch", "arm64"]);
  assert.match(await run(["vtool", "-show-build", deviceBinary]), /platform\s+IOS\b/);

  const { runtimes, devices } = JSON.parse(await run(["simctl", "list", "-j"]));
  const runtime = runtimes.filter(({ identifier, isAvailable }) => isAvailable && identifier.includes(".iOS-")).at(-1);
  const device = devices[runtime?.identifier]?.find(({ deviceTypeIdentifier }) =>
    deviceTypeIdentifier.includes("iPhone"),
  );
  if (!device) throw new Error("Install an iOS Simulator runtime and iPhone device type in the selected Xcode");

  const temporary = mkdtempSync(join(tmpdir(), "workbench-kotlin-ios-"));
  defer(() => rmSync(temporary, { recursive: true, force: true }));
  const app = join(temporary, "WorkbenchCount.app");
  mkdirSync(app);
  cpSync("ios/Info.plist", join(app, "Info.plist"));
  await run([
    "--sdk",
    "iphonesimulator",
    "swiftc",
    "-parse-as-library",
    "-target",
    "arm64-apple-ios15.0-simulator",
    "-F",
    simulatorFramework,
    "-framework",
    "WorkbenchWords",
    "ios/App.swift",
    "-o",
    join(app, "WorkbenchCount"),
  ]);
  const frameworks = join(app, "Frameworks");
  mkdirSync(frameworks);
  const framework = join(frameworks, "WorkbenchWords.framework");
  cpSync(join(simulatorFramework, "WorkbenchWords.framework"), framework, { recursive: true, verbatimSymlinks: true });
  await run(["install_name_tool", "-add_rpath", "@executable_path/Frameworks", join(app, "WorkbenchCount")]);
  await run(["codesign", "--force", "--sign", "-", framework]);
  await run(["codesign", "--force", "--sign", "-", app]);
  const simulator = await run(["simctl", "create", "Workbench Kotlin", device.deviceTypeIdentifier, runtime.identifier]);
  defer(() => run(["simctl", "delete", simulator], 60_000, true), "shutdown");
  console.log(`Booting iOS Simulator (${runtime.identifier}).`);
  await run(["simctl", "boot", simulator]);
  await run(["simctl", "bootstatus", simulator, "-b"], 240_000);
  const bundle = "org.example.workbench.kotlincount";
  const dataContainer = () => run(["simctl", "get_app_container", simulator, bundle, "data"], 15_000);
  console.log("Installing the Kotlin application in iOS Simulator.");
  try {
    await run(["simctl", "install", simulator, app], 120_000);
  } catch (error) {
    if (error.code !== "ETIMEDOUT") throw error;
    try {
      await dataContainer();
    } catch {
      console.log("Retrying app installation after Simulator did not respond.");
      await run(["simctl", "install", simulator, app], 90_000);
    }
  }
  const result = join(await dataContainer(), "tmp", "workbench-result.txt");
  await run(["simctl", "launch", simulator, bundle], 60_000);
  // The simulator owns the application process. Wait for its atomic result instead of attaching its console.
  const deadline = Date.now() + 30_000;
  while (!existsSync(result) && Date.now() < deadline) await delay(250);
  if (!existsSync(result)) throw new Error("The launched iOS application did not report its Kotlin result");
  assert.equal(readFileSync(result, "utf8").trim(), "3");
  console.log("Verified the Kotlin device framework and ran the iOS application in Simulator.");
});

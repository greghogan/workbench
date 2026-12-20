import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [deviceFramework, simulatorFramework] = process.argv.slice(2);
if (process.platform !== "darwin" || process.arch !== "arm64" || !deviceFramework || !simulatorFramework)
  throw new Error("The iOS check needs Xcode on macOS ARM64 and both Kotlin framework outputs");

function run(args, timeout = 30_000) {
  return execFileSync("xcrun", args, { encoding: "utf8", timeout, maxBuffer: 1024 * 1024 }).trim();
}

const deviceBinary = join(deviceFramework, "WorkbenchWords.framework/WorkbenchWords");
run(["lipo", deviceBinary, "-verify_arch", "arm64"]);
assert.match(run(["vtool", "-show-build", deviceBinary]), /platform\s+IOS\b/);

const { runtimes, devices } = JSON.parse(run(["simctl", "list", "-j"]));
const runtime = runtimes.filter(({ identifier, isAvailable }) => isAvailable && identifier.includes(".iOS-")).at(-1);
const device = devices[runtime?.identifier]?.find(({ deviceTypeIdentifier }) =>
  deviceTypeIdentifier.includes("iPhone"),
);
if (!device) throw new Error("Install an iOS Simulator runtime and iPhone device type in the selected Xcode");

const temporary = mkdtempSync(join(tmpdir(), "workbench-kotlin-ios-"));
const app = join(temporary, "WorkbenchCount.app");
let simulator;
try {
  mkdirSync(app);
  cpSync("ios/Info.plist", join(app, "Info.plist"));
  run([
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
  run(["install_name_tool", "-add_rpath", "@executable_path/Frameworks", join(app, "WorkbenchCount")]);
  run(["codesign", "--force", "--sign", "-", framework]);
  run(["codesign", "--force", "--sign", "-", app]);
  simulator = run(["simctl", "create", "Workbench Kotlin", device.deviceTypeIdentifier, runtime.identifier]);
  console.log(`Booting iOS Simulator (${runtime.identifier}).`);
  run(["simctl", "boot", simulator]);
  run(["simctl", "bootstatus", simulator, "-b"], 240_000);
  console.log("Installing the Kotlin application in iOS Simulator.");
  try {
    run(["simctl", "install", simulator, app], 120_000);
  } catch (error) {
    if (error.code !== "ETIMEDOUT") throw error;
    try {
      run(["simctl", "get_app_container", simulator, "org.example.workbench.kotlincount"], 15_000);
    } catch {
      console.log("Retrying app installation after Simulator did not respond.");
      run(["simctl", "install", simulator, app], 90_000);
    }
  }
  const output = run(
    ["simctl", "launch", "--console", "--terminate-running-process", simulator, "org.example.workbench.kotlincount"],
    60_000,
  );
  assert.match(output, /^Kotlin iOS word count: 3$/m);
  console.log("Verified the Kotlin device framework and ran the iOS application in Simulator.");
} finally {
  try {
    if (simulator) run(["simctl", "delete", simulator], 60_000);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

import { processFailure } from "../../runtime/process-outcome.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { removeOwnedTree } from "../../runtime/owned-scratch.mjs";

const codesign = "/usr/bin/codesign";
const shell = "/bin/sh";
const xcrun = "/usr/bin/xcrun";
const appSandbox = "com.apple.security.app-sandbox";
const absolutePaths = "com.apple.security.temporary-exception.files.absolute-path";

function plistString(text: string): string {
  return "<string>" + text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</string>";
}

function dictionary(values: Record<string, string>): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    Object.entries(values)
      .map(([key, value]) => "<key>" + key + "</key>" + value)
      .join("") +
    "</dict></plist>\n"
  );
}

const plistPaths = (paths: readonly string[]) => "<array>" + [...new Set(paths)].map(plistString).join("") + "</array>";

/** The signed system shell passes the same App Sandbox permissions to the commands it starts. */
export function signCheckShell(parent: string, readOnly: readonly string[], writable: readonly string[]) {
  const name = "workbench-check-shell";
  const bundle = join(parent, "ScopedCheck.app");
  const contents = join(bundle, "Contents");
  const directory = join(contents, "MacOS");
  const executable = join(directory, name);
  const identifier = "org.workbench.scope." + randomUUID();
  const container = join(userInfo().homedir, "Library/Containers", identifier);
  if (lstatSync(container, { throwIfNoEntry: false })) throw new Error("The macOS scope container already exists");
  mkdirSync(directory, { recursive: true });
  copyFileSync(shell, executable);
  writeFileSync(
    join(contents, "Info.plist"),
    dictionary({
      CFBundleIdentifier: plistString(identifier),
      CFBundleName: plistString("Workbench Scoped Check"),
      CFBundleExecutable: plistString(name),
      CFBundlePackageType: plistString("APPL"),
    }),
  );
  const entitlements = join(parent, "scope.entitlements");
  writeFileSync(
    entitlements,
    dictionary({
      [appSandbox]: "<true/>",
      // A check must be able to execute tools it produces in its private writable outputs.
      "com.apple.security.files.user-selected.executable": "<true/>",
      "com.apple.security.network.client": "<true/>",
      "com.apple.security.network.server": "<true/>",
      [absolutePaths + ".read-only"]: plistPaths(readOnly),
      [absolutePaths + ".read-write"]: plistPaths(writable),
    }),
    { mode: 0o600 },
  );
  for (const args of [
    ["--force", "--sign", "-", "--entitlements", entitlements, bundle],
    ["--verify", "--strict", bundle],
  ]) {
    const result = spawnSync(codesign, args, { encoding: "utf8", timeout: 5000, maxBuffer: 8192 });
    const failure = processFailure("Sign or verify macOS scoped check launcher", result, {
      stderr: result.stderr,
      limit: 2048,
    });
    if (failure) throw failure;
  }
  return {
    executable,
    release: () => {
      const info = lstatSync(container, { throwIfNoEntry: false });
      if (!info) return;
      if (!info.isDirectory() || info.uid !== process.getuid?.())
        throw new Error("The macOS scope container changed ownership");
      removeOwnedTree(container);
    },
  };
}

export const macosCheckTools = [shell, codesign] as const;

function macosDeveloperPath(env: NodeJS.ProcessEnv, args: string[]) {
  const result = spawnSync(xcrun, args, { env, encoding: "utf8", timeout: 5000, maxBuffer: 8192 });
  if (result.status !== 0) return;
  const value = result.stdout.trim();
  return value && isAbsolute(value) ? realpathSync(value) : undefined;
}

export function macosSDK(env: NodeJS.ProcessEnv) {
  return macosDeveloperPath(env, ["--sdk", "macosx", "--show-sdk-path"]);
}

/** Standalone compilers bypass Apple's compiler driver. Honor an explicitly selected sysroot. */
export function selectMacosSDK(env: NodeJS.ProcessEnv) {
  if (process.platform === "darwin" && !env.SDKROOT) {
    const sdk = macosSDK(env);
    if (!sdk) throw new Error("Select an installed macOS SDK with xcode-select");
    env.SDKROOT = sdk;
  }
}

/** Resolve Apple tool shims before entering the App Sandbox, where xcrun cannot run. */
export function macosDeveloperTools(env: NodeJS.ProcessEnv) {
  const git = macosDeveloperPath(env, ["--find", "git"]);
  const clang = macosDeveloperPath(env, ["--find", "clang"]);
  const sdk = env.SDKROOT ?? macosSDK(env);
  const binaries = [...new Set([git, clang].flatMap((tool) => (tool ? [dirname(tool)] : [])))];
  const runtime = [...binaries.map(dirname), ...(sdk ? [sdk] : [])];
  const target = process.arch === "arm64" ? "AARCH64" : "X86_64";
  const linker = `CARGO_TARGET_${target}_APPLE_DARWIN_LINKER`;
  return {
    binaries,
    runtime,
    clang,
    environment: {
      ...(sdk && !env.SDKROOT ? { SDKROOT: sdk } : {}),
      ...(clang && !env[linker] ? { [linker]: clang } : {}),
    },
  };
}

import { ocamlUtilities } from "../toolchains/native/msys-sdk.mts";
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { win32 } from "node:path";

/** Git's file-opening API accepts NUL on Windows, unlike Node's \\.\nul device path. */
export const gitNullConfiguration = process.platform === "win32" ? "NUL" : "/dev/null";

interface GitProbe {
  probe: (executable: string, env: NodeJS.ProcessEnv) => { status: number | null; stdout: string };
  exists: (path: string) => boolean;
  canonical: (path: string) => string;
}
const gitProbe: GitProbe = {
  probe: (executable, env) => spawnSync(executable, ["--exec-path"], { env, encoding: "utf8", timeout: 10000 }),
  exists: existsSync,
  canonical: realpathSync,
};
/** Resolve wrapper and hook executables to the same installation, independently of caller overrides. */
export function windowsGitExecutable(actual: string, env: NodeJS.ProcessEnv, host: GitProbe = gitProbe): string {
  const source = { ...env };
  for (const key of Object.keys(source)) if (key.toUpperCase() === "GIT_EXEC_PATH") Reflect.deleteProperty(source, key);
  const result = host.probe(actual, source);
  const candidate =
    result.status === 0 && result.stdout.trim() ? win32.resolve(result.stdout.trim(), "../../bin/git.exe") : actual;
  return host.exists(candidate) ? host.canonical(candidate) : actual;
}

/** Git's launchers prepend their own runtime. Use that same runtime before and inside hooks. */
export function windowsGitDirectories(git: string, host: Pick<GitProbe, "exists" | "canonical"> = gitProbe): string[] {
  const bin = win32.dirname(git);
  if (win32.basename(win32.dirname(bin)).toLowerCase() === "usr") return [];
  const utilities = win32.resolve(bin, "../../usr/bin");
  return host.exists(win32.join(utilities, "bash.exe")) ? [bin, host.canonical(utilities)] : [];
}
/** opam's system-mingw lock needs GNU Make and the compiler from the same complete MSYS2 installation. */
export function windowsOcamlDirectories(search: readonly string[], exists: (path: string) => boolean = existsSync) {
  const utilities = search.find((dir) => exists(win32.join(dir, "pacman.exe")) && exists(win32.join(dir, "make.exe")));
  if (!utilities) return [];
  const compiler = win32.resolve(utilities, "../../mingw64/bin");
  if (!exists(win32.join(compiler, "gcc.exe"))) throw new Error(`Install the MSYS2 MinGW64 GCC under ${compiler}`);
  const missing = ocamlUtilities.filter((name) => !exists(win32.join(utilities, name + ".exe")));
  if (missing.length) throw new Error(`Incomplete MSYS2 runtime at ${utilities}: missing ${missing.join(", ")}`);
  return [compiler, utilities];
}

export function normalizeWindowsPaths(
  env: NodeJS.ProcessEnv,
  canonical: (path: string) => string = realpathSync,
  exists: (path: string) => boolean = existsSync,
): void {
  for (const name of [
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "SystemRoot",
    "WINDIR",
    "TMPDIR",
    "TMP",
    "TEMP",
  ]) {
    const path = env[name];
    if (path && win32.isAbsolute(path) && exists(path)) env[name] = canonical(path);
  }
}

/** Git Bash expands /dev/null before starting native children; the Windows null device is stable across both paths. */
export function normalizeWindowsGitConfiguration(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): void {
  for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM"]) {
    const path = env[name];
    if (
      path &&
      (/^nul$/i.test(path) ||
        path.toUpperCase() === String.raw`\\.\NUL` ||
        path === "/dev/null" ||
        (/^[A-Za-z]:[\\/].*[\\/]dev[\\/]null$/i.test(path) && !exists(path)))
    )
      env[name] = "NUL";
  }
}

import {
  environmentValue,
  platformEnvironmentNames,
  platformHostDirectories,
} from "../execution/environments/host-environment.js";
import { nativeHostRequirements } from "../toolchains/native/native-host-requirements.mjs";
import { delimiter, isAbsolute, join } from "node:path";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { execute, executeOwnedTool } from "../toolchains/tool-execution.js";
import { reportImageTool } from "./image-tool-progress.mjs";

function hostPackagePrefix(pkg: string, run: typeof execute, env: NodeJS.ProcessEnv): string {
  const prefix = run("brew", ["--prefix", pkg], { env, capture: true }).trim();
  if (!isAbsolute(prefix)) throw new Error(`Invalid host package prefix for ${pkg}`);
  return prefix;
}

/** Host SDK discovery is deliberate; shell compiler, linker, and package-manager overrides are not build inputs. */
export function runtimeBuildEnvironment(
  run: typeof execute,
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  languages: readonly string[] = ["ruby", "php"],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of platformEnvironmentNames) {
    const value = environmentValue(source, name, platform);
    if (value !== undefined) env[name] = value;
  }
  env.PATH = platformHostDirectories(env, platform).join(delimiter);
  if (platform === "darwin") {
    env.PKG_CONFIG_PATH = nativeHostRequirements(languages, platform)
      .pkgConfigPackages.map((pkg) => join(hostPackagePrefix(pkg, run, env), "lib/pkgconfig"))
      .join(delimiter);
  }
  return env;
}

interface RuntimeBuildCommands {
  query: typeof execute;
  run: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<unknown>;
}

export function runtimeBuildCommands(signal: AbortSignal): RuntimeBuildCommands {
  return {
    query: execute,
    run: (command, args, options) => executeOwnedTool(command, args, { ...options, signal }),
  };
}

export async function buildPerl(
  source: string,
  staging: string,
  destination: string,
  { query, run }: RuntimeBuildCommands,
): Promise<string> {
  if (process.platform === "win32") throw new Error("Windows Perl uses the Strawberry Perl portable distribution");
  const env = runtimeBuildEnvironment(query, process.env, process.platform, ["perl"]);
  const image = join(staging, "image");
  reportImageTool("perl", "configure");
  await run("sh", ["Configure", "-des", `-Dprefix=${destination}`], { cwd: source, env });
  reportImageTool("perl", "compile");
  await run("make", [`-j${String(cpuBudget())}`], { cwd: source, env });
  reportImageTool("perl", "install");
  await run("make", ["install.perl", `DESTDIR=${image}`], { cwd: source, env });
  reportImageTool("perl", "complete");
  return join(image, destination);
}

/** Retain the compiler inputs and Zef from Rakudo Star's signed source bundle. */
export function rakudoStarSource(path: string): boolean {
  return (
    /^(?:[^/]+\/)?src\/(?:(?:moarvm|nqp|rakudo)-[0-9][^/]*|rakudo-star-modules\/zef)(?:\/|$)/.test(path) &&
    !path.split("/").some((part) => part === ".git" || part === ".precomp")
  );
}

export async function buildRakudo(
  source: string,
  staging: string,
  _destination: string,
  { query, run }: RuntimeBuildCommands,
): Promise<string> {
  const env = runtimeBuildEnvironment(query, process.env, process.platform, ["raku"]);
  const prefix = join(staging, "image");
  const sources = join(source, "src");
  const releaseDirectories = readdirSync(sources, { withFileTypes: true });
  const components = ["moarvm", "nqp", "rakudo"].map((component) => {
    const versionedRelease = new RegExp(`^${component}-[0-9]`);
    const matches = releaseDirectories.filter((entry) => entry.isDirectory() && versionedRelease.test(entry.name));
    const [release, ...duplicates] = matches;
    if (!release || duplicates.length) throw new Error(`Expected one Rakudo Star source release for ${component}`);
    const directory = join(sources, release.name);
    const [entry, ...extra] = readdirSync(directory, { withFileTypes: true });
    if (!entry?.isDirectory() || extra.length || !existsSync(join(directory, entry.name, "Configure.pl")))
      throw new Error(`Invalid Rakudo Star source layout for ${component}`);
    return { component, cwd: join(directory, entry.name) };
  });
  for (const { component, cwd } of components) {
    const options = { cwd, env };
    const flags = [`--prefix=${prefix}`, "--relocatable"];
    if (component !== "moarvm") flags.push("--backend=moar");
    reportImageTool("rakudo", "configure");
    await run("perl", ["Configure.pl", ...flags], options);
    reportImageTool("rakudo", "compile");
    await run("make", [`-j${String(cpuBudget())}`], options);
    reportImageTool("rakudo", "install");
    await run("make", ["install"], options);
  }
  const home = join(staging, "zef-home");
  mkdirSync(home);
  await run(
    join(prefix, "bin/raku"),
    ["-Ilib", "bin/zef", "install", "--/update", "--/depends", "--/build-depends", "--/test-depends", "."],
    { cwd: join(sources, "rakudo-star-modules", "zef"), env: { ...env, HOME: home, TMPDIR: home } },
  );
  reportImageTool("rakudo", "complete");
  return prefix;
}

/** Upstream configure/make installs into a private image; only the completed image is activated. */
export async function buildRuby(
  source: string,
  staging: string,
  destination: string,
  { query, run }: RuntimeBuildCommands,
): Promise<string> {
  if (process.platform === "win32") throw new Error("Windows Ruby uses signed RubyInstaller binaries");
  const env = runtimeBuildEnvironment(query);
  const build = join(staging, "compile");
  const image = join(staging, "image");
  mkdirSync(build);
  reportImageTool("ruby", "configure");
  await run(
    join(source, "configure"),
    [
      `--prefix=${destination}`,
      "--disable-install-doc",
      "--disable-yjit",
      "--disable-zjit",
      "--with-ext=openssl,psych,+",
    ],
    { cwd: build, env },
  );
  reportImageTool("ruby", "compile");
  await run("make", [`-j${String(cpuBudget())}`], { cwd: build, env });
  reportImageTool("ruby", "install");
  await run("make", ["install", `DESTDIR=${image}`], { cwd: build, env });
  reportImageTool("ruby", "complete");
  return join(image, destination);
}

/** Compile PHP CLI with the extensions needed by Composer and the locked analysis/test tools. */
export async function buildPhp(
  source: string,
  staging: string,
  destination: string,
  { query, run }: RuntimeBuildCommands,
): Promise<string> {
  if (process.platform === "win32") throw new Error("Windows PHP uses native release ZIPs");
  const env = runtimeBuildEnvironment(query);
  const build = join(staging, "compile");
  const image = join(staging, "image");
  mkdirSync(build);
  reportImageTool("php", "configure");
  await run(
    join(source, "configure"),
    [
      `--prefix=${destination}`,
      "--disable-all",
      "--enable-cli",
      "--disable-cgi",
      "--disable-phpdbg",
      "--enable-tokenizer",
      "--enable-filter",
      "--enable-phar",
      "--enable-mbstring",
      "--enable-dom",
      "--enable-xml",
      "--enable-xmlwriter",
      "--enable-session",
      "--enable-ctype",
      "--enable-fileinfo",
      "--enable-simplexml",
      process.platform === "darwin" ? `--with-iconv=${hostPackagePrefix("libiconv", query, env)}` : "--with-iconv",
      "--disable-opcache-jit",
      "--with-openssl",
      "--with-zlib",
      "--with-libxml",
      "--with-curl",
    ],
    { cwd: build, env },
  );
  reportImageTool("php", "compile");
  await run("make", [`-j${String(cpuBudget())}`], { cwd: build, env });
  reportImageTool("php", "install");
  await run("make", ["install", `INSTALL_ROOT=${image}`], { cwd: build, env });
  reportImageTool("php", "complete");
  return join(image, destination);
}

import { join, delimiter } from "node:path";
import { checkHostPath } from "../../../src/core/execution/checks/check-environment.js";
import type { VerifiedWorkbenchPackage } from "../../../src/core/artifacts/package-verify.js";
// A file preload outside the checkout would be inaccessible to scoped checks.
const denyNetwork = `
import { Socket } from "node:net";
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const first = args[0];
  const address = Array.isArray(first) ? first[0] : first;
  // The local jobserver still uses a filesystem socket during an offline check.
  const path = typeof address === "string" ? address : address?.path;
  if (typeof path === "string" && path.startsWith("/")) return Reflect.apply(connect, this, args);
  throw new Error("Offline consumer attempted network access");
};
`;
export const offlineNodeOptions = "--import=data:text/javascript;base64," + Buffer.from(denyNetwork).toString("base64");

export interface ConsumerCache {
  tools: string;
  builds: string;
  preparedToolchain?: boolean;
}
/** Use a clean consumer context while reusing only the explicitly selected, verified tool/download cache. */
export function consumerEnvironment(
  installed: VerifiedWorkbenchPackage,
  cache: ConsumerCache,
  languages: readonly string[] = installed.languages,
): NodeJS.ProcessEnv {
  const env = { ...installed.environment };
  const budgets = Object.fromEntries(
    Object.entries(env).filter(([name]) =>
      ["WORKBENCH_CPUS", "WORKBENCH_CPU_BUDGET", "WORKBENCH_MAX_JOBS"].includes(name),
    ),
  );
  for (const name of Object.keys(env))
    if (
      /^(?:WORKBENCH_|GIT_|NODE_OPTIONS$|NODE_V8_COVERAGE$|MAKEFLAGS$|MAKEOVERRIDES$|MFLAGS$|MAKELEVEL$|ROOT$|PROJECT$|ENVIRONMENT$|CHECK_|RUNTIME|COMPILER|PNPM_CONFIG_|npm_config_|GUIX_ENVIRONMENT$|IN_NIX_SHELL$|RUSTUP_|CARGO_|UV_|GEM_|BUNDLE_|COMPOSER_|MAVEN_|JAVA_HOME$|PYTHON|GOPATH$|GOMODCACHE$|GOCACHE$|GOPROXY$|GOSUMDB$|GOFLAGS$|GOTOOLCHAIN$)/i.test(
        name,
      )
    )
      Reflect.deleteProperty(env, name);
  for (const kind of ["config", "data", "state"])
    env[`WORKBENCH_${kind.toUpperCase()}_HOME`] = join(installed.temporary, kind);
  env.WORKBENCH_CACHE_HOME = cache.tools;
  Object.assign(env, budgets);
  const prepared = cache.preparedToolchain ? installed.environment : {};
  env.RUSTUP_HOME = prepared.RUSTUP_HOME ?? join(cache.tools, "consumer-toolchains", "rustup");
  env.CARGO_HOME = prepared.CARGO_HOME ?? join(cache.tools, "consumer-toolchains", "cargo");
  env.UV_PYTHON_INSTALL_DIR = prepared.UV_PYTHON_INSTALL_DIR ?? join(cache.tools, "consumer-toolchains", "python");
  for (const name of [
    "GOMODCACHE",
    "WORKBENCH_MAVEN_REPOSITORY",
    "WORKBENCH_COMPOSER_CACHE",
    "WORKBENCH_DEVCONTAINER",
    "WORKBENCH_OFFLINE",
  ]) {
    const value = prepared[name];
    if (value !== undefined) env[name] = value;
  }
  env.WORKBENCH_STORAGE_EXTERNAL = "true";
  env.WORKBENCH_STORAGE_ROOT = cache.builds;
  const hostPath = checkHostPath(env, languages);
  for (const name of Object.keys(env)) if (name.toUpperCase() === "PATH") Reflect.deleteProperty(env, name);
  env.PATH = [process.platform === "win32" ? installed.prefix : join(installed.prefix, "bin"), hostPath].join(
    delimiter,
  );
  env.GIT_CONFIG_GLOBAL = join(installed.temporary, "gitconfig");
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_COUNT = "4";
  for (const [index, [name, value]] of [
    ["core.autocrlf", "false"],
    ["core.symlinks", "true"],
    ["commit.gpgsign", "false"],
    ["core.longpaths", "true"],
  ].entries()) {
    env[`GIT_CONFIG_KEY_${String(index)}`] = name;
    env[`GIT_CONFIG_VALUE_${String(index)}`] = value;
  }
  env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = "Workbench integration fixture";
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "integration@example.invalid";
  env.npm_config_cache = join(installed.temporary, "npm-cache");
  return env;
}

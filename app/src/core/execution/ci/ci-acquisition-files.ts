import { cpanInputFiles } from "../../toolchains/cpan-lock.mjs";
import { rakuInputFiles } from "../../toolchains/raku-lock.mjs";
import { luaInputFiles } from "../../toolchains/lua-lock.mjs";

/** Fixed names are shared by source inventories and hosted cache keys.
 * Project-specific manifest names are recognized in the Git inventory. */
export const acquisitionFiles = [
  ...cpanInputFiles,
  ...rakuInputFiles,
  ...luaInputFiles,
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
  ".composer/checksums.json",
  ".composer/verify/composer.json",
  ".composer/verify/src/VerifyPlugin.php",
  "tools/composer.json",
  "tools/composer.lock",
  "tools/.composer/checksums.json",
  "tools/compat/composer.json",
  "tools/compat/composer.lock",
  "tools/compat/.composer/checksums.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "pyproject.toml",
  "uv.lock",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "vcpkg-configuration.json",
  "vcpkg.json",
  "pom.xml",
  ".mvn/checksums/checksums.sha256",
  ".mvn/settings.xml",
  ".mvn/maven.config",
  ".mvn/jvm.config",

  "package-lock.json",
  ".npmrc",
  "go.work",
  "go.work.sum",
  "requirements.txt",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "gradle.properties",
  "gradle.lockfile",
  "gradle/verification-metadata.xml",
  "gradle/libs.versions.toml",
  "gradle/kotlin-native-toolchain.json",
  "android-app/sdk.json",
  "mix.exs",
  "mix.lock",
  "info.rkt",
  "racket.lock.json",
  "opam-repository.json",
  "nimble.lock",
  "cabal.project",
  "cabal.project.freeze",
  "hackage-lock.json",
  "flake.lock",
  "flake.nix",
  "channels.scm",
  "manifest.scm",
  "managed-check-inputs.json",
  "managed-extra-inputs.json",
] as const;

export function variableManifest(name: string) {
  return /\.(?:cabal|nimble|opam(?:\.locked(?:\..+)?)?)$/.test(name);
}

const names = new Set(acquisitionFiles.map((file) => file.slice(file.lastIndexOf("/") + 1)));
export function acquisitionFile(path: string, name: string) {
  return (
    names.has(name) || /(?:^|\/)(?:\.mvn|\.composer|gradle\/dependency-locks)\//.test(path) || variableManifest(name)
  );
}

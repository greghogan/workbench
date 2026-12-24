import { ocamlUtilities } from "./msys-sdk.mts";
import { linuxPackages } from "./linux-sdk.mts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const hostLanguageMarkers = {
  rust: "rust-toolchain.toml",
  ruby: ".ruby-version",
  php: ".php-version",
  perl: ".perl-version",
  go: ".go-version",
  ocaml: ".ocaml-version",
  haskell: "cabal.project",
};
const versionTools = [
  ["rakudo", "raku"],
  ["erlang", "elixir"],
  ["chromium-headless-shell", "browser"],
  ["nim", "nim"],
] as const;

const hostPrerequisites = new Set<string>([
  ...Object.keys(hostLanguageMarkers),
  ...versionTools.map(([, language]) => language),
]);

export function requiresHostSDK(language: string) {
  return hostPrerequisites.has(language);
}
const packages = {
  darwin: ["pkg-config", "openssl@3", "libyaml", "libffi", "oniguruma", "autoconf", "libxml2", "libiconv", "curl"],
  win32: ["mingw-w64-ucrt-x86_64-gcc", "mingw-w64-ucrt-x86_64-make", "make"],
};
/** CI discovers the same language identities used by check environment construction. */
export function selectHostLanguages(
  roots: readonly string[],
  declarations: readonly { path: string; language: string }[],
  runtime = "",
) {
  const selected = new Set(roots.map((path) => resolve(path)));
  const declared = declarations.filter((entry) => selected.has(resolve(entry.path))).map((entry) => entry.language);
  for (const entry of declarations) selected.delete(resolve(entry.path));
  return nativeHostLanguages([...selected], runtime, declared);
}

export function nativeHostLanguages(
  roots: readonly string[],
  runtime = "",
  declared: readonly string[] = [],
): string[] {
  // Infer missing roots for bootstrap jobs and older consuming projects.
  const languages = Object.entries(hostLanguageMarkers)
    .filter(
      ([language, marker]) =>
        roots.some((root) => existsSync(join(root, marker))) ||
        (["ruby", "php", "perl"].includes(language) && runtime === language),
    )
    .map(([language]) => language);
  if (
    !languages.includes("haskell") &&
    roots.some(
      (root) =>
        existsSync(root) &&
        readdirSync(root, { withFileTypes: true }).some((file) => file.isFile() && file.name.endsWith(".cabal")),
    )
  )
    languages.push("haskell");
  // A mixed root has one version file regardless of the number of tools it selects.
  const tools = new Set<string>();
  for (const root of roots) {
    const path = join(root, ".tool-versions");
    if (existsSync(path))
      for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
        const name = /^[ \t]*([^#\s]+)/.exec(line)?.[1];
        if (name) tools.add(name);
      }
  }
  for (const [name, language] of versionTools) if (tools.has(name) || runtime === name) languages.push(language);
  // Keep discovery for bootstrap and compatibility jobs without a project declaration.
  return [...new Set([...declared.filter((id) => requiresHostSDK(id)), ...languages])];
}

/** Internal host SDK requirements; selected language/tool pins remain their own authorities. */
export function nativeHostRequirements(
  languages: readonly string[],
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
) {
  const goCompiler = platform === "win32" && languages.includes("go");
  const windowsOcaml = platform === "win32" && languages.includes("ocaml");
  const buildTools = languages.some((language) => language === "ruby" || language === "php") || goCompiler;
  return {
    msysRuntime: platform === "win32" ? (windowsOcaml ? "mingw64" : "ucrt64") : undefined,
    commands: [
      ...(goCompiler || windowsOcaml ? ["gcc"] : []),
      ...(windowsOcaml ? ["make", "pacman", ...ocamlUtilities] : []),
      ...(platform === "linux" && languages.includes("haskell") ? ["cc", "ld", "make"] : []),
      ...(platform === "darwin" && buildTools ? ["brew"] : []),
      ...(platform === "darwin" && languages.some((language) => ["nim", "ocaml", "haskell"].includes(language))
        ? ["xcrun"]
        : []),
    ],
    packages:
      platform === "linux"
        ? linuxPackages(languages, architecture)
        : [
            ...new Set([
              ...(buildTools && (platform === "darwin" || platform === "win32") ? packages[platform] : []),
              ...(windowsOcaml ? ["mingw-w64-x86_64-gcc", "make", "patch", "diffutils", "unzip", "rsync"] : []),
            ]),
          ],
    pkgConfigPackages:
      buildTools && platform === "darwin" ? ["openssl@3", "libyaml", "libffi", "oniguruma", "libxml2", "curl"] : [],
    msvcLinker: platform === "win32" && languages.includes("rust"),
  };
}

/** Compile and link a disposable program before installing a large native compiler.
 * The CI worker owns this host probe. Normal local check cache hits never run it. */
export function nativeSdkProbe(languages: readonly string[], platform: NodeJS.Platform = process.platform) {
  if (!languages.some((id) => ["ocaml", "nim", "haskell"].includes(id))) return;
  if (platform === "win32" && !languages.includes("ocaml")) return;
  const gmp = platform === "linux" && languages.includes("haskell");
  return {
    program: platform === "win32" ? "C:/msys64/mingw64/bin/gcc.exe" : "cc",
    source: [
      "#include <stdio.h>",
      ...(gmp ? ["#include <gmp.h>"] : []),
      "int main(void) {",
      ...(gmp ? ["mpz_t number; mpz_init(number); mpz_clear(number);"] : []),
      'return puts("Workbench SDK") < 0;',
      "}",
      "",
    ].join("\n"),
    libraries: gmp ? ["-lgmp"] : [],
  };
}

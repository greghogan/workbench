import { ocamlUtilities } from "./msys-sdk.mts";
import { linuxPackages } from "./linux-sdk.mts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const markers = {
  rust: "rust-toolchain.toml",
  ruby: ".ruby-version",
  php: ".php-version",
  perl: ".perl-version",
  go: ".go-version",
  ocaml: ".ocaml-version",
};
const packages = {
  darwin: ["pkg-config", "openssl@3", "libyaml", "libffi", "oniguruma", "autoconf", "libxml2", "libiconv", "curl"],
  win32: ["mingw-w64-ucrt-x86_64-gcc", "mingw-w64-ucrt-x86_64-make", "make"],
};
/** CI discovers the same language identities used by check environment construction. */
export function nativeHostLanguages(roots: readonly string[], runtime = ""): string[] {
  const languages = Object.entries(markers)
    .filter(
      ([language, marker]) =>
        roots.some((root) => existsSync(join(root, marker))) ||
        (["ruby", "php", "perl"].includes(language) && runtime === language),
    )
    .map(([language]) => language);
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
  for (const [name, language] of [
    ["rakudo", "raku"],
    ["erlang", "elixir"],
    ["chromium-headless-shell", "browser"],
    ["nim", "nim"],
  ] as const)
    if (tools.has(name) || runtime === name) languages.push(language);
  return languages;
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
      ...(platform === "darwin" && buildTools ? ["brew"] : []),
      ...(platform === "darwin" && languages.some((language) => ["nim", "ocaml"].includes(language))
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

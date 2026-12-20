import { readFileSync } from "node:fs";
import { posix, join } from "node:path";
import { parse } from "smol-toml";

const buildVariants = new Map<string, readonly string[]>([["kotlin", ["gradle"]]]);

/** Build-system variants share their language registry entry. */
export function languageVariantDirectory(language: string, buildSystem?: string): string | undefined {
  return buildSystem && buildVariants.get(language)?.includes(buildSystem) ? buildSystem : undefined;
}

export function bundledLanguageVariants(distribution: string) {
  const index = join(distribution, "languages/index.toml");
  const { languages } = parse(readFileSync(index, "utf8"));
  if (!Array.isArray(languages)) throw new Error("Invalid bundled language registry");
  return languages.flatMap((id) => {
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("Invalid bundled language ID");
    return [
      { language: id, directory: id, buildSystem: undefined },
      ...(buildVariants.get(id) ?? []).map((buildSystem) => ({
        language: id,
        directory: posix.join(id, buildSystem),
        buildSystem,
      })),
    ];
  });
}

function bundledPath(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    value.includes(":") ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid bundled starter path: " + String(value));
  return value;
}

export function bundledStarterFiles(distribution: string, directory: string) {
  const config = parse(readFileSync(join(distribution, "languages", directory, "config.toml"), "utf8"));
  const reference = bundledPath(config.reference);
  const starter = config.starter ?? [];
  const assets = config.starter_assets ?? [];
  if (!Array.isArray(starter) || !Array.isArray(assets))
    throw new Error("Invalid bundled starter declaration: " + directory);
  const files = starter.map(bundledPath);
  const sources = new Map<string, string>();
  for (const asset of assets) {
    if (!asset || typeof asset !== "object" || !("path" in asset) || !("source" in asset))
      throw new Error("Invalid bundled starter asset: " + directory);
    const path = bundledPath(asset.path);
    if (!files.includes(path) || sources.has(path)) throw new Error("Unexpected bundled starter asset: " + path);
    sources.set(path, posix.join("languages", directory, bundledPath(asset.source)));
  }
  return files.map((file) => ({ file, reference: posix.join(reference, file), asset: sources.get(file) }));
}

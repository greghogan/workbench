import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readInlineSourceMap, sourceMatchesMap } from "./authored-source-map.mts";
import { coverageMapReference, type MeasuredScript } from "./coverage-processing.mjs";
import type { CoverageSourceMap } from "./node-coverage-reports.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { coverageHash, measurableSource } from "./coverage-evidence.mjs";

export function coverageScripts(
  root: string,
  maps?: ReadonlyMap<string, CoverageSourceMap>,
  runtimeMaps?: ReadonlyMap<string, { sha256: string; map: CoverageSourceMap }>,
): MeasuredScript[] {
  const candidates: MeasuredScript[] = [];
  const verifiedSources = new Map<string, string | undefined>();
  const sources = (directory: string): string[] => {
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sources(path);
      return entry.isFile() && /\.(?:mjs|cjs|js)$/.test(entry.name) ? [path] : [];
    });
  };
  for (const path of ["bundle", "scripts", "bin", "app/src"].flatMap((name) => sources(join(root, name)))) {
    const code = readFileSync(path, "utf8");
    const runtime = runtimeMaps?.get(relative(root, path).split(sep).join("/"));
    if (runtime && coverageHash(code) !== runtime.sha256) throw new Error(`${path}: runtime coverage map is stale`);
    const inline = runtime?.map ?? readInlineSourceMap(code);
    if (!inline) {
      if (!runtimeMaps && dirname(path) === join(root, "bundle") && path.endsWith(".cjs"))
        throw new Error(`${path}: bundle needs an inline source map`);
      continue;
    }
    const reference = coverageMapReference(inline);
    const map = reference ? required(maps?.get(reference), `${path}: missing captured coverage map`) : inline;
    const url = pathToFileURL(path).href;
    const included = new Set<string>();
    const mapped = {
      ...map,
      sources: map.sources.map((source, index) => {
        const sourcePath = resolve(dirname(path), map.sourceRoot ?? "", source ?? "");
        if (measurableSource(relative(root, sourcePath).split(sep).join("/"))) {
          if (!sourceMatchesMap(sourcePath, map.sourcesContent?.[index], verifiedSources))
            throw new Error(`${sourcePath}: emitted source differs from the checkout`);
          included.add(sourcePath);
        }
        // Same-drive paths remain relative; conversion uses file URLs only across Windows drives.
        return relative(dirname(path), sourcePath).split(sep).join("/");
      }),
    };
    candidates.push({
      code,
      map: mapped,
      ...(reference ? { mapReference: reference } : {}),
      ...(runtime ? { minified: true } : {}),
      included,
      url,
      sourceType: path.endsWith(".cjs") ? "script" : "module",
    });
  }
  return candidates;
}

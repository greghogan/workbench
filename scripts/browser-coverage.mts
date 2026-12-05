import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import coverage from "istanbul-lib-coverage";
import type { Page } from "playwright-core";
import type { CoverageSourceMap } from "./node-coverage-reports.mjs";
import { convertCoverageScript } from "./coverage-processing.mjs";
import { sourceMatchesMap } from "./authored-source-map.mts";
import { coverageHash, coverageTarget, lineEvidence, publishCoverageEvidence } from "./coverage-evidence.mjs";

export async function recordBrowserCoverage(
  root: string,
  destination: string,
  scenario: string,
  revision: string,
  origin: string,
  page: Page,
) {
  const path = join(root, "app/src/server/browser/client.js");
  const candidate = JSON.parse(readFileSync(join(root, "bundle/browser-coverage-map.json"), "utf8")) as {
    sha256: string;
    map: CoverageSourceMap;
  };
  const included = new Set<string>();
  const observed = new Map<string, string | undefined>();
  candidate.map.sources.forEach((name, index) => {
    if (!name) return;
    const source = resolve(root, "app/src/server/browser", name);
    if (!source.startsWith(join(root, "app/src") + sep)) return;
    if (!sourceMatchesMap(source, candidate.map.sourcesContent?.[index], observed))
      throw new Error("Browser coverage map differs from authored source");
    included.add(source);
  });
  const measured = coverage.createCoverageMap({});
  for (const entry of await page.coverage.stopJSCoverage()) {
    const asset = new URL(entry.url);
    if (asset.origin !== origin || !asset.pathname.endsWith("/assets/client.js")) continue;
    if (!entry.source || coverageHash(entry.source) !== candidate.sha256)
      throw new Error("Browser coverage does not match the generated client");
    const url = pathToFileURL(path).href;
    measured.merge(
      await convertCoverageScript(
        { url, code: entry.source, included, map: candidate.map, sourceType: "script" },
        { url, scriptId: entry.scriptId, functions: entry.functions },
      ),
    );
  }
  if (!measured.files().length) throw new Error("Browser emitted no attributable client coverage");
  publishCoverageEvidence(
    destination,
    lineEvidence(measured, root, {
      revision,
      target: coverageTarget(),
      workflow: scenario,
      collector: `chromium-v8:${page.context().browser()?.version() ?? "unknown"}`,
    }),
  );
}

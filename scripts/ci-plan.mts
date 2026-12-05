import { isMainScript } from "./script-entry.mjs";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  readPublishedCIImage,
  type PublishedCIImage,
} from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { record, records, required } from "../app/src/core/runtime/values.mjs";
import { readHostedPlan } from "./ci-plan-contract.mts";

export function planCI(environment = process.env, root = process.cwd(), resolveImages = false) {
  const matrix = readHostedPlan(
    JSON.parse(
      execFileSync(process.execPath, ["bin/workbench.mjs", "check", "matrix", "--grouped"], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        cwd: root,
        env: environment,
      }),
    ),
  );
  if (resolveImages) {
    const path = join(required(environment.RUNNER_TEMP, "Missing CI scratch"), "workbench-ci-images.json");
    execFileSync(process.execPath, ["bin/workbench.mjs", "ci-image-plan", "--output", path], {
      cwd: root,
      env: environment,
      stdio: "inherit",
    });
    const images = record(JSON.parse(readFileSync(path, "utf8")), "Invalid CI image plan");
    const selected = (platform: string): PublishedCIImage[] =>
      records(images[platform] ?? [], "Invalid CI platform images").map(readPublishedCIImage);
    for (const row of matrix.native.include) row.images = selected(`${row.os}-${row.architecture}`);
    for (const row of matrix.environments.include) row.images = selected(`linux-${row.architecture}`);
  }
  const platforms = matrix.native.include.map((platform) => ({
    ...platform,
    qualification: {
      services: platform.os !== "windows" || platform.architecture === "x64",
      archive:
        (platform.os === "macos" && platform.architecture === "arm64") ||
        (platform.os === "windows" && platform.architecture === "x64"),
    },
    packages:
      matrix.packages?.include.filter((job) => job.os === platform.os && job.architecture === platform.architecture) ??
      [],
  }));
  const readers = platforms.flatMap(({ os, runner }) =>
    os === "macos" || os === "windows" ? [{ reader: os === "macos" ? "VoiceOver" : "NVDA", runner }] : [],
  );
  const releases = platforms
    .filter(({ os, architecture, packages }) =>
      packages.some((job) => job.packages.includes(`native.${os}-${architecture}.archive.workbench-release`)),
    )
    .map(({ os, architecture }) => os + "-" + architecture);
  const summary =
    `## CI coverage\n\n${String(matrix.native.include.length)} native platform jobs, ` +
    `${String(matrix.environments.include.length)} managed environments, ` +
    `and ${String(matrix.packages?.include.length ?? 0)} release package groups. Every configured root is checked.\n`;
  console.log(summary);
  if (environment.GITHUB_STEP_SUMMARY) appendFileSync(environment.GITHUB_STEP_SUMMARY, summary);
  if (environment.GITHUB_OUTPUT)
    appendFileSync(
      environment.GITHUB_OUTPUT,
      `platforms=${JSON.stringify({ include: platforms })}\nreaders=${JSON.stringify({ include: readers })}\nreleases=${JSON.stringify(releases)}\nmatrix=${JSON.stringify(matrix)}\nartifact=ci-plan-${environment.GITHUB_RUN_ID ?? "local"}-${environment.GITHUB_RUN_ATTEMPT ?? "1"}\n`,
    );
  if (environment.RUNNER_TEMP)
    writeFileSync(join(environment.RUNNER_TEMP, "workbench-ci-plan.json"), JSON.stringify(matrix) + "\n");
  return matrix;
}

if (isMainScript(import.meta.url)) planCI(process.env, process.cwd(), process.argv.includes("--resolve-images"));

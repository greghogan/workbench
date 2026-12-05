#!/usr/bin/env node
import { required } from "../../src/core/runtime/invariants.ts";
import type { TargetResult } from "../../src/core/execution/ci/support/ci-results.mjs";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const mode = process.env.FIXTURE_BEHAVIOR;
const operation = args[0];
const abandonedId = "c".repeat(36);
const abandonedImage = `workbench-offline:ci-dependencies-${abandonedId}`;
const abandonedVolume = `workbench-ci-dependencies-${abandonedId}`;
function clean(name: string) {
  appendFileSync(required(process.env.FIXTURE_EVENTS, "Event log"), JSON.stringify({ cleaned: name }) + "\n");
}
function fail(message: string): never {
  console.error(message);
  process.exit(2);
}
if (operation === "info") {
  console.log(process.env.FIXTURE_DOCKER_DAEMON ?? "fixture-daemon");
} else if (operation === "build") {
  if (mode === "build-failure") fail("fixture image failed");
  const policy = JSON.parse(readFileSync(join(required(args.at(-1), "Build context"), "bootstrap.json"), "utf8")) as {
    sha256?: string;
    checksums?: { signature?: { keys?: string } };
  };
  if (!policy.sha256 || !policy.checksums?.signature?.keys) fail("missing bootstrap verification policy");
} else if ((operation === "image" || operation === "volume") && args[1] === "ls") {
  if (!args.includes(`label=workbench.ci.dependency-owner=${String(process.env.FIXTURE_ABANDONED_JOB)}`))
    fail("attempted to find dependencies without their owner");
  console.log(operation === "image" ? abandonedImage : abandonedVolume);
  console.log("unowned-data");
} else if ((operation === "image" || operation === "volume") && args[1] === "rm") {
  const name = operation === "image" ? abandonedImage : abandonedVolume;
  if (args[2] !== name) fail("attempted cleanup of an unowned dependency");
  clean(name);
} else if (operation === "image") {
  console.log(JSON.stringify({ Os: "linux", Architecture: mode === "wrong-architecture" ? "arm64" : "amd64" }));
} else if (operation === "run") {
  if (mode === "container-failure") fail("fixture container failed");
  if (
    !args.includes("--cap-drop=ALL") ||
    !args.includes("--security-opt=no-new-privileges") ||
    args.includes("--platform")
  )
    fail("guest isolation contract failed");
  const mounts = new Map<string, string>();
  const env = { ...process.env };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--mount") {
      const fields = new Map(
        required(args[++i], "Mount argument")
          .split(",")
          .map((part) => {
            const at = part.indexOf("=");
            return [part.slice(0, at), part.slice(at + 1)];
          }),
      );
      mounts.set(required(fields.get("dst"), "Mount destination"), required(fields.get("src"), "Mount source"));
    } else if (args[i] === "--env") {
      const value = required(args[++i], "Environment argument");
      const at = value.indexOf("=");
      env[value.slice(0, at)] = value.slice(at + 1);
    }
  }
  const workdir = args[args.indexOf("--workdir") + 1];
  const workspace = workdir && mounts.get(workdir);
  const reports = mounts.get("/reports");
  if (!workspace || !reports || !existsSync(join(workspace, "draft"))) fail("missing snapshot mounts");
  if (readFileSync(join(workspace, "draft"), "utf8") !== "pending input") fail("snapshot lost pending inputs");
  if (workdir !== "/workspace") {
    const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: workspace,
      encoding: "utf8",
    });
    if (common.status !== 0 || mounts.get(common.stdout.trim()) !== common.stdout.trim())
      fail("linked job is missing its shared Git directory");
  }
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (value.startsWith("/workspace")) env[name] = workspace + value.slice("/workspace".length);
    if (value.startsWith("/reports")) env[name] = reports + value.slice("/reports".length);
  }
  const cache = required(env.WORKBENCH_CACHE_HOME, "Guest cache");
  if (env.CARGO_HOME !== join(cache, "ci/cargo") || env.UV_PYTHON_INSTALL_DIR !== join(cache, "uv-python/python"))
    fail("guest cache isolation failed");
  const buildStorage = required(env.WORKBENCH_STORAGE_ROOT, "Guest build storage");
  if (mounts.get(cache) !== cache || mounts.get(buildStorage) !== buildStorage)
    fail("guest cache or build storage is not mounted at its configured location");
  writeFileSync(required(process.env.FIXTURE_REPORTS, "Reports receipt"), reports);
  if (mode === "no-results") process.exit(0);
  const child = spawnSync(
    process.execPath,
    [join(required(env.WORKBENCH_DISTRIBUTION_ROOT, "Guest distribution"), "scripts/ci-linux/run.mjs")],
    {
      cwd: workspace,
      env,
      stdio: "inherit",
    },
  );
  if (child.error) fail(child.error.message);
  const file = join(reports, "guest-results.json");
  const run = JSON.parse(readFileSync(file, "utf8")) as { targets: TargetResult[]; errors: Record<string, unknown>[] };
  if (mode === "duplicate-target") run.targets.push(required(run.targets[0], "Duplicated target"));
  if (mode === "incomplete-results") {
    const target = required(run.targets[0], "Incomplete target");
    target.success = false;
    target.error = "Target was not executed";
    delete target.started;
    delete target.finished;
  }
  writeFileSync(file, JSON.stringify(run));
  process.exitCode = mode === "incomplete-results" ? 2 : (child.status ?? 1);
} else if (operation === "ps") {
  if (mode === "cleanup-failure") fail("fixture cleanup failed");
  console.log("owned-container");
} else if (operation === "rm") {
  if (args.slice(1).join(" ") !== "--force owned-container") fail("attempted cleanup of an unowned container");
  clean("owned-container");
} else fail(`Unsupported fixture Docker operation: ${String(operation)}`);

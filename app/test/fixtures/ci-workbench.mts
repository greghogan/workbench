import { required } from "../../src/core/runtime/invariants.ts";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
if (args[0] === "project" && args[1] === "add") process.exit(0);
const event = {
  target: process.env.WORKBENCH_CI_TARGET,
  command: args[0],
  environment: process.env.CHECK_ENVIRONMENT,
  virtualStore: process.env.PNPM_CONFIG_VIRTUAL_STORE_DIR,
};
appendFileSync(
  required(process.env.FIXTURE_EVENTS, "Fixture value process.env.FIXTURE_EVENTS"),
  JSON.stringify(event) + "\n",
);
if (args[0] === "paths") {
  const directory = join(process.cwd(), "dist");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "payload"), "release fixture");
  console.log(JSON.stringify({ variables: { WORKBENCH_DIST_DIR: directory } }));
} else if (args[0] === "prepare") {
  if (readFileSync("draft", "utf8") !== "pending input")
    throw new Error("preparation did not receive the pending snapshot");
} else if (args[0] === "image-tool-probe") {
  if (args[1] !== "native" || !args.includes("--inspect-abi"))
    throw new Error("the compatibility tool probe must inspect the native ABI");
} else if (args[0] === "ci-checks" || args[0] === "check") {
  if (readFileSync("draft", "utf8") !== "pending input") throw new Error("check did not receive the pending snapshot");
  const coverage = join(process.cwd(), "coverage");
  mkdirSync(coverage, { recursive: true });
  writeFileSync(
    join(coverage, "fixture.json"),
    JSON.stringify({
      ...event,
      checkout: process.env.WORKBENCH_CONTAINER_CHECKOUT,
      localCIImage: process.env.WORKBENCH_LOCAL_CI_IMAGE,
      cache: process.env.WORKBENCH_CACHE_HOME,
      buildStorage: process.env.WORKBENCH_STORAGE_ROOT,
    }),
  );
  if (process.env.FIXTURE_BEHAVIOR === "managed-failure" && event.environment === "guix") process.exitCode = 2;
  if (process.env.FIXTURE_BEHAVIOR === "checks-failure" && args[0] === "ci-checks") process.exitCode = 2;
  if (process.env.FIXTURE_BEHAVIOR === "target-failure" && event.target === "native") process.exitCode = 2;
} else if (args[0] !== "tools" || args[1] !== "install")
  throw new Error(`Unsupported fixture Workbench command: ${args.join(" ")}`);

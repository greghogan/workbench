import { required } from "../../../../src/core/runtime/invariants.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { parse as parseTOML, stringify as stringifyTOML } from "smol-toml";
import { configFromData } from "../../../../src/core/projects/project-configuration.ts";
import { cacheCheckout } from "../../../fixtures/cache-checkout.mjs";
import { ciCacheFixtures } from "../../../fixtures/ci-cache.mts";

const repository = resolve(import.meta.dirname, "../../../../..");

const fixture = ciCacheFixtures();

test("native cache keys retain acquisition identity without caching redownloaded tools", () => {
  const root = fixture();
  cacheCheckout(repository, root);
  // This fixture exercises a Node-only project, independently of Workbench's own development tools.
  writeFileSync(join(root, ".tool-versions"), "");
  const entry = join(root, "bin/workbench.mjs");
  writeFileSync(join(root, "bin/workbench-original.mjs"), readFileSync(entry));
  const invocations = join(root, "invocations");
  writeFileSync(invocations, "");
  writeFileSync(
    entry,
    `import {appendFileSync} from "node:fs"; appendFileSync(${JSON.stringify(invocations)}, "inspection\\n"); await import("./workbench-original.mjs");`,
  );
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="workbench"\npath="."\n[[project]]\nid="workbench-app"\npath="app"\n[[language_root]]\nlanguage="typescript"\npath="."\n',
  );
  const environment = join(root, "environment");
  const output = join(root, "output");
  const run = (target = { paths: ["."] }) => {
    writeFileSync(environment, "");
    writeFileSync(output, "");
    const before = readFileSync(invocations, "utf8").split("\n").length;
    const result = spawnSync(process.execPath, [join(root, "scripts/ci-cache.mts")], {
      cwd: root,
      env: {
        ...process.env,
        CHECK_CACHE_ENVIRONMENT: undefined,
        WORKBENCH_CHECK_INPUTS: undefined,
        WORKBENCH_CI_MANAGED_INPUTS: undefined,
        RUNNER_TEMP: root,
        GITHUB_ENV: environment,
        GITHUB_OUTPUT: output,
        CACHE_TARGET: JSON.stringify(target),
        WORKBENCH_DISTRIBUTION_ROOT: root,
        WORKBENCH_PROJECT_ROOT: root,
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(invocations, "utf8").split("\n").length - before).toBe(1);
    return Object.fromEntries(
      [...readFileSync(output, "utf8").matchAll(/^([^\n]+)<<WORKBENCH_CACHE\n([\s\S]*?)\nWORKBENCH_CACHE\n/gm)].map(
        (match) => [required(match[1], "Output key"), required(match[2], "Output value")] as const,
      ),
    );
  };
  const baseline = run();
  const guestTarget = { paths: ["."], environment: "devcontainer" };
  expect(baseline["tools-key"]).toBeUndefined();
  expect(baseline["tools-paths"]).toBe("");
  const inventoryPath = join(root, "scripts/native-assets.json");
  const inventory = JSON.parse(readFileSync(inventoryPath, "utf8")) as Record<string, Record<string, unknown>>;
  required(inventory.gcc, "GCC catalog")["99.0.0"] = {};
  writeFileSync(inventoryPath, JSON.stringify(inventory));
  expect(run()["tools-key"]).toBe(baseline["tools-key"]);
  const bootstrap = join(root, "app/src/core/artifacts/package-manager.ts");
  writeFileSync(bootstrap, `${readFileSync(bootstrap, "utf8")}\n`);
  const changedBootstrap = run();
  expect(changedBootstrap["package-managers-key"]).not.toBe(baseline["package-managers-key"]);
  expect(changedBootstrap["tools-key"]).toBe(baseline["tools-key"]);
  expect(changedBootstrap["builds-key"]).toBe(baseline["builds-key"]);
  const acquisition = join(root, "app/src/core/toolchains/acquisition/artifact-streams.ts");
  writeFileSync(acquisition, `${readFileSync(acquisition, "utf8")}\n`);
  const changedInstaller = run();
  expect(changedInstaller["downloads-key"]).toBe(baseline["downloads-key"]);
  expect(changedInstaller["builds-key"]).not.toBe(baseline["builds-key"]);
  const verifier = join(root, "app/src/core/toolchains/acquisition/attestation-verification.ts");
  writeFileSync(verifier, `${readFileSync(verifier, "utf8")}\n`);
  const changedVerifier = run();
  expect(changedVerifier["builds-key"]).not.toBe(changedInstaller["builds-key"]);
  expect(changedVerifier["downloads-key"]).toBe(baseline["downloads-key"]);
  const guestBaseline = run(guestTarget);
  const key = join(root, "scripts/keys/node.asc");
  writeFileSync(key, `${readFileSync(key, "utf8")}\n`);
  expect(run()["builds-key"]).not.toBe(changedInstaller["builds-key"]);
  const guestChanged = run(guestTarget);
  expect(guestChanged["tools-key"]).toBeUndefined();
  expect(guestChanged["builds-key"]).not.toBe(guestBaseline["builds-key"]);
});

test("hosted persistence selection reads the configured image table or selects host caches", () => {
  const root = fixture();
  const checkout = join(root, "checkout");
  cacheCheckout(repository, checkout);
  const configPath = join(checkout, "workbench/config.toml");
  const config = configFromData(parseTOML(readFileSync(configPath, "utf8")), undefined, configPath);
  const output = join(root, "output");
  for (const configured of [true, false]) {
    if (!configured) delete required(config.ci, "Expected fixture value: config.ci").images;
    writeFileSync(configPath, stringifyTOML(config));
    writeFileSync(output, "");
    const result = spawnSync(process.execPath, [join(repository, "scripts/ci-platform.mts"), "plan"], {
      cwd: checkout,
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        GITHUB_SHA: "a".repeat(40),
        RUNNER_TEMP: root,
        CI_MATRIX: JSON.stringify({
          os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux",
          architecture: process.arch,
          images:
            configured && process.platform === "linux"
              ? [
                  {
                    version: 1,
                    profile: config.ci?.images?.native,
                    platform: `linux-${process.arch}`,
                    inputs: "a".repeat(64),
                    reference: "registry.example/project/native:pinned",
                    published: `registry.example/project/native@sha256:${"b".repeat(64)}`,
                  },
                ]
              : [],
        }),
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    const fields = Object.fromEntries(
      readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => {
          const at = line.indexOf("=");
          return [line.slice(0, at), line.slice(at + 1)];
        }),
    );
    expect(fields.container).toBe(String(process.platform === "linux" && configured));
    expect(JSON.parse(required(fields.matrix, "Operation matrix"))).toHaveProperty("include");
  }
});

test("cache measurement records elapsed time and counts overlapping directories once", () => {
  const root = fixture();
  const directory = join(root, "workbench-ci");
  mkdirSync(join(directory, "cache/nested"), { recursive: true });
  writeFileSync(join(directory, "cache/nested/bytes"), "12345");
  writeFileSync(
    join(directory, "cache-plan.json"),
    JSON.stringify({
      "tools-key": "tools-v2",
      "tools-paths": [join(directory, "cache"), join(directory, "cache/nested"), join(directory, "cache") + "/."].join(
        "\n",
      ),
      "rust-key": "rust-v1",
      "rust-paths": "",
      "builds-key": "builds-v1",
      "builds-paths": join(directory, "cache/nested"),
      "downloads-path": "",
    }),
  );
  const run = (phase: string) =>
    spawnSync(process.execPath, [join(repository, "scripts/ci-cache-metrics.mts"), phase], {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_TEMP: root,
        GITHUB_STEP_SUMMARY: join(root, "summary"),
        WB_CACHE_TOOLS: "true",
        WB_CACHE_RUST: "false",
        WB_CACHE_BUILDS: "",
      },
    });
  expect(run("start").status).toBe(0);
  expect(run("restored").status).toBe(0);
  const result = run("finish");
  expect(result.status, result.stderr).toBe(0);
  const measured = JSON.parse(readFileSync(join(directory, "cache-measurement.json"), "utf8")) as {
    groups: { name: string; restore: string; bytes: number }[];
    restore_seconds: number;
    files: number;
    directories: number;
    measurement_seconds: number;
    elapsed_seconds: number;
  };
  expect(measured.groups).toEqual([
    { name: "tools-paths", restore: "exact", bytes: 5 },
    { name: "rust-paths", restore: "fallback", bytes: 0 },
    { name: "builds-paths", restore: "miss", bytes: 5 },
    { name: "downloads-path", restore: "disabled", bytes: 0 },
  ]);
  expect(measured).toMatchObject({ files: 1, directories: 2 });
  expect(measured.measurement_seconds).toBeGreaterThanOrEqual(0);
  expect(measured.restore_seconds).toBeGreaterThanOrEqual(0);
  expect(measured.elapsed_seconds).toBeGreaterThanOrEqual(0);
  expect(readFileSync(join(root, "summary"), "utf8")).toContain("| tools-paths | exact | 5 |");
});

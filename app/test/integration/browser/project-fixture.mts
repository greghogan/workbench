import { verificationCharterPath } from "../../../src/core/distribution/verification-resources.ts";
import { isolateFixtureGit } from "../../fixtures/git-environment.mjs";
import { BrowserScenario } from "./web-browser-scenarios.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import assert from "node:assert/strict";

export function sharedBrowserFixture(name: string): boolean {
  return (
    name !== BrowserScenario.Projects && name !== BrowserScenario.Compatibility && name !== BrowserScenario.Performance
  );
}

export function prepareBrowserProjects(repo: string, workspace: string, scenario?: string, template?: string) {
  const node = process.execPath;
  const root = join(workspace, "project");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WORKBENCH_PROJECT_ROOT: root,
    WORKBENCH_DISTRIBUTION_ROOT: repo,
    WORKBENCH_STORAGE_ROOT: join(workspace, "cache"),
    WORKBENCH_STORAGE_EXTERNAL: "true",
    WORKBENCH_LOCAL_CONFIG_ROOT: root,
    WORKBENCH_SYSTEM_RUNTIME_DIRECTORY: join(workspace, "system-runtime"),
    WORKBENCH_EPHEMERAL_CHECKOUT: "0",
    XDG_DATA_DIRS: join(workspace, "system"),
    RUSTUP_HOME: join(workspace, "rustup"),
    UV_PYTHON_INSTALL_DIR: join(workspace, "python"),
    DOCKER_HOST:
      process.platform === "win32"
        ? "npipe:////./pipe/workbench-browser-fixture"
        : `unix://${join(workspace, "docker.sock")}`,
  };
  isolateFixtureGit(env);
  for (const key of [
    "WORKBENCH_CONTAINER_CHECKOUT",
    "WORKBENCH_BUILD_DIR",
    "WORKBENCH_DEPENDENCIES_DIR",
    "WORKBENCH_DIST_DIR",
    "WORKBENCH_COLLECTIONS_MATERIALIZED",
    "WORKBENCH_POLICY_REVIEW",
    "WORKBENCH_STORAGE_PROJECT",
    "WORKBENCH_PROFILE_CONTEXT",
    "WORKBENCH_WORKSPACE_CONTEXT",
  ])
    Reflect.deleteProperty(env, key);
  for (const kind of ["CONFIG", "DATA", "CACHE", "STATE"])
    env[`WORKBENCH_${kind}_HOME`] = join(workspace, kind.toLowerCase());
  function git(where: string, ...args: string[]): string {
    const r = spawnSync(
      "git",
      [
        "-c",
        `core.hooksPath=${join(workspace, "disabled-hooks")}`,
        "-c",
        "commit.gpgSign=false",
        "-c",
        "user.name=Web fixture",
        "-c",
        "user.email=web@example.invalid",
        "-C",
        where,
        ...args,
      ],
      { encoding: "utf8", env },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  const fixtureRepository = "git+https://workbench.example/browser-fixture.git";
  const fixtureRevision = "a".repeat(40);
  env.WORKBENCH_EXECUTING_SPEC = `${fixtureRepository}#${fixtureRevision}`;
  function register(path: string): void {
    const registered = spawnSync(node, [join(repo, "bundle/main.cjs"), "project", "add", path], {
      cwd: path,
      env: { ...env, WORKBENCH_PROJECT_ROOT: path },
      encoding: "utf8",
    });
    assert.equal(registered.status, 0, registered.stderr);
  }

  function fixture(path: string, id: string): void {
    mkdirSync(join(path, "workbench/decisions"), { recursive: true });
    writeFileSync(
      join(path, "workbench/config.toml"),
      `schema_version=1\n[tool]\nrepository="${fixtureRepository}"\nrevision="${fixtureRevision}"\n` +
        '[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[citations]\nlibrary_dir="library/citations"\n',
    );
    const toolchainsExample = scenario === BrowserScenario.Projects && id === "demo";
    writeFileSync(
      join(path, "workbench/projects.toml"),
      `[[project]]\nid="${id}"\npath="."\n` +
        (toolchainsExample ? '\n[[language_root]]\nlanguage="typescript"\npath="."\n' : ""),
    );
    if (toolchainsExample) {
      copyFileSync(join(repo, ".node-version"), join(path, ".node-version"));
      const chromium = readFileSync(join(repo, ".tool-versions"), "utf8")
        .split("\n")
        .find((pin) => pin.startsWith("chromium-headless-shell "));
      assert(chromium, "The distribution declares the Chromium browser pin");
      writeFileSync(join(path, ".tool-versions"), chromium + "\n");
    }
    writeFileSync(join(path, "workbench/CHARTER.md"), readFileSync(verificationCharterPath(repo)));
    writeFileSync(
      join(path, "workbench/decisions/ADR-00.md"),
      "---\nsummary: Preserve authoritative files.\nagent_instruction: Preserve human-readable records.\n---\n\n# ADR-0: Authoritative files\n\nKeep project documents in plain files.\n\n## Rationale\n\nUsers and agents can work with their own tools.\n",
    );
    git(path, "init", "-q");
    git(path, "add", ".");
    git(path, "commit", "-qm", "Fixture baseline");
    register(path);
  }

  const provider = join(workspace, "provider");
  const adr = join(root, "workbench/decisions/ADR-00.md");
  const workbench = (...args: string[]): string => {
    const prepared = spawnSync(node, [join(repo, "bundle/main.cjs"), ...args], { cwd: root, env, encoding: "utf8" });
    assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
    return prepared.stdout;
  };

  if (template) {
    // Copy each repository, including its index. Registry entries and storage stay local to the scenario.
    cpSync(join(template, "project"), root, { recursive: true });
    cpSync(join(template, "provider"), provider, { recursive: true });
    register(root);
    register(provider);
    const commit = git(provider, "rev-parse", "HEAD");
    const staged = git(root, "show", ":workbench/decisions/ADR-00.md") + "\n";
    return { root, provider, commit, adr, staged, env, git, workbench, fixture };
  }

  fixture(root, "demo");
  fixture(provider, "company");
  const synced = spawnSync(node, [join(repo, "bundle/main.cjs"), "sync"], {
    cwd: provider,
    env: { ...env, WORKBENCH_PROJECT_ROOT: provider },
    encoding: "utf8",
  });
  assert.equal(synced.status, 0, synced.stderr);
  git(provider, "add", "workbench");
  git(provider, "commit", "-qm", "Provider maps");
  const commit = git(provider, "rev-parse", "HEAD");
  for (const [type, name, body] of [
    [
      "tasks",
      "TSK-00.md",
      "---\nstatus: Planned\n---\n\n# TSK-0: Inspect the interface\n\nA distinctive search phrase. Read [the governing decision](../decisions/ADR-00.md). Apply ADR-0.\n",
    ],
    [
      "experiments",
      "EXP-00.md",
      `---
status: Inconclusive
environment: null
---

# EXP-0: Interface experiment

Retained observation.

## Hypothesis

A complete record can preserve the context needed for review.

## Candidate and baseline

Compare the record page with the same file opened in an editor.

## Independent variable

The presentation used to inspect the file.

## Controls and correctness

Use identical record contents and retain every section.

## Workload

Inspect one short document and its supporting observation.

## Evaluation rule

Reject a presentation that loses record content.

## Execution provenance

This is an offline browser fixture, not a measured experiment.

## Evidence

[Retained observation](EXP-00/results.txt).

## Decision

Inconclusive; the fixture makes no experimental claim.
`,
    ],
    [
      "environments",
      "ENV-00.md",
      "---\n{}\n---\n\n# ENV-0: Local environment\n\n## Hardware configuration\n\nA fictional workstation for browser verification.\n\n## Limits\n\nThis fixture cannot establish measurement results.\n",
    ],
    [
      "citations",
      "CIT-00.json",
      '[{"id":"demo-CIT-0","type":"article","title":"Source document","author":[{"given":"Ada","family":"Lovelace"}],"issued":{"date-parts":[[2026]]},"accessed":{"date-parts":[[2026,11,8]]},"container-title":"Engineering Journal","URL":"https://example.invalid/paper"}]\n',
    ],
    [
      "releases",
      "REL-00.yaml",
      `id: demo-REL-0
version: 0.1.0
revision: "${git(root, "rev-parse", "HEAD")}"
tag: v0.1.0
released: 2026-01-01
yanked: false
notes:
  summary: Browser fixture release; no artifact is published.
  changes:
    - Exercise release metadata.
artifacts:
  - target: example
    file: example.txt
    url: https://example.invalid/releases/example.txt
    bytes: 1
    sha256: "${createHash("sha256").update("x").digest("hex")}"
`,
    ],
  ] as const) {
    mkdirSync(join(root, "workbench", type), { recursive: true });
    writeFileSync(join(root, "workbench", type, name), body);
  }
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  writeFileSync(join(root, "workbench/experiments/EXP-00/results.txt"), "Evidence retained for human review.\n");
  mkdirSync(join(root, "workbench/citations/CIT-00"), { recursive: true });
  writeFileSync(
    join(root, "workbench/citations/CIT-00/acquisition.yaml"),
    "sources:\n  - kind: published\n    status: pending\n    landing-url: https://example.invalid/paper\n",
  );
  if (scenario === BrowserScenario.Compatibility)
    writeFileSync(
      join(root, "workbench/decisions/ADR-00.md"),
      "---\nsummary: Require direct build execution.\n---\n\n# ADR-0: Project execution\n\nRun build commands directly without a scheduler wrapper.\n",
    );
  if (scenario === BrowserScenario.Performance) {
    for (let index = 1; index <= 20; index++) {
      const number = index.toString(32).toUpperCase().padStart(2, "0");
      writeFileSync(
        join(root, `workbench/decisions/ADR-${number}.md`),
        `---\nsummary: Retain document context.\n---\n\n# ADR-${index.toString(32).toUpperCase()}: Navigation fixture ${number}\n\nA complete small project keeps related decisions available during document navigation.\n`,
      );
    }
  }
  // Browser workflows start with a valid consuming project.
  for (const args of [["format", "--all", "--write"], ["sync"], ["validate"]]) workbench(...args);
  const staged = readFileSync(adr, "utf8") + "\nStaged exact phrase.\n";
  writeFileSync(adr, staged);
  git(root, "add", "workbench");
  writeFileSync(adr, staged + "\nWorking-only phrase.\n");
  return { root, provider, commit, adr, staged, env, git, workbench, fixture };
}

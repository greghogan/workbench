import { reviewStagedFixture } from "../../fixtures/review-units.mts";
import { gitNullConfiguration } from "../../../src/core/runtime/windows-host.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { approveReview } from "../../../src/core/review/review-approval.js";
import { installSelectedCollections } from "../../../src/core/collections/collection-install.ts";
import { approveLocalPolicy, reviewLocalPolicy } from "../../../src/core/collections/local-policy.ts";
import {
  acknowledgePolicyCompatibility,
  policyCompatibility,
} from "../../../src/core/collections/policy-compatibility.ts";
import { provider } from "../../fixtures/adoption.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "vitest";

const distribution = resolve(import.meta.dirname, "../../../..");

test.skipIf(process.platform === "win32")("consumer hooks explain a missing Workbench and keep gates active", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-missing-gates-")));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git("init", "--quiet", "--template=");
    mkdirSync(join(root, "workbench"));
    for (const file of ["config.toml", "projects.toml"])
      writeFileSync(join(root, "workbench", file), "# consumer fixture\n");
    git("add", "workbench");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "--quiet",
      "--no-gpg-sign",
      "-m",
      "Fixture",
    );
    const tip = git("rev-parse", "HEAD");
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const tool of ["git", "mktemp", "cp", "rm", "mkdir"]) {
      const location = spawnSync("sh", ["-c", 'command -v "$1"', "locate-tool", tool], { encoding: "utf8" });
      assert.equal(location.status, 0, location.stderr);
      symlinkSync(location.stdout.trim(), join(bin, tool));
    }
    for (const [hook, args, input] of [
      ["pre-commit", [], ""],
      ["commit-msg", [".git/COMMIT_EDITMSG"], ""],
      ["pre-push", ["origin"], `refs/heads/main ${tip} refs/heads/main ${"0".repeat(tip.length)}\n`],
      ["post-commit", [], ""],
    ] as const) {
      const result = spawnSync("/bin/bash", [join(distribution, ".githooks", hook), ...args], {
        cwd: root,
        env: { ...process.env, PATH: bin },
        encoding: "utf8",
        input,
      });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /docs\/installations\.md/);
      assert.match(result.stderr, hook === "post-commit" ? /commit saved/ : /requires Workbench on PATH/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("standalone staged gates retain review receipts and verified local collection links", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-standalone-gate-")));
  const invoke = (command: string, ...args: string[]) =>
    spawnSync(command, args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        CI: undefined,
        GITHUB_ACTIONS: undefined,
        GITLAB_CI: undefined,
        GIT_CONFIG_GLOBAL: gitNullConfiguration,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "core.autocrlf",
        GIT_CONFIG_VALUE_0: "false",
        GIT_CONFIG_KEY_1: "core.symlinks",
        GIT_CONFIG_VALUE_1: "true",
      },
    });
  const run = (command: string, ...args: string[]) => {
    const result = invoke(command, ...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  const workbenchResult = (args: string[], node = process.execPath) => {
    const result = invoke(node, join(root, "bin/workbench.mjs"), ...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result;
  };
  const workbench = (...args: string[]) => workbenchResult(args).stdout;
  try {
    for (const path of ["bin", "bundle", ".githooks", ".gitattributes", "skills", "languages", "Makefile"])
      cpSync(join(distribution, path), join(root, path), { recursive: true });
    writeFileSync(join(root, ".node-version"), `${process.versions.node}\n`);
    mkdirSync(join(root, "scripts"));
    // Startup recognizes the verified running SDK without acquiring another installation.
    cpSync(join(distribution, "scripts/native-assets.json"), join(root, "scripts/native-assets.json"));
    mkdirSync(join(root, "scripts/keys"));
    cpSync(join(distribution, "scripts/keys/node.asc"), join(root, "scripts/keys/node.asc"));
    // Git permits an empty template without info/exclude; setup must create it when needed.
    run("git", "init", "-q", "--template=");
    workbench("init", "--hooks", "--no-workbench-collection");
    copyFileSync(
      resolve(import.meta.dirname, "../../../resources/verification/CHARTER.md"),
      join(root, "workbench/CHARTER.md"),
    );
    const config = join(root, "workbench/config.toml");
    setConfiguration(root, "checks.allow_empty", "true", "project");
    workbench("sync");
    run("git", "add", "workbench/CHARTER.md");
    for (const missing of ["workbench/config.toml", "workbench/projects.toml"]) {
      const before = readFileSync(join(root, ".git/index"));
      const incomplete = invoke("git", "hook", "run", "pre-commit");
      assert.notEqual(incomplete.status, 0);
      assert.ok(incomplete.stderr.includes(`${missing} is missing from the staged tree`), incomplete.stderr);
      assert.match(incomplete.stderr, /Unstaged and untracked files are excluded/);
      assert.ok(
        incomplete.stderr
          .trimEnd()
          .split("\n")
          .every((line) => line.length <= 80),
        incomplete.stderr,
      );
      assert.deepEqual(readFileSync(join(root, ".git/index")), before);
      run("git", "add", missing);
    }
    writeFileSync(join(root, ".gitignore"), "/gate-runs\n");
    writeFileSync(
      config,
      readFileSync(config, "utf8") +
        '\n[[check]]\nname="Fixture suite"\nrole="test"\ncommand=["node","-e","require(\\"node:fs\\").appendFileSync(\\"gate-runs\\",\\"passed\\\\n\\")"]\n',
    );
    const source = provider(
      root,
      "company",
      "1",
      ["See the [purpose](../CHARTER.md#purpose) and [details](ADR-00/details.md#details)."],
      "public",
      { "details.md": "# Details\n\nCollection supporting material.\n" },
      "# Purpose\n\nCollection context.\n",
    );
    await installSelectedCollections(root, [{ source: source.directory, sha256: source.pin.sha256 }], {
      scope: "local",
    });
    const localCollections = join(root, "workbench/.local-collections");
    approveLocalPolicy(localCollections, "company", reviewLocalPolicy(localCollections, "company").digest, true);
    acknowledgePolicyCompatibility(root, policyCompatibility(root).digest, true);
    run("git", "add", ".");
    reviewStagedFixture(root);
    workbench("pre-commit");
    const sameNode =
      process.platform === "win32"
        ? process.execPath.replace(/\.exe$/i, (extension) => (extension === ".exe" ? ".EXE" : ".exe"))
        : process.execPath;
    assert.match(workbenchResult(["pre-commit"], sameNode).stderr, /Reused successful gate: 1\/1/);
    assert.equal(readFileSync(join(root, "gate-runs"), "utf8"), "passed\n");
    const digest = required(
      /Review digest: ([a-f0-9]{64})/.exec(workbench("review")),
      'Expected fixture value: /Review digest: ([a-f0-9]{64})/.exec(workbench("review"))',
    )[1];
    const unapproved = invoke("git", "hook", "run", "pre-commit");
    assert.notEqual(unapproved.status, 0);
    assert.match(unapproved.stderr, /human review/);
    approveReview(root, required(digest, "Expected fixture value"), true);
    const checked = invoke("git", "hook", "run", "pre-commit");
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    assert.match(checked.stdout + checked.stderr, /Reused successful gate: 1\/1/);
    // Review the index while structural validation uses its snapshot, independent of unstaged edits.
    writeFileSync(config, "invalid TOML [\n");
    const repeated = invoke("git", "hook", "run", "pre-commit");
    assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
    assert.match(repeated.stdout + repeated.stderr, /Reused successful gate: 1\/1/);
    assert.equal(readFileSync(join(root, "gate-runs"), "utf8"), "passed\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the gate checks inherited conflict markers with the staged path attributes", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-marker-size-"));
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: root, encoding: "utf8" });
  const git = (...args: string[]) => {
    const result = run("git", args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    git("init", "--quiet");
    for (const dir of ["bin", "workbench"]) mkdirSync(join(root, dir));
    for (const file of ["workbench/config.toml", "workbench/projects.toml", "bin/workbench.mjs"])
      writeFileSync(join(root, file), "");
    writeFileSync(join(root, "guide.md"), "Heading\n=======\n");
    writeFileSync(join(root, ".gitattributes"), "guide.md conflict-marker-size=15\n");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `core.hooksPath=${join(root, "no-hooks")}`,
      "commit",
      "-qm",
      "Fixture",
    );
    const hook = () => run("bash", [join(distribution, ".githooks/pre-commit")]);
    writeFileSync(join(root, ".gitattributes"), "guide.md conflict-marker-size=7\n");
    const allowed = hook();
    assert.equal(allowed.status, 0, allowed.stderr);
    git("add", ".gitattributes");
    const blocked = hook();
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /guide.md:2: leftover conflict marker/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

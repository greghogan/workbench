import { required } from "../../../src/core/runtime/invariants.ts";
import { collectionOriginals, stageCollectionSubmodules } from "../../../src/core/collections/collection-git.ts";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { updateWorkbench } from "../../../src/core/distribution/update.ts";
import { preflightUpdateState } from "../../../src/core/distribution/update-prepare.ts";
import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { defaultReviewPolicy } from "../../../src/core/configuration/config-schema.ts";
import { readToolPin } from "../../../src/core/distribution/launcher-identity.js";
import { synchronize } from "../../../src/core/records/sync.ts";
import { reconcileCollection } from "../../../src/core/collections/collection-reconcile.ts";
import { readConfig } from "../../../src/core/projects/project-configuration.ts";
import { distribution, consumer, provider, git } from "../../fixtures/adoption.mjs";
import { writeManagedWorkbench } from "../../fixtures/managed-workbench.mjs";
import { archiveInstallationEnvironment } from "../../../src/core/distribution/distribution-identity.ts";
import { checkInstalledServiceStart } from "../../../src/core/distribution/installed-release.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
  process.exitCode = 0;
});

test("an installed release update blocks new manual listeners while preserving managed restart", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-service-update-"));
  temporary.push(root);
  const installation = join(root, ".workbench-installation");
  const active = "a".repeat(64),
    previous = "b".repeat(64);
  const releases = join(installation, "releases");
  for (const digest of [active, previous]) mkdirSync(join(releases, digest), { recursive: true });
  writeFileSync(join(installation, "active.json"), JSON.stringify({ version: 1, sha256: active, previous }));
  vi.stubEnv(archiveInstallationEnvironment, installation);
  const current = join(releases, active),
    lock = installation + ".lock";
  checkInstalledServiceStart(current, false);
  mkdirSync(lock);
  expect(() => {
    checkInstalledServiceStart(current, false);
  }).toThrow(/release change is in progress/);
  checkInstalledServiceStart(current, true);
  expect(() => {
    checkInstalledServiceStart(join(releases, previous), true);
  }).toThrow(/active installed Workbench/);
  rmSync(lock, { recursive: true });
  checkInstalledServiceStart(current, false);
});
async function fixture() {
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  const root = await consumer();
  temporary.push(root);
  setConfiguration(root, "checks.allow_empty", "true");
  setConfiguration(root, "tool.repository", "https://forge.example/team/workbench.git");
  setConfiguration(root, "tool.revision", "a".repeat(40));
  setConfiguration(root, "skills.enabled", JSON.stringify(["workbench-adopt"]), "global");
  synchronize(root);
  // Consumers may deliberately ignore harness links; executable updates must preserve that choice.
  const exclude = join(root, ".git/info/exclude");
  writeFileSync(exclude, readFileSync(exclude, "utf8") + "\n.claude/\n");
  writeManagedWorkbench(
    { repository: "https://forge.example/team/workbench.git", revision: "b".repeat(40) },
    `import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
if(process.env.FAIL_TARGET==='1') process.exit(7);
const command=process.argv.slice(2);
const env={...process.env};
if(env.TEST_TARGET_DISTRIBUTION) env.WORKBENCH_DISTRIBUTION_ROOT=env.TEST_TARGET_DISTRIBUTION;
const executable=env.TEST_TARGET_DISTRIBUTION ? ${JSON.stringify(join(distribution, "bundle/main.cjs"))} : ${JSON.stringify(join(distribution, "bin/workbench.mjs"))};
const child=spawnSync(process.execPath,[executable,...command],{stdio:'inherit',env});
if(child.status===0 && command[0]==='update-prepare') {
 const catalog=join(env.WORKBENCH_PROJECT_ROOT,'workbench/.skill-catalog.json');
 if(env.TEST_BAD_SKILL_CATALOG) writeFileSync(catalog,env.TEST_BAD_SKILL_CATALOG);
 if(env.TEST_CATALOG_CAPTURE) writeFileSync(env.TEST_CATALOG_CAPTURE,readFileSync(catalog));
}
process.exit(child.status??1);`,
  );
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "Fixture");
  return root;
}

test("executable updates validate an isolated checkout and leave a reviewable unstaged pin change", async () => {
  const root = await fixture(),
    index = git(root, "write-tree");
  rmSync(join(root, ".claude/skills/workbench-adopt"));
  await updateWorkbench(root, "b".repeat(40));
  expect(required(readToolPin(root), "Expected fixture value: readToolPin(root)").revision).toBe("b".repeat(40));
  expect(git(root, "write-tree")).toBe(index);
  expect(git(root, "diff", "--name-only")).toContain("workbench/config.toml");
  expect(existsSync(join(root, ".workbench/bin"))).toBe(false);
  expect(git(root, "ls-files", ".claude")).toBe("");
  expect(existsSync(join(root, ".claude/skills/workbench-adopt/SKILL.md"))).toBe(true);
});

test("an executable update previews effective review defaults from the two releases", async () => {
  const root = await fixture();
  const repository = "https://forge.example/team/workbench.git";
  const targetDefault = defaultReviewPolicy.changes;
  const previousDefault = !targetDefault;
  writeManagedWorkbench(
    { repository, revision: "a".repeat(40) },
    `const [command, action, option, scope, project] = process.argv.slice(2);
if (command !== 'config' || action !== 'get' || scope !== '--scope' || project !== 'project') process.exit(1);
if (option === 'review.serialized_tasks') console.log('false');
else if (option === 'review.changes') console.log('${String(previousDefault)}');
else if (option === 'review.task_approvals') console.log('${String(defaultReviewPolicy.task_approvals)}');
else process.exit(1);`,
  );
  setConfiguration(root, "review.tasks", "false");
  git(root, "add", "workbench/config.toml");
  git(root, "commit", "-qm", "Select project review settings");
  const index = git(root, "write-tree");
  const result = spawnSync(
    process.execPath,
    [join(distribution, "bundle/main.cjs"), "update", "b".repeat(40), "--plan"],
    {
      cwd: root,
      env: process.env,
      encoding: "utf8",
    },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain(
    `review.changes: ${String(previousDefault)} → ${String(targetDefault)} (release default)`,
  );
  expect(result.stdout).toContain("review.tasks: false (project setting)");
  expect(result.stdout).toContain("review.signed_commits: previous value unavailable → false (release default)");
  expect(result.stdout).not.toContain("review.task_approvals:");
  expect(result.stdout).not.toContain("review.serialized_tasks:");
  expect(readToolPin(root)?.revision).toBe("a".repeat(40));
  expect(git(root, "write-tree")).toBe(index);
  expect(git(root, "status", "--porcelain")).toBe("");
});

test("updating an older pin installs the companion for an unchanged released pre-push hook", async () => {
  const root = await fixture();
  const repository = "https://forge.example/team/workbench.git";
  const previous = writeManagedWorkbench({ repository, revision: "a".repeat(40) }, "");
  for (const path of ["languages", "skills", ".githooks"])
    cpSync(join(distribution, path), join(previous.directory, path), { recursive: true });
  const oldHook = "#!/usr/bin/env bash\nexit 0\n";
  writeFileSync(join(previous.directory, ".githooks/pre-push"), oldHook);
  rmSync(join(previous.directory, ".githooks/push-destination.mjs"));
  mkdirSync(join(root, ".githooks"), { recursive: true });
  writeFileSync(join(root, ".githooks/pre-push"), oldHook);
  git(root, "add", ".githooks/pre-push");
  git(root, "commit", "--quiet", "-m", "Older release hook");
  const index = git(root, "write-tree");
  // The invoking release differs from both the old pin and the upgrade target.
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  vi.stubEnv("TEST_TARGET_DISTRIBUTION", distribution);
  await updateWorkbench(root, "b".repeat(40), true);
  expect(readToolPin(root)?.revision).toBe("a".repeat(40));
  expect(readFileSync(join(root, ".githooks/pre-push"), "utf8")).toBe(oldHook);

  await updateWorkbench(root, "b".repeat(40));
  expect(readToolPin(root)?.revision).toBe("b".repeat(40));
  expect(git(root, "write-tree")).toBe(index);
  expect(readFileSync(join(root, ".githooks/pre-push"))).toEqual(
    readFileSync(join(distribution, ".githooks/pre-push")),
  );
  const helper = ".githooks/push-destination.mjs";
  expect(readFileSync(join(root, helper), "utf8")).toEqual(
    readFileSync(join(distribution, helper), "utf8").split("//# sourceMappingURL=")[0],
  );
});

test("a failed target executable leaves records, pin and index unchanged", async () => {
  const root = await fixture(),
    before = readFileSync(join(root, "workbench/config.toml")),
    index = git(root, "write-tree");
  vi.stubEnv("FAIL_TARGET", "1");
  await expect(updateWorkbench(root, "b".repeat(40))).rejects.toThrow(/preparation failed/);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(before);
  expect(git(root, "write-tree")).toBe(index);
});

test("target preparation checks real checkout receipts before applying an executable update", async () => {
  const root = await fixture(),
    pin = readFileSync(join(root, "workbench/config.toml")),
    index = git(root, "write-tree"),
    receipt = join(root, ".git/workbench/agent-reviews.json"),
    contents = '{"version":1,"reviews":[]}\n';
  mkdirSync(join(root, ".git/workbench"), { recursive: true });
  writeFileSync(receipt, contents);
  expect(() => {
    preflightUpdateState(root);
  }).toThrow(/local review or task state.*pin is unchanged/);
  await expect(updateWorkbench(root, "b".repeat(40))).rejects.toThrow(/preparation failed/);
  expect(readFileSync(receipt, "utf8")).toBe(contents);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(pin);
  expect(git(root, "write-tree")).toBe(index);
});

test("an exact installed target prepares and synchronizes an executable update without npm acquisition", async () => {
  const root = await fixture(),
    target = realpathSync(mkdtempSync(join(tmpdir(), "workbench-installed-update-"))),
    index = git(root, "write-tree");
  temporary.push(target);
  cpSync(join(distribution, "skills"), join(target, "skills"), { recursive: true });
  cpSync(join(distribution, "languages"), join(target, "languages"), { recursive: true });
  mkdirSync(join(target, "bin"));
  writeFileSync(
    join(target, "workbench-source.json"),
    JSON.stringify({
      schema_version: 1,
      repository: "https://forge.example/team/workbench.git",
      revision: "b".repeat(40),
    }),
  );
  writeFileSync(
    join(target, "bin/workbench.mjs"),
    `import ${JSON.stringify(pathToFileURL(join(distribution, "bundle/main.cjs")).href)};\n`,
  );
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", target);
  vi.stubEnv("FAIL_TARGET", "1");
  await updateWorkbench(root, "b".repeat(40));
  expect(readToolPin(root)?.revision).toBe("b".repeat(40));
  expect(git(root, "write-tree")).toBe(index);
  expect(realpathSync(join(root, ".claude/skills/workbench-adopt"))).toBe(
    join(target, "skills/workflows/workbench-adopt"),
  );
});

test("updates refuse dirty checkouts and invalid moving revisions without discarding work", async () => {
  const root = await fixture();
  const pending = join(root, "pending.txt");
  writeFileSync(pending, "preserve me");
  await expect(updateWorkbench(root, "b".repeat(40))).rejects.toThrow(/clean/);
  await expect(updateWorkbench(root, "main")).rejects.toThrow(/immutable/);
  expect(readFileSync(pending, "utf8")).toBe("preserve me");
  expect(required(readToolPin(root), "Expected fixture value: readToolPin(root)").revision).toBe("a".repeat(40));
});

test("executable updates preserve independently selected collection originals and adaptations", async () => {
  const root = await fixture(),
    source = provider(root);
  reconcileCollection(root, source.directory, { commit: source.commit, sha256: source.pin.sha256 });
  const policy = join(root, "workbench/collections/company/decisions/ADR-00.md");
  writeFileSync(policy, readFileSync(policy, "utf8").replace("bounded retry", "project retry"));
  synchronize(root);
  stageCollectionSubmodules(
    root,
    required(
      required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
      "Expected fixture value",
    ),
  );
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "Adopt policy");
  const original = collectionOriginals(
    root,
    required(
      required(
        required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
        "Expected fixture value: readConfig(root).collections.sources",
      )[0],
      "Expected fixture value",
    ),
  ).files.get("workbench/decisions/ADR-00.md");
  await updateWorkbench(root, "b".repeat(40));
  expect(
    required(
      required(
        required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
        "Expected fixture value: readConfig(root).collections.sources",
      )[0],
      "Expected fixture value: readConfig(root).collections.sources[0]",
    ).revision,
  ).toBe("1");
  expect(readFileSync(policy, "utf8")).toContain("project retry");
  expect(
    collectionOriginals(
      root,
      required(
        required(
          required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
          "Expected fixture value: readConfig(root).collections.sources",
        )[0],
        "Expected fixture value",
      ),
    ).files.get("workbench/decisions/ADR-00.md"),
  ).toEqual(original);
});

test("an executable update reports each skill change once and refreshes links to the target distribution", async () => {
  const root = await fixture();
  const target = realpathSync(mkdtempSync(join(tmpdir(), "workbench-target-skills-")));
  temporary.push(target);
  cpSync(join(distribution, "skills"), join(target, "skills"), { recursive: true });
  cpSync(join(distribution, "languages"), join(target, "languages"), { recursive: true });
  writeFileSync(join(target, "skills/workflows/workbench-adopt/helper.txt"), "Changed supporting instructions.\n");
  rmSync(join(target, "skills/workflows/fix-ci"), { recursive: true });
  cpSync(join(target, "skills/workflows/workbench-adopt"), join(target, "skills/workflows/new-workflow"), {
    recursive: true,
  });
  writeFileSync(
    join(target, "skills/workflows/new-workflow/SKILL.md"),
    "---\nname: new-workflow\ndescription: Newly available workflow.\n---\n",
  );
  vi.stubEnv("TEST_TARGET_DISTRIBUTION", target);
  const capture = join(root, ".git/catalog-capture.json");
  vi.stubEnv("TEST_CATALOG_CAPTURE", capture);
  const result = spawnSync(process.execPath, [join(distribution, "bundle/main.cjs"), "update", "b".repeat(40)], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  for (const kind of ["added", "removed", "changed"])
    expect(result.stdout.split("\n").filter((line) => line.startsWith(`Skills ${kind}:`))).toHaveLength(1);
  expect(result.stdout).toContain("Skills added: new-workflow.");
  expect(result.stdout).toContain("Skills removed: fix-ci.");
  expect(result.stdout).toContain("Skills changed: workbench-adopt.");
  expect(
    (JSON.parse(readFileSync(capture, "utf8")) as Record<string, unknown>[]).every(
      (entry) => Object.keys(entry).sort().join(",") === "digest,name",
    ),
  ).toBe(true);
  expect(realpathSync(join(root, ".agents/skills/workbench-adopt"))).toBe(
    join(target, "skills/workflows/workbench-adopt"),
  );
  expect(existsSync(join(root, ".agents/skills/new-workflow"))).toBe(false);
});

test("malformed target skill catalogs are rejected before changing the project pin or index", async () => {
  const root = await fixture();
  const original = readFileSync(join(root, "workbench/config.toml"));
  const index = git(root, "write-tree");
  vi.stubEnv("TEST_BAD_SKILL_CATALOG", "null");
  await expect(updateWorkbench(root, "b".repeat(40))).rejects.toThrow(/prepared skill catalog/);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(original);
  expect(git(root, "write-tree")).toBe(index);
});

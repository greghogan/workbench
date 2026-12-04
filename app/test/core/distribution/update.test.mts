import {
  switchServiceRelease,
  publishReleaseState,
  recordReleaseTransition,
  readReleaseTransition,
  finishReleaseTransition,
  permitManagedServiceStart,
} from "../../../src/core/distribution/release-transition.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { collectionOriginals } from "../../../src/core/collections/collection-snapshots.ts";

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { parse } from "smol-toml";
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
import { managedWorkbench } from "../../../src/core/distribution/managed-workbench.ts";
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
  const root = mkdtempSync(join(realpathSync(tmpdir()), "workbench-service-update-"));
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
  const installed = writeManagedWorkbench(
    { repository: "https://forge.example/team/workbench.git", revision: "b".repeat(40) },
    `import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
if(process.env.FAIL_TARGET==='1') process.exit(7);
const command=process.argv.slice(2);
if(process.env.FAIL_SYNC && command[0]==='sync') process.exit(7);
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
  cpSync(join(distribution, "skills"), join(installed.directory, "skills"), { recursive: true });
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

test("a pin-only switch preserves dirty project files, policy and index and requires an installed target", async () => {
  const root = await fixture(),
    index = git(root, "write-tree");
  const config = join(root, "workbench/config.toml");
  const before = readFileSync(config, "utf8") + "\n# pending project edit\n";
  writeFileSync(config, before);
  writeFileSync(join(root, "notes.txt"), "do not sync");
  vi.stubEnv("FAIL_SYNC", "1");
  await expect(updateWorkbench(root, "f".repeat(40), { pinOnly: true })).rejects.toThrow(/Install the target/);
  expect(readFileSync(config, "utf8")).toBe(before);
  await updateWorkbench(root, "b".repeat(40), { pinOnly: true });
  expect(realpathSync(join(root, ".agents/skills/workbench-adopt"))).toBe(
    join(
      realpathSync(required(managedWorkbench(required(readToolPin(root), "Updated pin")), "Installed pin").directory),
      "skills/workflows/workbench-adopt",
    ),
  );
  expect(readFileSync(config, "utf8")).toBe(before.replace("a".repeat(40), "b".repeat(40)));
  expect(git(root, "write-tree")).toBe(index);
  expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("do not sync");
});

test("a failed synchronization can be retried without reapplying the update", async () => {
  const root = await fixture(),
    index = git(root, "write-tree");
  vi.stubEnv("FAIL_SYNC", "1");
  await expect(updateWorkbench(root, "b".repeat(40))).rejects.toThrow(/applied.*workbench sync/);
  expect(readToolPin(root)?.revision).toBe("b".repeat(40));
  process.exitCode = 0;
  const edit = join(root, "notes.txt");
  writeFileSync(edit, "kept");
  const result = spawnSync(process.execPath, [join(distribution, "bundle/main.cjs"), "sync"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(edit, "utf8")).toBe("kept");
  expect(git(root, "write-tree")).toBe(index);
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
    [join(distribution, "bundle/main.cjs"), "update", "b".repeat(40), "--plan", "--diff"],
    {
      cwd: root,
      env: process.env,
      encoding: "utf8",
    },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("diff --git");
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
  await updateWorkbench(root, "b".repeat(40), { plan: true });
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

const priorPackage = process.env.WORKBENCH_TEST_PRIOR_PACKAGE;
const releaseLanguages = priorPackage
  ? (parse(readFileSync(join(priorPackage, "languages/index.toml"), "utf8")) as { languages: string[] }).languages
  : [];
if (priorPackage)
  for (const language of releaseLanguages) {
    test(
      "migrate a previous " + language + " starter without regenerating its application",
      async () => {
        await fixture();
        const root = realpathSync(mkdtempSync(join(tmpdir(), "prior-" + language + "-")));
        temporary.push(root);
        git(root, "init", "--quiet");
        const previous = priorPackage;

        const init = spawnSync(
          process.execPath,
          [
            join(previous, "bundle/main.cjs"),
            "init",
            root,
            "--language",
            language,
            "--root",
            "application",
            "--no-workbench-collection",
          ],
          {
            cwd: root,
            env: { ...process.env, WORKBENCH_DISTRIBUTION_ROOT: previous, WORKBENCH_PROJECT_ROOT: root },
            encoding: "utf8",
          },
        );
        expect(init.status, init.stderr).toBe(0);
        setConfiguration(root, "tool.repository", "https://forge.example/team/workbench.git");
        setConfiguration(root, "tool.revision", "a".repeat(40));
        writeFileSync(join(root, ".git/info/exclude"), "/.claude/\n/.agents/skills/\n");
        const edit = join(root, "application", "consumer-notes.md");
        writeFileSync(edit, "Consumer owned.\n");
        git(root, "add", "--all");
        git(root, "commit", "-qm", "Previous language starter");
        vi.stubEnv("WORKBENCH_OFFLINE", "1");
        await updateWorkbench(root, "b".repeat(40));
        expect(git(root, "diff", "--name-only", "HEAD", "--", "application")).toBe("");
        expect(git(root, "ls-files", "--others", "--exclude-standard", "--", "application")).toBe("");
        expect(readFileSync(edit, "utf8")).toContain("Consumer owned");
        expect(readToolPin(root)?.revision).toBe("b".repeat(40));
        // Start the upgraded CLI offline in the consumer, through real check selection.
        for (const args of [["validate"], ["check", "--list", "--stage", "commit"]]) {
          const smoke = spawnSync(process.execPath, [join(distribution, "bundle/main.cjs"), ...args], {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, WORKBENCH_PROJECT_ROOT: root, WORKBENCH_DISTRIBUTION_ROOT: distribution },
          });
          expect(smoke.status, smoke.stderr).toBe(0);
          if (args[0] === "check") expect(smoke.stdout.trim()).not.toBe("");
        }
      },
      90000,
    );
  }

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
  await reconcileCollection(root, source.directory, { commit: source.commit, sha256: source.pin.sha256 });
  const policy = join(root, "workbench/collections/company/decisions/ADR-00.md");
  writeFileSync(policy, readFileSync(policy, "utf8").replace("bounded retry", "project retry"));
  synchronize(root);
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "Adopt policy");
  const hook = join(root, ".githooks/pre-push");
  mkdirSync(join(root, ".githooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\n# project hook\n");
  git(root, "add", ".githooks/pre-push");
  git(root, "commit", "-qm", "Customize hook");
  const linked = realpathSync(mkdtempSync(join(tmpdir(), "wb-linked-worktree-")));
  temporary.push(linked);
  git(root, "worktree", "add", "-q", "--detach", linked);
  const original = collectionOriginals(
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
      required(
        required(
          required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
          "Expected fixture value: readConfig(root).collections.sources",
        )[0],
        "Expected fixture value",
      ),
    ).files.get("workbench/decisions/ADR-00.md"),
  ).toEqual(original);
  expect(readToolPin(linked)?.revision).toBe("a".repeat(40));
  expect(readFileSync(hook, "utf8")).toContain("project hook");
  const next = provider(root, "company", "2", ["Use a bounded retry budget.", "Log each recovery."]);
  await reconcileCollection(root, next.directory, { commit: next.commit, sha256: next.pin.sha256 }, "company");
  expect(readToolPin(root)?.revision).toBe("b".repeat(40));
  expect(readConfig(root).collections?.sources?.[0]?.revision).toBe("2");
  expect(readFileSync(policy, "utf8")).toContain("project retry");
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

test.each(["stop", "idle", "select", "start"] as const)(
  "release activation preserves recovery after cancellation during %s",
  async (phase) => {
    const events: string[] = [];
    const owner = new AbortController();
    const record = (step: string) => {
      events.push(step);
      if (step === phase) {
        owner.abort();
        throw new Error("interrupted");
      }
    };
    await expect(
      switchServiceRelease(
        {
          launcher: "launcher",
          previous: "old",
          replacement: "new",
          begin: () => {
            record("receipt");
          },
          select: () => {
            record("select");
          },
          restore: () => {
            record("restore");
          },
          finishRestoration: () => {
            record("clear");
          },
          permitManagedServiceStart: (enabled) => {
            record(enabled ? "permit" : "deny");
          },
        },
        { manager: "launchd", scope: "system", path: "/service", digest: "a".repeat(64) },
        {
          stop: () => {
            record("stop");
          },
          assertIdle: () => {
            record("idle");
          },
          start: () => {
            record("start");
          },
          signal: owner.signal,
          managedStart: true,
        },
      ),
    ).rejects.toThrow("interrupted");
    const lifecycle = ["receipt", "stop", "idle", "select", "permit", "start"];
    expect(events).toEqual(lifecycle.slice(0, lifecycle.indexOf(phase) + 1));
  },
);

test.each(["systemd", "launchd", "scm", "task-scheduler"] as const)(
  "failed startup restores and verifies the previous %s release before clearing recovery",
  async (manager) => {
    const events: string[] = [];
    const note = (event: string) => {
      events.push(event);
    };
    const managedStart = manager === "launchd" || manager === "task-scheduler";
    await expect(
      switchServiceRelease(
        {
          launcher: "launcher",
          previous: "old",
          replacement: "new",
          begin: () => {
            note("record");
          },
          select: () => {
            note("select");
          },
          restore: () => {
            note("restore");
          },
          finishRestoration: () => {
            note("clear");
          },
          permitManagedServiceStart: (enabled) => {
            note(enabled ? "permit" : "deny");
          },
        },
        { manager, scope: manager === "task-scheduler" ? "user" : "system", path: "/service", digest: "a".repeat(64) },
        {
          stop: () => {
            note("stop");
          },
          assertIdle: () => {
            note("idle");
          },
          managedStart,
          start: (release, restoring) => {
            note(release);
            if (!restoring) throw new Error("startup failed");
          },
        },
      ),
    ).rejects.toThrow("startup failed");
    expect(events).toEqual([
      "record",
      "stop",
      "idle",
      "select",
      ...(managedStart ? ["permit"] : []),
      "new",
      ...(managedStart ? ["deny"] : []),
      "stop",
      "restore",
      ...(managedStart ? ["permit"] : []),
      "old",
      "clear",
    ]);
  },
);

test("failed activation retains on-disk recovery evidence until the restored executable starts", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "activation-"));
  temporary.push(root);
  const launcher = join(root, "launcher"),
    pointer = join(root, "current.json"),
    receipt = join(root, "update.json");
  const previous = "a".repeat(64),
    replacement = "b".repeat(64);
  const old = JSON.stringify({ version: 1, sha256: previous }),
    next = JSON.stringify({ version: 1, sha256: replacement, previous });
  const registration = {
    manager: "launchd" as const,
    scope: "system" as const,
    path: join(root, "unit"),
    digest: "c".repeat(64),
  };
  publishReleaseState(pointer, old, undefined, 0o600);
  const transition = {
    launcher,
    previous,
    replacement,
    begin: () => {
      recordReleaseTransition(receipt, old, next, registration);
    },
    select: () => {
      publishReleaseState(pointer, next, Buffer.from(old), 0o600);
    },
    restore: () => {
      publishReleaseState(pointer, old, Buffer.from(next), 0o600);
    },
    finishRestoration: () => {
      finishReleaseTransition(receipt);
    },
    permitManagedServiceStart: (allowed: boolean) => {
      permitManagedServiceStart(receipt, allowed);
    },
  };
  const observed: string[] = [];
  await expect(
    switchServiceRelease(transition, registration, {
      managedStart: true,
      stop: vi.fn(),
      assertIdle: vi.fn(),
      start: (version, restoring) => {
        const pending = readReleaseTransition(receipt);
        expect(pending).toMatchObject({ before: old, after: next, service: registration, launchdMayStart: true });
        expect(JSON.parse(readFileSync(pointer, "utf8"))).toMatchObject({ sha256: version });
        observed.push(version);
        if (!restoring) throw new Error("Candidate startup failed");
      },
    }),
  ).rejects.toThrow("Candidate startup failed");
  expect(observed).toEqual([replacement, previous]);
  expect(readReleaseTransition(receipt)).toBeUndefined();
  expect(readFileSync(pointer, "utf8")).toBe(old);
});

test("upgrade preview identifies incompatible unpublished, staged and working task versions without editing them", async () => {
  const root = await fixture();
  const dir = join(root, "workbench/tasks");
  mkdirSync(dir, { recursive: true });
  const path = "workbench/tasks/TSK-01.md";
  const version = (n: number) =>
    "---\nstatus: Accepted\nreview_records: [demo:ADR-" + String(n) + "]\n---\n\n# TSK-1: Example\n";
  writeFileSync(join(root, path), version(1));
  git(root, "add", path);
  git(root, "commit", "-qm", "Deliver task");
  const commit = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, path), version(2));
  git(root, "add", path);
  writeFileSync(join(root, path), version(3));
  const index = git(root, "write-tree");
  await expect(updateWorkbench(root, "b".repeat(40), { plan: true })).rejects.toThrow(
    new RegExp("working copy:" + path + ".*review_records[\\s\\S]+index:" + path + "[\\s\\S]+" + commit + ":" + path),
  );
  expect(git(root, "write-tree")).toBe(index);
  expect(readFileSync(join(root, path), "utf8")).toBe(version(3));
});

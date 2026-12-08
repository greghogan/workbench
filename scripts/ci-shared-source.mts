import assert from "node:assert/strict";
import { chmodSync, closeSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { ciCoverageEnvironment } from "../app/src/core/execution/ci/support/ci-reports.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import type { CheckResult } from "../app/src/core/execution/checks/check-report.ts";

import { sharedSourceRoots } from "./ci-diagnostic-groups.mts";

const [applicationRoot, php] = sharedSourceRoots;

async function sourcePaths(root: string, probe: string): Promise<string[]> {
  const inventory = await executeCI("git", ["ls-files", "-z"], { cwd: root, capture: true });
  const paths = new Set([probe]);
  for (const entry of inventory.split("\0").filter(Boolean)) {
    for (let path = resolve(root, entry); path !== root && !paths.has(path); path = dirname(path)) paths.add(path);
  }
  paths.add(root);
  return [...paths].filter((path) => {
    const info = lstatSync(path, { throwIfNoEntry: false });
    return info && !info.isSymbolicLink();
  });
}

/** Protect the disposable runner checkout while leaving prepared dependencies available to checks. */
async function withReadOnlySource(root: string, probe: string, reports: string, action: () => Promise<void>) {
  const cleanup: (() => void | Promise<void>)[] = [];
  let failure: unknown;
  try {
    const paths = await sourcePaths(root, probe);
    if (process.platform === "win32") {
      const inventory = join(reports, "read-only-paths.json");
      const state = join(reports, "read-only-permissions.jsonl");
      writeAtomic(inventory, JSON.stringify(paths));
      writeFileSync(state, "", { flag: "wx" });
      const shell = join(
        required(process.env.SystemRoot, "Windows SystemRoot is unavailable"),
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      const args = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(root, "scripts/ci-shared-source-permissions.ps1"),
        "-Inventory",
        inventory,
        "-State",
        state,
      ];
      cleanup.push(async () => {
        await executeCI(shell, [...args, "-Restore"]);
        rmSync(state);
      });
      await executeCI(shell, args);
    } else if (process.platform === "darwin") {
      for (const path of paths) {
        const mode = lstatSync(path).mode & 0o7777;
        chmodSync(path, mode & ~0o222);
        cleanup.push(() => {
          chmodSync(path, mode);
        });
      }
    } else throw new Error("Shared-source diagnostics require macOS or Windows");
    await action();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(cleanup.reverse(), failure);
  }
}

function mustDeny(label: string, operation: () => unknown) {
  assert.throws(operation, { code: /^(EACCES|EPERM|EROFS)$/ }, `Checkout allowed ${label}`);
}

function runsOverlap(left: CheckResult, right: CheckResult): boolean {
  return Boolean(
    left.started &&
    left.finished &&
    right.started &&
    right.finished &&
    Date.parse(left.started) < Date.parse(right.finished) &&
    Date.parse(right.started) < Date.parse(left.finished),
  );
}

export async function qualifySharedSource(root: string, reports: string): Promise<void> {
  if (process.env.WORKBENCH_EXTENDED_DISPOSABLE_HOST !== "1")
    throw new Error("Shared-source diagnostics require a disposable hosted runner checkout");
  const cli = join(root, "bin/workbench.mjs");
  const roots = sharedSourceRoots;
  const paths = roots.flatMap((path) => ["--path", path]);
  const report = join(reports, "shared-source.json");
  const env = {
    ...process.env,
    ...ciCoverageEnvironment(root, reports),
    GIT_OPTIONAL_LOCKS: "0",
    WORKBENCH_MAX_JOBS: "2",
  };
  const workbench = (...args: string[]) => executeCI(process.execPath, [cli, ...args], { cwd: root, env });
  await workbench("project", "add", ".");
  for (const path of roots) await workbench("tools", "install", "--path", path, "--exclude-tool", "miri");
  await workbench("prepare", "--environment", "native", ...paths);

  const probe = join(root, `.workbench-readonly-probe-${randomUUID()}`);
  const other = `${probe}.new`;
  const cleanup = () => {
    for (const path of [probe, other]) rmSync(path, { force: true });
  };
  writeFileSync(probe, "shared source\n", { flag: "wx" });
  let failure: unknown;
  try {
    await withReadOnlySource(root, probe, reports, async () => {
      assert.equal(readFileSync(probe, "utf8"), "shared source\n");
      mustDeny("opening tracked source for writes", () => {
        closeSync(openSync(join(root, "LICENSE"), "r+"));
      });
      mustDeny("creating a file", () => {
        writeFileSync(other, "unexpected", { flag: "wx" });
      });
      mustDeny("renaming a file", () => {
        renameSync(probe, other);
      });
      mustDeny("deleting a file", () => {
        rmSync(probe);
      });
      console.log("Read-only checkout verified. Running application and PHP tests through one check gate.");
      await workbench(
        "check",
        "--stage",
        "ci",
        "--environment",
        "native",
        "--role",
        "test",
        "--no-cache",
        "--report",
        report,
        ...paths,
      );
    });
    await executeCI("git", ["diff", "--exit-code", "HEAD", "--"], { cwd: root });
    const result = JSON.parse(readFileSync(report, "utf8")) as { runs: { checks: CheckResult[] }[] };
    const checks = result.runs.flatMap((run) => run.checks).filter((check) => check.status === "passed");
    const scope = (check: CheckResult) => relative(root, resolve(root, check.root)).replaceAll("\\", "/") || ".";
    const app = checks.find((check) => check.role === "test" && scope(check) === applicationRoot);
    const example = checks.find((check) => check.role === "test" && scope(check) === php);
    if (!app || !example) throw new Error("Both the application and the PHP example must pass their tests");
    const parallel = checks.find((check) => scope(check) === php && runsOverlap(app, check));
    if (!parallel) throw new Error("The application and PHP example did not overlap");
    writeAtomic(
      join(reports, "shared-source-overlap.json"),
      JSON.stringify({ application: app, php: parallel }, null, 2) + "\n",
    );
    console.log(`Concurrent execution verified: ${app.name} overlapped ${parallel.name}`);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([cleanup], failure);
  }
}

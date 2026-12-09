import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { ciCoverageEnvironment } from "../app/src/core/execution/ci/support/ci-reports.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import type { CheckResult } from "../app/src/core/execution/checks/check-report.ts";

import { sharedSourceRoots } from "./ci-diagnostic-groups.mts";

const [applicationRoot, php] = sharedSourceRoots;

async function stageCheckout(source: string, workspace: string, reports: string) {
  const revision = (await executeCI("git", ["rev-parse", "HEAD"], { cwd: source, capture: true })).trim();
  await executeCI("git", ["clone", "--quiet", "--shared", "--no-checkout", "--", source, workspace]);
  await executeCI("git", ["checkout", "--quiet", "--detach", revision], { cwd: workspace });
  await executeCI(process.execPath, ["scripts/setup-development.mjs", "--build-only"], {
    cwd: workspace,
    env: { ...process.env, PNPM_CONFIG_STORE_DIR: join(dirname(reports), "workbench-source", "pnpm") },
  });
}

async function qualifyMacSource(source: string, reports: string) {
  const scratch = mkdtempSync(join(dirname(reports), "workbench-shared-source-"));
  const mountpoint = join(scratch, "volume");
  const workspace = join(mountpoint, "source");
  const image = join(scratch, "source.sparseimage");
  let attached = false;
  let failure: unknown;
  const attach = async (readOnly: boolean) => {
    await executeCI("hdiutil", [
      "attach",
      "-quiet",
      "-nobrowse",
      "-mountpoint",
      mountpoint,
      ...(readOnly ? ["-readonly"] : []),
      image,
    ]);
    attached = true;
  };
  const detach = async () => {
    if (!attached) return;
    await executeCI("hdiutil", ["detach", mountpoint]);
    attached = false;
  };
  try {
    mkdirSync(mountpoint);
    await executeCI("hdiutil", [
      "create",
      "-quiet",
      "-size",
      "8g",
      "-type",
      "SPARSE",
      "-fs",
      "APFS",
      "-volname",
      "WorkbenchSource",
      image,
    ]);
    await attach(false);
    await stageCheckout(source, workspace, reports);
    await qualifyWorkspace(workspace, reports, async () => {
      await detach();
      await attach(true);
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        async () => {
          await detach();
          rmSync(scratch, { recursive: true, force: true });
        },
      ],
      failure,
    );
  }
}

/** Stage the checkout once, then put the disk itself in read-only mode for all check roots. */
async function qualifyWindowsSource(source: string, reports: string, roots: readonly string[]) {
  const started = performance.now();
  const system = join(required(process.env.SystemRoot, "Windows SystemRoot is unavailable"), "System32");
  const letter = required(
    ["Z", "Y", "X", "W", "V", "U", "T", "S"].find((value) => !existsSync(`${value}:\\`)),
    "No free drive for shared source",
  );
  const drive = `${letter}:\\`;
  const scratch = mkdtempSync(join(dirname(reports), "workbench-shared-source-"));
  const image = join(scratch, "source.vhdx");
  const commands = join(scratch, "diskpart.txt");
  const workspace = join(drive, "source");
  const select = `select vdisk file="${image}"`;
  let failure: unknown;
  let nextDiskpart = 0;
  const diskpart = async (...lines: string[]) => {
    const remaining = nextDiskpart - performance.now();
    if (remaining > 0) await delay(remaining);
    writeFileSync(commands, lines.join("\r\n") + "\r\n");
    try {
      await executeCI(join(system, "diskpart.exe"), ["/s", commands], { cwd: scratch });
    } finally {
      // Microsoft requires 15 seconds between separate DiskPart scripts.
      nextDiskpart = performance.now() + 15_000;
    }
  };
  try {
    await diskpart(
      `create vdisk file="${image}" maximum=8192 type=expandable`,
      "attach vdisk",
      "create partition primary",
      "format fs=ntfs quick label=WorkbenchSource",
      `assign letter=${letter}`,
    );
    await stageCheckout(source, workspace, reports);
    await qualifyWorkspace(
      workspace,
      reports,
      async () => {
        await diskpart(select, "detach vdisk", "attach vdisk readonly");
        if (!existsSync(join(workspace, "LICENSE")))
          await diskpart(select, "select partition 1", `assign letter=${letter}`);
      },
      roots,
      started,
    );
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        async () => {
          if (existsSync(image)) await diskpart(select, "detach vdisk noerr");
          rmSync(scratch, { recursive: true, force: true });
        },
      ],
      failure,
    );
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

export async function qualifySharedSource(
  root: string,
  reports: string,
  roots: readonly string[] = sharedSourceRoots,
): Promise<void> {
  if (process.env.WORKBENCH_EXTENDED_DISPOSABLE_HOST !== "1")
    throw new Error("Shared-source diagnostics require a disposable hosted runner checkout");
  if (process.platform === "win32") return qualifyWindowsSource(root, reports, roots);
  if (process.platform !== "darwin") throw new Error("Shared-source diagnostics require macOS or Windows");
  await qualifyMacSource(root, reports);
}

async function qualifyWorkspace(
  root: string,
  reports: string,
  makeReadOnly: () => Promise<void>,
  roots: readonly string[] = sharedSourceRoots,
  started = performance.now(),
) {
  const cli = join(root, "bin/workbench.mjs");
  assert(roots.length && new Set(roots).size === roots.length, "Expected distinct native CI roots");
  console.log(`Qualifying shared read-only source for ${String(roots.length)} roots: ${roots.join(", ")}`);
  const paths = roots.flatMap((path) => ["--path", path]);
  const report = join(reports, "shared-source.json");
  const env = {
    ...process.env,
    ...ciCoverageEnvironment(root, reports),
    GIT_OPTIONAL_LOCKS: "0",
  };
  const workbench = (...args: string[]) => executeCI(process.execPath, [cli, ...args], { cwd: root, env });
  await workbench("project", "add", ".");
  for (const path of roots) await workbench("tools", "install", "--path", path, "--exclude-tool", "miri");
  await workbench("prepare", "--environment", "native", ...paths);

  const probe = join(root, `.workbench-readonly-probe-${randomUUID()}`);
  const other = `${probe}.new`;
  writeFileSync(probe, "shared source\n", { flag: "wx" });
  await makeReadOnly();
  assert.equal(readFileSync(probe, "utf8"), "shared source\n");
  mustDeny("writing an existing file", () => {
    writeFileSync(probe, "unexpected", { flag: "a" });
  });
  mustDeny("creating a file", () => {
    writeFileSync(other, "unexpected", { flag: "wx" });
  });
  mustDeny("renaming a file", () => {
    renameSync(probe, other);
  });
  mustDeny("deleting a file", () => {
    unlinkSync(probe);
  });
  assert.equal(readFileSync(probe, "utf8"), "shared source\n");
  assert(!existsSync(other), "The read-only checkout retained a new file");
  console.log("Read-only checkout verified. Running all selected roots through one check gate.");
  const checkStarted = performance.now();
  try {
    await workbench("check", "--stage", "ci", "--environment", "native", "--no-cache", "--report", report, ...paths);
  } finally {
    const completed = performance.now();
    const timings = {
      roots,
      setupMs: Math.round(checkStarted - started),
      checksMs: Math.round(completed - checkStarted),
      setupAndChecksMs: Math.round(completed - started),
    };
    writeAtomic(join(reports, "shared-source-timings.json"), JSON.stringify(timings, null, 2) + "\n");
    console.log(`Shared-source timings: ${JSON.stringify(timings)}`);
  }
  await executeCI("git", ["--no-optional-locks", "diff", "--exit-code", "HEAD", "--"], { cwd: root });
  const result = JSON.parse(readFileSync(report, "utf8")) as { runs: { checks: CheckResult[] }[] };
  const checks = result.runs.flatMap((run) => run.checks).filter((check) => check.status === "passed");
  const scope = (check: CheckResult) => relative(root, resolve(root, check.root)).replaceAll("\\", "/") || ".";
  const passedRoots = new Set(checks.map(scope));
  for (const root of roots) assert(passedRoots.has(root), `No passing check for ${root}`);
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
}

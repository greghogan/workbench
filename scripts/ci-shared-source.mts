import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

async function withReadOnlyMacSource(root: string, probe: string, action: () => Promise<void>) {
  const cleanup: (() => void)[] = [];
  let failure: unknown;
  try {
    for (const path of await sourcePaths(root, probe)) {
      const mode = lstatSync(path).mode & 0o7777;
      chmodSync(path, mode & ~0o222);
      cleanup.push(() => {
        chmodSync(path, mode);
      });
    }
    await action();
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(cleanup.reverse(), failure);
  }
}

type ReadOnlySource = (probe: string, action: () => Promise<void>) => Promise<void>;

/** Stage the checkout once, then put the disk itself in read-only mode for all check roots. */
async function qualifyWindowsSource(source: string, reports: string) {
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
  const diskpart = async (...lines: string[]) => {
    writeFileSync(commands, lines.join("\r\n") + "\r\n");
    await executeCI(join(system, "diskpart.exe"), ["/s", commands], { cwd: scratch });
  };
  try {
    await diskpart(
      `create vdisk file="${image}" maximum=8192 type=expandable`,
      "attach vdisk",
      "create partition primary",
      "format fs=ntfs quick label=WorkbenchSource",
      `assign letter=${letter}`,
    );
    const revision = (await executeCI("git", ["rev-parse", "HEAD"], { cwd: source, capture: true })).trim();
    await executeCI("git", ["clone", "--quiet", "--shared", "--no-checkout", "--", source, workspace]);
    await executeCI("git", ["checkout", "--quiet", "--detach", revision], { cwd: workspace });
    await executeCI(process.execPath, ["scripts/setup-development.mjs", "--build-only"], {
      cwd: workspace,
      env: { ...process.env, PNPM_CONFIG_STORE_DIR: join(dirname(reports), "workbench-source", "pnpm") },
    });
    const mount = async (readOnly: boolean) => {
      await diskpart(select, "detach vdisk", readOnly ? "attach vdisk readonly" : "attach vdisk");
      if (!existsSync(join(workspace, "LICENSE")))
        await diskpart(select, "select partition 1", `assign letter=${letter}`);
    };
    await qualifyWorkspace(workspace, reports, async (_probe, action) => {
      await mount(true);
      let checkFailure: unknown;
      try {
        await action();
      } catch (error) {
        checkFailure = error;
        throw error;
      } finally {
        await settleCleanup([() => mount(false)], checkFailure);
      }
    });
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

export async function qualifySharedSource(root: string, reports: string): Promise<void> {
  if (process.env.WORKBENCH_EXTENDED_DISPOSABLE_HOST !== "1")
    throw new Error("Shared-source diagnostics require a disposable hosted runner checkout");
  if (process.platform === "win32") return qualifyWindowsSource(root, reports);
  if (process.platform !== "darwin") throw new Error("Shared-source diagnostics require macOS or Windows");
  await qualifyWorkspace(root, reports, (probe, action) => withReadOnlyMacSource(root, probe, action));
}

async function qualifyWorkspace(root: string, reports: string, protect: ReadOnlySource) {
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
    await protect(probe, async () => {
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

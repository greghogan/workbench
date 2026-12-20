import { readProjects } from "../app/src/core/projects/project-configuration.js";
import { artifactPlan, readArtifactCatalog } from "../app/src/core/artifacts/artifact-catalog.js";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { diagnosticError, settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { appendFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ciTargets, groupedCIMatrix } from "../app/src/core/execution/ci/ci-targets.ts";
import { ciMatrix } from "../app/src/core/execution/ci/ci.ts";
import { ciPackageMatrix } from "../app/src/core/execution/ci/ci-packages.ts";
import { executeHostedCISelection } from "../app/src/core/execution/ci/ci-hosted-target.ts";
import { ciDestination } from "../app/src/core/execution/ci/ci-destinations.ts";
import { resolveCIImage, restoreCIImage } from "../app/src/core/execution/ci/ci-images.ts";
import { withPreparedProfile } from "../app/src/core/artifacts/offline-profiles.ts";
import { installContainerTools } from "../app/src/core/toolchains/native/native-tools.ts";
import { withCIJobOwner } from "../app/src/core/execution/ci/ci-workspace.ts";
import { CILifecycle, CIInterrupted, executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import type { CIPhaseTiming } from "../app/src/core/execution/ci/support/ci-results.mjs";
import { qualifyMacosCheckIsolation } from "../app/src/core/execution/checks/check-isolation.ts";
import { readChecks } from "../app/src/core/execution/checks/check-configuration.ts";
import { planChecks } from "../app/src/core/execution/checks/check-plan.ts";
import { CIOperation } from "../app/src/core/execution/ci/support/ci-operations.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { required } from "../app/src/core/runtime/values.mjs";
import { diagnosticDispatch, readDiagnosticDispatch } from "./ci-diagnostic-groups.mts";
import { hostTarget, candidateRevision, readCandidate } from "./ci-candidate-source.mts";
import { runCIEntry } from "./ci-errors.mts";
import { isMainScript } from "./script-entry.mts";
import { createOwnedScratch } from "../app/src/core/runtime/owned-scratch.mjs";
import { runDiagnosticTests } from "./ci-diagnostic-command.mts";

export function planDiagnostic(
  root: string,
  target: string,
  profile: string,
  group: string,
  inputs?: Parameters<typeof diagnosticDispatch>[5],
) {
  const dispatch = diagnosticDispatch(root, target, profile, group, process.env.GITHUB_REPOSITORY, inputs);
  return { ...dispatch, ...prepareDiagnostic(root, dispatch) };
}

function prepareDiagnostic(root: string, plan: ReturnType<typeof readDiagnosticDispatch>) {
  const { target, profile, group } = plan;
  const selected = ciTargets(root).find(
    (item) =>
      item.kind === "native" &&
      item.path === plan.selection.path &&
      `${item.os}-${item.architecture}` === target &&
      item.toolchain === plan.selection.toolchain,
  );
  const kind = plan.operation.kind;
  const roles = kind === "browser" ? ["browser"] : kind === "tests" ? ["test", "coverage"] : [];
  if (!selected || (roles.length && !selected.checks.some(({ role }) => roles.includes(role))))
    throw new Error(`Diagnostic target ${target} and profile ${profile} are not configured for ${group}`);
  let releasePackage: string | undefined;
  let store: string | undefined;
  if (kind === "archive") {
    releasePackage = required(plan.releasePackage, "Missing archive profile");
    const owner = readProjects(root).find((project) => project.path === selected.path)?.id;
    const rows = artifactPlan(readArtifactCatalog(root), {
      profiles: [releasePackage],
      target,
      kinds: ["release"],
      format: "archive",
    });
    if (
      !owner ||
      !rows.length ||
      rows.some((row) => row.definition.owner !== owner || row.platform !== target || row.workspace !== "host")
    )
      throw new Error("Select an archive profile owned by " + selected.path + " for " + target);
    const row = required(rows[0], "Archive profile");
    if (row.builder === "nix" || row.builder === "guix") store = row.builder;
  }
  if (kind === "release") {
    const packages = ciPackageMatrix(root, groupedCIMatrix(ciMatrix(root)).native.include)
      .include.filter(
        (job) =>
          job.builder === "native" &&
          job.os === plan.os &&
          job.architecture === plan.architecture &&
          job.paths.includes(selected.path),
      )
      .flatMap((job) => job.packages);
    const matches = plan.releasePackage ? packages.filter((id) => id === plan.releasePackage) : packages;
    if (matches.length !== 1)
      throw new Error(
        `Select one native CI release package for '${selected.path}' on ${target}. Available: ${packages.join(", ") || "none"}`,
      );
    releasePackage = matches[0];
  }
  let service: string[] | undefined;
  if (kind === "services") {
    const checks = planChecks(root, readChecks(root), {
      path: selected.path,
      environment: "native",
      toolchain: plan.selection.toolchain ?? false,
      role: ["installed-services"],
      extended: true,
      operatingSystem: plan.os,
      architecture: plan.architecture,
    }).sessions.flatMap(({ checks }) => checks.filter(({ role }) => role === "installed-services"));
    if (checks.length !== 1) throw new Error(`Expected one installed-services check for ${target} with ${profile}`);
    service = checks[0]?.command;
  }
  const checks = selected.checks.filter(
    ({ role, ciNetwork, name }) =>
      ciNetwork &&
      (kind === "browser" ? role === "browser" : kind === "project" && (!plan.check || plan.check === name)),
  );
  const focused = kind === "browser" || plan.check !== undefined;
  if ((focused && checks.length !== 1) || (kind === "project" && !checks.length))
    throw new Error(
      `Expected ${focused ? "one" : "at least one"} configured CI check for '${plan.check ?? group}' on '${selected.path}' with ${target} and ${profile}`,
    );
  const check = focused ? checks[0] : undefined;
  const configuredChecks = kind === "project" || kind === "browser" || kind === "setup";
  return { ...plan, selected, focusedCheck: check?.name, configuredChecks, service, releasePackage, store };
}

export { verifyDiagnosticCheck } from "../app/src/core/execution/ci/support/ci-reports.mjs";

async function qualifyWindowsPreparation(
  root: string,
  path: string,
  language: "perl" | "ruby",
  toolchain: string[],
  reports: string,
  signal: AbortSignal,
) {
  const cli = join(root, "bin/workbench.mjs");
  const scratch = createOwnedScratch(tmpdir(), "workbench-preparation");
  const env = { ...process.env };
  delete env.WORKBENCH_PREPARE_HOST_CACHE;
  const run = (label: string, args: string[]) =>
    runDiagnosticTests(process.execPath, [cli, ...args], join(reports, label), signal, {
      env,
      owner: scratch.owner,
      label,
    });
  // The shell sets its own cache environment. Apply qualification paths inside that shell.
  const inShell = (label: string, variable: string, args: string[]) =>
    run(label, ["shell", "--path", path, ...toolchain, "--", "env", variable, process.execPath, ...args]);
  let failure: unknown;
  try {
    await run("register-project", ["project", "add", "."]);
    await run("install-tools", ["tools", "install", "--path", path, ...toolchain]);
    if (language === "perl") {
      const unicode = join(scratch.directory, "Perl café 中文");
      mkdirSync(unicode);
      await inShell("perl-abi-across-directories", "WORKBENCH_PERL_COVERAGE=0", [cli, "perl-compare-abi", unicode]);
      const destination = join(scratch.directory, "cpan");
      const receipt = join(destination, ".workbench-cpan");
      const perl = (label: string, args: string[]) =>
        inShell(label, `WORKBENCH_CHECK_PREPARED_CPAN=${destination}`, [cli, "perl-check-exec", "--", ...args]);
      await perl("cold-preparation", ["prepare"]);
      const installed = statSync(receipt);
      await perl("warm-preparation", ["prepare"]);
      const reused = statSync(receipt);
      if (installed.ino !== reused.ino || installed.mtimeMs !== reused.mtimeMs)
        throw new Error("Warm Perl preparation replaced the verified installation");
      await perl("load-native-extension", ["run", "-MJSON::XS", "-e", "exit 0"]);
    } else {
      const destination = join(scratch.directory, ...Array<string>(6).fill("ruby-dependencies-abcdefghijklmnop"));
      const ruby = (label: string, role: string) =>
        inShell(label, `WORKBENCH_DEPENDENCIES_DIR=${destination}`, ["scripts/check.mjs", role, root]);
      await ruby("cold-preparation", "setup");
      if (
        !readdirSync(join(destination, "ruby"), { recursive: true, encoding: "utf8" }).some((file) =>
          file.endsWith(".workbench-gems"),
        )
      )
        throw new Error("Ruby preparation did not publish to the qualified installation path");
      await ruby("check-native-extensions", "test");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([scratch.release], failure);
  }
}

async function runDiagnostic(plan: ReturnType<typeof prepareDiagnostic>, revision: string, reports: string) {
  const root = process.cwd();
  const lifecycle = new CILifecycle();
  const evidence = { revision, ...plan, node: process.versions.node };
  const path = join(reports, "run.json");
  const outcome = {
    version: 1,
    ...evidence,
    status: "running",
    details: {},
    phases: [] as { label: string; milliseconds: number; success: boolean }[],
  };
  const save = (details = {}) => {
    Object.assign(outcome.details, details);
    writeAtomic(path, JSON.stringify(outcome, null, 2) + "\n", 0o600);
  };
  const phase = async <T,>(label: string, action: () => T | Promise<T>): Promise<T> => {
    await lifecycle.checkpoint();
    const start = performance.now();
    let success = false;
    let failure: unknown;
    try {
      const result = await action();
      success = true;
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      const milliseconds = performance.now() - start;
      outcome.phases.push({ label, milliseconds, success });
      await settleCleanup([save], failure);
      const summary = process.env.GITHUB_STEP_SUMMARY;
      if (summary)
        appendFileSync(
          summary,
          `| ${label.replaceAll("|", "&vert;").replaceAll(/[\r\n]/g, " ")} | ${success ? "Passed" : "Failed"} | ${(milliseconds / 1000).toFixed(1)} s |\n`,
        );
      console.log(`${label}: ${(milliseconds / 1000).toFixed(1)}s (${success ? "passed" : "failed"})`);
    }
  };
  mkdirSync(reports, { recursive: true });
  let failure: unknown;
  const cli = "bin/workbench.mjs";
  const toolchain = plan.selection.toolchain ? ["--toolchain", plan.selection.toolchain] : [];
  const focus = plan.operation.kind === "browser" && plan.operation.focus;
  const command = (output: string) => ["scripts/ci-diagnostic-tests.mts", plan.group, plan.target, plan.node, output];
  const configuredOptions = {
    operation: CIOperation.Checks,
    ...(plan.focusedCheck ? { nativeCheck: plan.focusedCheck } : {}),
    ...(plan.operation.kind === "setup" ? { setupOnly: true } : {}),
    ...(focus ? { browserFocus: focus } : {}),
  };
  try {
    save();
    if (plan.target !== hostTarget() || plan.node !== process.versions.node)
      throw new Error(
        `Expected ${plan.target} with Node ${plan.node}, got ${hostTarget()} with Node ${process.versions.node}`,
      );
    console.log(`Diagnostic ${revision} · ${plan.target} · Node ${plan.node} · ${plan.group}`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `### Native ${plan.target} · ${plan.group} · Node ${plan.node}\n\nRevision \`${revision}\` · ${plan.image ? "prepared image" : "host"}\n\n| Phase | Outcome | Duration |\n|---|---|---:|\n`,
      );
    const directory = plan.candidate
      ? required(process.env.WORKBENCH_CI_CANDIDATE, "Missing native candidate directory")
      : undefined;
    if (directory) {
      const repository = required(process.env.GITHUB_REPOSITORY, "Missing candidate repository");
      const candidate = await phase("Verify native package", () =>
        readCandidate(directory, repository, revision, plan.target),
      );
      save({ candidate });
    }
    if (plan.operation.kind === "windows-preparation") {
      const { language } = plan.operation;
      await phase(`Qualify Windows ${language} preparation`, () =>
        qualifyWindowsPreparation(root, plan.selection.path, language, toolchain, reports, lifecycle.signal),
      );
    } else if (plan.operation.kind === "consumer") {
      const args = plan.language
        ? ["--profiles-only", "--language", plan.language]
        : [plan.operation.focus === "project-pin" ? "--project-pin-only" : "--installations-only"];
      await phase(plan.language ? `Consumer integration: ${plan.language}` : "Consumer installation", () =>
        executeCI(process.execPath, [
          "scripts/check-consumers.mjs",
          ...args,
          "--artifacts",
          required(directory, "Missing native candidate directory"),
          "--output",
          join(reports, "consumer"),
        ]),
      );
    } else if (plan.service) {
      const service = plan.service;
      await phase("Installed service qualification", async () => {
        if (process.env.WORKBENCH_EXTENDED_DISPOSABLE_HOST !== "1")
          throw new Error("Service diagnostics require a disposable GitHub-hosted runner");
        if (plan.os === "windows") {
          await executeCI(process.execPath, [cli, "project", "add", "."]);
          await executeCI(process.execPath, [
            cli,
            "tools",
            "install",
            "--path",
            "examples/languages/c",
            "--tool",
            "ninja",
          ]);
        }
        const [executable, ...args] = service;
        await executeCI(required(executable, "Missing installed services command"), args, {
          env: {
            ...process.env,
            GH_TOKEN: "",
            WORKBENCH_EXTENDED_ARTIFACTS: join(
              required(directory, "Missing native candidate directory"),
              "workbench-artifacts",
            ),
          },
        });
      });
    } else if (plan.operation.kind === "archive") {
      const profile = required(plan.releasePackage, "Missing archive profile");
      await phase("Register archive checkout", () => executeCI(process.execPath, [cli, "project", "add", "."]));
      if (plan.store) {
        const field = "preparation." + plan.store + "_store";
        await phase("Select managed " + plan.store + " store", () =>
          executeCI(process.execPath, [cli, "config", "set", field, "managed"]),
        );
      } else
        await phase("Prepare archive toolchain", () =>
          executeCI(process.execPath, [
            cli,
            "tools",
            "install",
            "--path",
            plan.selection.path,
            "--exclude-tool",
            "miri",
          ]),
        );
      await phase("Build and verify relocated archive", () =>
        executeCI(process.execPath, [
          cli,
          "artifact",
          "build",
          profile,
          "--kind",
          "release",
          "--target",
          plan.target,
          "--format",
          "archive",
          "--json",
        ]),
      );
    } else if (plan.releasePackage) {
      const releasePackage = plan.releasePackage;
      await phase("Prepare release inputs", async () => {
        await executeCI(process.execPath, [cli, "project", "add", "."]);
        await executeCI(process.execPath, [
          cli,
          "tools",
          "install",
          "--path",
          plan.selection.path,
          "--exclude-tool",
          "miri",
        ]);
      });
      await phase(`Verify package ${releasePackage}`, () =>
        executeCI(
          process.execPath,
          [
            cli,
            "ci",
            "verify-packages",
            "--selection",
            JSON.stringify([releasePackage]),
            "--output",
            join(reports, "release-packages"),
            "--rehearsal",
            ...(plan.destination ? ["--destination", plan.destination] : []),
          ],
          { env: { ...process.env, WORKBENCH_CI_CANDIDATE: directory } },
        ),
      );
    } else if (plan.operation.kind === "signed-archive") {
      await phase("Signed archive import", () =>
        executeCI(
          process.execPath,
          ["scripts/check-native-archive.mts", ...(plan.destination ? ["--destination", plan.destination] : [])],
          {
            env: { ...process.env, GH_TOKEN: "" },
          },
        ),
      );
    } else if (plan.image) {
      const profile = plan.image;
      const destination = plan.destination ? ciDestination(root, plan.destination) : undefined;
      const published = await phase("Resolve prepared image", () =>
        resolveCIImage(root, profile, plan.architecture, destination, lifecycle.signal),
      );
      save({ publishedImage: published });
      const image = await phase("Acquire and verify prepared image", async () => {
        const acquired = await restoreCIImage(root, profile, published, destination);
        await executeCI(process.execPath, [cli, "project", "add", "."]);
        if (!plan.configuredChecks) await installContainerTools(root);
        return acquired;
      });
      save({ preparedImage: image });
      if (plan.configuredChecks) {
        await phase("Configured project checks", () =>
          withCIJobOwner(root, () =>
            executeHostedCISelection(root, [plan.selected], reports, {
              ...configuredOptions,
              profile,
              image,
            }),
          ),
        );
      } else {
        const timings: CIPhaseTiming[] = [];
        let imageFailure: unknown;
        try {
          await withCIJobOwner(root, () =>
            withPreparedProfile(
              root,
              profile,
              { image: image.image, selections: [plan.selection], timings },
              (execute) =>
                phase("Focused checks", async () => {
                  await execute(
                    [
                      "sh",
                      "-euc",
                      'node "$1" project add .; shift; export WORKBENCH_CI_COVERAGE_ROOT="$PWD"; exec node "$@"',
                      "workbench",
                      cli,
                      ...(plan.operation.kind === "tests"
                        ? [cli, "shell", "--path", ".", "--environment", "native", ...toolchain, "--", "node"]
                        : []),
                      ...command("/reports"),
                    ],
                    {
                      reports,
                      network: "none",
                      env: {
                        WORKBENCH_CI_COVERAGE_OUTPUT: "/reports/coverage",
                      },
                    },
                  );
                }),
            ),
          );
        } catch (error) {
          imageFailure = error;
          throw error;
        } finally {
          await settleCleanup(
            [
              () => {
                writeAtomic(join(reports, "image-phases.json"), JSON.stringify(timings, null, 2) + "\n", 0o600);
              },
            ],
            imageFailure,
          );
        }
      }
    } else if (plan.operation.kind === "isolation") {
      await phase("Qualify macOS App Sandbox", () => {
        save({ checkIsolation: qualifyMacosCheckIsolation() });
      });
    } else if (plan.configuredChecks) {
      await phase("Configured project checks", () =>
        executeHostedCISelection(root, [plan.selected], reports, configuredOptions),
      );
    } else {
      await phase("Focused tests", () => executeCI(process.execPath, command(reports)));
    }
    await lifecycle.checkpoint();
    outcome.status = "passed";
  } catch (error) {
    failure = error;
    outcome.status = error instanceof CIInterrupted ? "interrupted" : "failed";
    Object.assign(outcome.details, { error: diagnosticError(error) });
    throw error;
  } finally {
    await settleCleanup(
      [
        () => {
          lifecycle.close();
        },
        save,
      ],
      failure,
    );
  }
}

if (isMainScript(import.meta.url))
  await runCIEntry("Native diagnostics", async () => {
    const { GITHUB_SHA, RUNNER_TEMP } = process.env;
    const revision = candidateRevision();
    if (revision !== GITHUB_SHA) throw new Error("Diagnostic checkout differs from the selected revision");
    const reports = join(required(RUNNER_TEMP, "Missing runner scratch"), "native-diagnostics");
    const selection: unknown = JSON.parse(readBoundedFile(join(reports, "selection.json"), 64 * 1024).toString());
    const plan = prepareDiagnostic(process.cwd(), readDiagnosticDispatch(selection, revision));
    if (process.argv[2] === "--plan")
      console.log(`Selected ${plan.group} for ${plan.selection.path} on ${plan.target} with ${plan.profile}`);
    else await runDiagnostic(plan, revision, reports);
  });

import { projectPaths } from "../../projects/project-paths.js";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { terminalTable } from "../../diagnostics/terminal-table.js";
import { buildProjectImage } from "../../artifacts/buildkit.js";
import { ciImageContext, verifyCIImage } from "./support/ci-image.mjs";
import { provisionCollectionSnapshot } from "../../collections/collection-provision.js";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { ciTargets, printCITargets, type CITarget } from "./ci-targets.js";
import {
  prepareOfflineProfile,
  preparedOfflineProfile,
  offlineProfile,
  offlineImageReference,
} from "../../artifacts/offline-profiles.js";
import { distributionRoot } from "../../projects/project-context.js";
import { readText } from "../../runtime/files.js";
import { readConfig, readProjects } from "../../projects/project-configuration.js";
import { CILifecycle, CIInterrupted, executeCI, withCIProcessOwner } from "./support/ci-lifecycle.mjs";
import { acquireCIImage, ciPackageImageProfiles } from "./ci-images.js";
import { ciImageBuilder, operationImageProfile } from "./ci-job-plan.js";
import { rehearsalDestination } from "./ci-destinations.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import type { PreparedCIImage } from "./support/ci-image-contract.mjs";
import { parseCIWorkerRequest, type CIWorkerRequest } from "./support/ci-worker-request.mjs";
import { userDirectory } from "../../storage/storage.js";
import { quote } from "../../toolchains/toolchains.js";
import { required } from "../../runtime/invariants.js";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { CIWorkspace, identifyRehearsalSource } from "./ci-workspace.js";
import { executionResources } from "../environments/execution-resources.js";
import { cpuEnvironment } from "../checks/cpu-budget.mjs";
import { runCIWorkers, type CIWorker } from "./local-ci-workers.js";
import { ciCacheEnvironment } from "./support/ci-layout.mjs";
import { configuredCIJobs, assertOperationCoverage, CIOperation } from "./support/ci-operations.mjs";
import { targetPhases } from "./support/ci-contract.mjs";
import { plannedCIPackages } from "./ci-packages.js";
import {
  createRunReport,
  parseRunReport,
  writeRunReport,
  runSucceeded,
  runSummary,
  errorMessage,
  type TargetResult,
} from "./support/ci-results.mjs";

export interface LocalCIOptions {
  path?: string;
  target?: string[];
  release?: boolean;
  buildImages?: boolean;
  remote?: string;
}

const rehearsalCandidateRepository = "local-rehearsal/workbench";
const baseImage = "ubuntu:26.04@sha256:c098726dd9b9733f3e885f8de0ef375206a311b0a317eadc40d347b1115fb944";
// Each checkout selects its own build and dependency directories from the shared cache.
const checkoutStorage = {
  WORKBENCH_BUILD_DIR: undefined,
  WORKBENCH_DIST_DIR: undefined,
  WORKBENCH_DEPENDENCIES_DIR: undefined,
  WORKBENCH_STORAGE_PROJECT: undefined,
  PNPM_CONFIG_STORE_DIR: undefined,
  PNPM_CONFIG_VIRTUAL_STORE_DIR: undefined,
  PNPM_CONFIG_VIRTUAL_STORE_TYPE: undefined,
};

/** Local selection projects the complete hosted catalog without emulation. */
export function localCIPlan(root: string, options: LocalCIOptions = {}, localRoot = root) {
  const targets = ciTargets(root).map((target) => ({
    ...target,
    checks: target.checks.map((check) =>
      check.source
        ? {
            ...check,
            source: check.source.replace(root + "/", localRoot + "/"),
          }
        : check,
    ),
  }));
  if (options.path !== undefined && !targets.some((target) => target.path === options.path))
    throw new Error("--path must select a configured CI root");
  if (options.target?.some((id) => !targets.some((target) => target.id === id)))
    throw new Error("--target must name a configured CI target; inspect workbench ci --plan");
  const selected: CITarget[] = [];
  const excluded: { target: CITarget; reason: string }[] = [];
  for (const target of targets) {
    const reason =
      target.os !== "linux" || target.architecture !== "x64"
        ? "requires its native hosted platform; no emulation"
        : options.path !== undefined && target.path !== options.path
          ? "outside selected root"
          : options.target && !options.target.includes(target.id)
            ? "outside selected targets"
            : undefined;
    if (reason) excluded.push({ target, reason });
    else {
      const selection =
        target.kind === "native" ? { ...target, release: target.release && options.release !== false } : target;
      selected.push({
        ...selection,
        phases: targetPhases(selection),
        checks:
          selection.kind === "native" && !selection.release
            ? selection.checks.filter((check) => !["release", "release-verify"].includes(check.role))
            : selection.checks,
      });
    }
  }
  if (!selected.length) throw new Error("Local CI selection has no configured Linux x64 targets");
  const operations = configuredCIJobs(selected);
  assertOperationCoverage(selected, operations);
  const native = targets.filter((target) => target.kind === "native");
  const packages = plannedCIPackages(root, new Set(native.map(({ os, architecture }) => `${os}-${architecture}`)));
  const scopePaths = new Map(packages.selected.length ? readProjects(root).map(({ id, path }) => [id, path]) : []);
  const localPackages = [];
  for (const { id, row } of packages.selected) {
    const path = required(scopePaths.get(row.definition.owner), "CI package owner");
    const checkRoot = native
      .filter(({ path: directory }) => directory === "." || path === directory || path.startsWith(directory + "/"))
      .sort((left, right) => right.path.length - left.path.length)[0]?.path;
    const inSelection = selected.some(
      (target) =>
        target.path === checkRoot &&
        (!options.target ||
          (target.kind === "native"
            ? row.builder === "native" && !target.toolchain
            : target.kind === "environment" &&
              row.builder === (target.environment === "nix-docker" ? "nix" : target.environment))),
    );
    const reason =
      options.release === false
        ? "release verification disabled for this run"
        : row.platform !== "linux-x64"
          ? `requires native ${row.platform}`
          : (options.path || options.target) && !inSelection
            ? "outside selected check roots"
            : undefined;
    if (reason) packages.excluded.push({ id, reason });
    else localPackages.push({ id, row });
  }
  return {
    operations,
    packages: localPackages,
    excludedPackages: packages.excluded,
    platform: "linux-x64",
    network: "host",
    image: baseImage,
    buildImages: options.buildImages === true,
    destination: existsSync(join(root, projectPaths.config)) ? rehearsalDestination(root, options.remote) : undefined,
    stage: "ci",
    prepared: existsSync(join(root, projectPaths.config)) ? (readConfig(root).ci?.images ?? {}) : {},
    selected,
    excluded,
    cache: userDirectory("cache"),
    resources: {
      ...executionResources(
        localRoot,
        Math.max(
          1,
          operations.reduce((sum, job) => sum + job.targets.length, 0),
        ),
      ),
      ...(selected.length ? {} : { maxJobs: 0 }),
    },
  };
}

export function listLocalCI(root: string, options: LocalCIOptions, json = false): void {
  const plan = localCIPlan(root, options);
  if (json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  console.log("Local CI: Linux x64; native execution without emulation.");
  printCITargets(plan.selected);
  console.log(`Cache: ${plan.cache}`);
  console.log(
    `CPU budget: ${String(plan.resources.cpusPerJob)} per job; up to ${String(plan.resources.maxJobs)} concurrent jobs (${String(plan.resources.availableCpus)} available CPUs).`,
  );
  console.log(
    `${String(plan.excluded.length)} targets excluded; --plan --json includes reasons and resolved commands.`,
  );
  if (plan.packages.length) {
    console.log("\nRelease packages");
    console.log(
      terminalTable(
        ["Profile", "Target", "Format"],
        plan.packages.map(({ row }) => [row.profile, row.target, row.archive ?? row.format]),
      ),
    );
  }
  console.log(
    plan.buildImages
      ? "Build fresh configured toolchain images."
      : "Use published toolchain images for profiles with a registry.",
  );
  console.log(
    "GitHub permissions, OIDC, registry publication, and other native platforms require hosted verification.",
  );
}

async function rehearsalImage(root: string, distribution: string, context: string, image: string): Promise<string> {
  const tag = ciImageContext(distribution, context, image);
  await buildProjectImage(root, [
    "--platform",
    "linux/amd64",
    "--network=host",
    "--build-arg",
    `BASE_IMAGE=${image}`,
    "--tag",
    tag,
    context,
  ]);
  verifyCIImage(tag);
  return tag;
}

/** A scoped Docker client adapter applies the same rehearsal network to managed launchers. */
export function rehearsalDocker(path: string, docker: string): void {
  if (!isAbsolute(docker)) throw new Error("Local CI requires an absolute Docker client path");
  writeFileSync(
    path,
    [
      "#!/bin/sh",
      "operation=$1; shift",
      'case "$operation" in',
      `run|build) exec ${quote(docker)} "$operation" --network=host "$@";;`,
      `buildx) if [ "\${1:-}" = build ]; then shift; exec ${quote(docker)} buildx build --network=host "$@"; fi;;`,
      "esac",
      `exec ${quote(docker)} "$operation" "$@"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
}

export async function runLocalCI(root: string, options: LocalCIOptions = {}): Promise<void> {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new Error("Local CI requires a native Linux x64 host; emulation is not selected");
  const distribution = distributionRoot(root);
  const inside = relative(root, distribution);
  const guestDistribution =
    isAbsolute(inside) || inside === ".." || inside.startsWith("../") ? ".git/workbench/runtime" : inside;
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (uid === undefined || gid === undefined) throw new Error("Local CI requires a native Linux user");
  const lifecycle = new CILifecycle();
  let resources: CIWorkspace;
  try {
    resources = new CIWorkspace(root);
  } catch (error) {
    lifecycle.close();
    throw error;
  }
  const identity = { uid, gid, guestDistribution };
  await withCIProcessOwner(resources.owner, async () => {
    try {
      console.log(`Local CI reports and release artifacts: ${resources.reports}`);
      await resources.recover();
      const trees = await resources.snapshot(lifecycle);
      const plan = localCIPlan(resources.workspace, options, root);
      const needsCandidate =
        plan.operations.some(({ operation }) => operation !== CIOperation.Checks) || plan.packages.length > 0;
      if (!lifecycle.interrupted && needsCandidate) {
        const source = await identifyRehearsalSource(
          resources.workspace,
          required(trees[0], "Missing rehearsal source").tree,
        );
        writeAtomic(join(resources.reports, "source.json"), JSON.stringify({ ...source, rehearsal: true }) + "\n");
      }
      writeAtomic(join(resources.reports, "source-trees.json"), JSON.stringify(trees, null, 2) + "\n");
      if (!lifecycle.interrupted && existsSync(join(resources.workspace, projectPaths.projects)))
        provisionCollectionSnapshot(root, resources.workspace);
      const runtime =
        !existsSync(join(resources.workspace, guestDistribution, "bin/workbench.mjs")) &&
        existsSync(join(resources.workspace, "bin/workbench.mjs"))
          ? ""
          : guestDistribution;
      await rehearse(plan, resources, lifecycle, { ...identity, guestDistribution: runtime });
    } finally {
      try {
        for (const error of await resources.close()) writeDiagnosticText(`${error.phase}: ${error.message}`);
      } finally {
        lifecycle.close();
      }
    }
  });
}

async function rehearse(
  plan: ReturnType<typeof localCIPlan>,
  resources: CIWorkspace,
  lifecycle: CILifecycle,
  { guestDistribution, uid, gid }: { guestDistribution: string; uid: number; gid: number },
): Promise<void> {
  const root = resources.root;
  const snapshot = resources.workspace;
  const run = createRunReport(
    plan.selected.map((target) => target.id),
    resources.reports,
  );
  const resultsPath = join(resources.reports, "results.json");
  const operationsPath = join(resources.reports, "operations.json");
  const units = plan.operations.flatMap((job) =>
    job.targets.map((target) => {
      const builder = ciImageBuilder(target.environment);
      const profile = operationImageProfile(job.operation, plan.prepared[builder as keyof typeof plan.prepared]);
      return { target, operation: job.operation, id: `${target.id}/${job.artifact}`, profile };
    }),
  );
  const targets = new Map(
    run.targets.map((target, index) => [
      target.id,
      { index, report: target.report, results: new Map<string, TargetResult>(), expected: 0 },
    ]),
  );
  for (const { target } of units) required(targets.get(target.id), "CI operation target").expected++;
  const operations = new Map<string, { result: TargetResult; stdout?: string; stderr?: string }>();
  const save = () => {
    writeRunReport(resultsPath, run);
    writeAtomic(operationsPath, JSON.stringify(Object.fromEntries(operations), null, 2) + "\n");
  };
  try {
    await lifecycle.checkpoint();
    save();
    writeFileSync(join(resources.reports, "plan.json"), JSON.stringify(plan, null, 2));
    if (plan.selected.some((target) => ["nix-docker", "devcontainer"].includes(target.environment)))
      rehearsalDocker(
        resources.adapter,
        (await executeCI("sh", ["-eu", "-c", "command -v docker"], { capture: true })).trim(),
      );
    const prepared = new Map<string, PreparedCIImage>();
    const blocked = new Map<string, string>();
    const profiles = new Set(units.flatMap(({ profile }) => (profile ? [profile] : [])));
    const packageProfiles = ciPackageImageProfiles(
      snapshot,
      plan.packages.map(({ row }) => row),
    );
    for (const profile of packageProfiles.values()) profiles.add(profile);
    for (const profile of profiles) {
      await lifecycle.checkpoint();
      try {
        const definition = offlineProfile(snapshot, profile);
        if (!plan.buildImages && (definition.offline.registry || plan.destination?.registries[definition.builder])) {
          prepared.set(profile, await acquireCIImage(snapshot, profile, plan.destination));
        } else {
          await prepareOfflineProfile(snapshot, profile, { build: plan.buildImages, fresh: true });
          const receipt = preparedOfflineProfile(snapshot, definition);
          prepared.set(profile, {
            version: 1,
            profile,
            image: receipt.image,
            inputs: receipt.inputs,
            reference: offlineImageReference(snapshot, profile),
            platform: "linux-x64",
          });
        }
      } catch (error) {
        const message = errorMessage(error);
        blocked.set(profile, message);
        run.errors.push({ phase: `image:${profile}`, message });
      }
    }
    if (prepared.size)
      writeAtomic(
        join(resources.reports, "prepared-images.json"),
        JSON.stringify([...prepared.values()], null, 2) + "\n",
      );
    const shared: Record<string, string> = {
      ...ciCacheEnvironment(plan.cache, undefined, true),
      WORKBENCH_CONTAINER_CHECKOUT: realpathSync(root),
      WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
    };
    await lifecycle.checkpoint();
    if (existsSync(join(resources.workspace, projectPaths.projects)))
      await executeCI(
        process.execPath,
        [join(resources.workspace, guestDistribution, "bin/workbench.mjs"), "validate"],
        {
          cwd: resources.workspace,
          env: {
            ...process.env,
            WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
            WORKBENCH_PROJECT_ROOT: resources.workspace,
            WORKBENCH_EPHEMERAL_CHECKOUT: "1",
            WORKBENCH_LOCAL_CONFIG_ROOT: root,
            WORKBENCH_DISTRIBUTION_ROOT: join(resources.workspace, guestDistribution),
          },
        },
      );
    await lifecycle.checkpoint();
    let image: string | undefined;
    let baseFailure: string | undefined;
    if (
      units.some(
        ({ target, operation, profile }) =>
          !profile && target.kind !== "environment" && operation !== CIOperation.Integration,
      )
    ) {
      try {
        image = await rehearsalImage(root, join(resources.workspace, guestDistribution), resources.context, plan.image);
      } catch (error) {
        baseFailure = errorMessage(error);
        run.errors.push({ phase: "container preparation", message: baseFailure });
      }
    }
    await lifecycle.checkpoint();
    for (const path of [
      plan.cache,
      required(shared.CARGO_HOME, "CI Cargo cache"),
      required(shared.RUSTUP_HOME, "CI rustup cache"),
    ])
      mkdirSync(path, { recursive: true });
    let candidate: string | undefined;
    let candidateFailure: string | undefined;
    try {
      candidate = await buildLocalCandidate(resources, guestDistribution, units, lifecycle);
      if (candidate) shared.WORKBENCH_CI_REPOSITORY = rehearsalCandidateRepository;
    } catch (error) {
      if (error instanceof CIInterrupted) throw error;
      candidateFailure = errorMessage(error);
      run.errors.push({ phase: "candidate", message: candidateFailure });
    }
    const workers: CIWorker[] = [];
    for (const unit of units) {
      const { target, operation, profile } = unit;
      const preparedTarget = profile ? prepared.get(profile) : undefined;
      const targetResult = required(targets.get(target.id), "Selected CI target");
      const multiple = targetResult.expected > 1;
      const report = multiple ? join(targetResult.report, "operations", operation) : targetResult.report;
      const problem =
        (target.path === "." && operation !== CIOperation.Checks ? candidateFailure : undefined) ??
        (profile
          ? blocked.get(profile)
          : target.kind !== "environment" && operation !== CIOperation.Integration
            ? baseFailure
            : undefined);
      if (problem) {
        const result = { id: target.id, report, success: false, error: problem };
        operations.set(unit.id, { result });
        targetResult.results.set(unit.id, result);
        continue;
      }
      mkdirSync(report, { recursive: true });
      workers.push({
        id: unit.id,
        log: join(report, "job.log"),
        start: async () => {
          const workspace = await resources.fork(unit.id);
          const jobShared: Record<string, string> = {
            ...shared,
            ...cpuEnvironment(plan.resources.cpusPerJob),
            WORKBENCH_CI_TARGET: target.id,
            WORKBENCH_CI_PROGRESS: "1",
            WORKBENCH_LOCAL_CI_IMAGE: preparedTarget?.image ?? plan.image,
          };
          const jobDistribution = join(workspace, guestDistribution);
          const request = join(report, "request.json");
          const env = {
            ...process.env,
            ...checkoutStorage,
            ...jobShared,
            // A rehearsal owns its frozen checkout; an enclosing hosted candidate belongs to another run.
            WORKBENCH_CI_CANDIDATE: undefined,
            WORKBENCH_LOCAL_CI_WORKSPACE: workspace,
            WORKBENCH_PROJECT_ROOT: workspace,
            WORKBENCH_DISTRIBUTION_ROOT: jobDistribution,
            WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          };
          const value: CIWorkerRequest = {
            version: 1,
            workspace,
            distribution: jobDistribution,
            target,
            operation,
            ...(candidate && target.path === "." && operation !== CIOperation.Checks ? { candidate } : {}),
            reports: report,
            ...(preparedTarget
              ? { image: preparedTarget.image, profile: preparedTarget.profile }
              : image
                ? { image }
                : {}),
            cache: plan.cache,
            shared: jobShared,
            adapter: resources.adapter,
            uid,
            gid,
          };
          writeFileSync(request, JSON.stringify(parseCIWorkerRequest(value)));
          return {
            command: process.execPath,
            args: [join(jobDistribution, "scripts/ci-linux/job.mjs"), request],
            env,
          };
        },
        finish: async ({ error, descendantsActive, logs }) => {
          try {
            const returned = parseRunReport(
              JSON.parse(readText(join(report, "job-results.json"))) as unknown,
              [target.id],
              report,
            );
            const outcome = required(returned.targets[0], "Worker target result");
            const result =
              error && runSucceeded(returned) ? { ...outcome, success: false, error: error.message } : outcome;
            operations.set(unit.id, { result, ...logs });
            targetResult.results.set(unit.id, result);
            run.errors.push(...returned.errors);
            if (error && runSucceeded(returned)) run.errors.push({ phase: unit.id, message: error.message });
          } catch (failure) {
            const message = errorMessage(error ?? failure);
            const result = { id: target.id, report, success: false, error: message };
            operations.set(unit.id, { result, ...logs });
            targetResult.results.set(unit.id, result);
            run.errors.push({ phase: unit.id, message });
          } finally {
            run.errors.push(...(await resources.release(unit.id, descendantsActive)));
            updateTarget(target.id, targetResult);
            save();
          }
        },
      });
    }
    const updateTarget = (id: string, target: typeof targets extends Map<string, infer T> ? T : never) => {
      const outcomes = [...target.results.values()];
      const errors = outcomes.filter(({ success }) => !success).map(({ error }) => error ?? "Operation failed");
      const partitions = outcomes.flatMap(({ partitions }) => partitions ?? []);
      const started = outcomes.flatMap(({ started }) => (started ? [started] : [])).sort()[0];
      const finished = outcomes.length === target.expected;
      const ended =
        finished && outcomes.every(({ finished }) => finished)
          ? outcomes
              .map(({ finished }) => finished ?? "")
              .sort()
              .at(-1)
          : undefined;
      run.targets[target.index] = {
        id,
        report: target.expected > 1 ? target.report : (outcomes[0]?.report ?? target.report),
        success: finished && !errors.length,
        ...(partitions.length ? { partitions } : {}),
        ...(!finished || errors.length
          ? { error: errors.join("; ") || `Completed ${String(outcomes.length)}/${String(target.expected)} operations` }
          : {}),
        ...(started === undefined ? {} : { started }),
        ...(ended === undefined ? {} : { finished: ended }),
      };
    };
    for (const [id, target] of targets) if (target.results.size) updateTarget(id, target);
    save();
    await runCIWorkers(workers, plan.resources.maxJobs, lifecycle, root);
    const packages = plan.packages.filter(
      ({ row }) =>
        row.builder === "native" ||
        prepared.has(required(packageProfiles.get(row.builder), "CI package image profile")),
    );
    if (packages.length) {
      const id = "release-packages";
      try {
        await lifecycle.checkpoint();
        const workspace = await resources.fork(id);
        const runtime = join(workspace, guestDistribution);
        const selection = join(resources.reports, "package-images.json");
        const images = [...packageProfiles.values()].flatMap((profile) => {
          const image = prepared.get(profile);
          return image ? [image] : [];
        });
        if (images.length) writeAtomic(selection, JSON.stringify(images) + "\n");
        await executeCI(
          process.execPath,
          [
            join(runtime, "bin/workbench.mjs"),
            "ci",
            "verify-packages",
            ...packages.map(({ id }) => id),
            "--rehearsal",
            ...(images.length ? ["--prepared-images", selection] : []),
            "--output",
            join(resources.reports, id),
          ],
          {
            cwd: workspace,
            env: {
              ...process.env,
              ...checkoutStorage,
              ...shared,
              ...cpuEnvironment(plan.resources.cpusPerJob),
              WORKBENCH_CI_CANDIDATE: candidate,
              WORKBENCH_LOCAL_CI_WORKSPACE: workspace,
              WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
              WORKBENCH_PROJECT_ROOT: workspace,
              WORKBENCH_EPHEMERAL_CHECKOUT: "1",
              WORKBENCH_LOCAL_CONFIG_ROOT: root,
              WORKBENCH_DISTRIBUTION_ROOT: runtime,
            },
          },
        );
      } catch (error) {
        if (error instanceof CIInterrupted) throw error;
        run.errors.push({ phase: id, message: errorMessage(error) });
      } finally {
        try {
          resources.owner.assertIdle();
          run.errors.push(...(await resources.release(id)));
        } catch (error) {
          run.errors.push({ phase: `cleanup:${id}`, message: errorMessage(error) });
        }
      }
    }
    save();
  } catch (error) {
    if (!(error instanceof CIInterrupted))
      run.errors.push({ phase: "preparation or execution", message: errorMessage(error) });
  } finally {
    run.errors.push(...(await resources.close()));
    if (lifecycle.interrupted) run.errors.push({ phase: "interruption", message: new CIInterrupted().message });
    save();
  }
  console.log(runSummary(run, resources.reports));
  for (const error of run.errors) writeDiagnosticText(`${error.phase}: ${error.message}`);
  if (!runSucceeded(run)) throw new Error(`Local CI failed; inspect ${resultsPath}`);
}

async function buildLocalCandidate(
  resources: CIWorkspace,
  guestDistribution: string,
  units: { target: CITarget; operation: CIOperation }[],
  lifecycle: CILifecycle,
): Promise<string | undefined> {
  const source = resources.workspace;
  if (
    guestDistribution !== "" ||
    !units.some(({ target, operation }) => target.path === "." && operation !== CIOperation.Checks) ||
    !existsSync(join(source, "scripts/setup-development.mts")) ||
    !existsSync(join(source, "scripts/package-workbench.mts"))
  )
    return;
  const packageMetadata = JSON.parse(readText(join(source, "package.json"))) as { name?: string };
  if (packageMetadata.name !== "@workbench/cli") return;
  const candidate = join(resources.reports, "candidate");
  const id = "candidate";
  const root = await resources.fork(id);
  const env = {
    ...process.env,
    ...checkoutStorage,
    WORKBENCH_PROJECT_ROOT: root,
    WORKBENCH_DISTRIBUTION_ROOT: root,
    WORKBENCH_LOCAL_CONFIG_ROOT: resources.root,
    WORKBENCH_CI_CANDIDATE: undefined,
    WORKBENCH_RELEASE_OUTPUT: candidate,
  };
  let failure: unknown;
  try {
    await lifecycle.checkpoint();
    await executeCI(process.execPath, ["scripts/setup-development.mts", "--reuse-prepared"], { cwd: root, env });
    await lifecycle.checkpoint();
    await executeCI(process.execPath, ["scripts/package-workbench.mjs", "--prepared-bundles"], { cwd: root, env });
    await lifecycle.checkpoint();
    const revision = (await executeCI("git", ["rev-parse", "HEAD"], { cwd: root, capture: true })).trim();
    await executeCI(process.execPath, ["scripts/ci-candidate.mts", "record", candidate], {
      cwd: root,
      env: { ...env, GITHUB_REPOSITORY: rehearsalCandidateRepository, GITHUB_SHA: revision },
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        async () => {
          resources.owner.assertIdle();
          const errors = await resources.release(id);
          if (errors.length) throw new Error(errors.map(({ message }) => message).join("\n"));
        },
      ],
      failure,
    );
  }
  return candidate;
}

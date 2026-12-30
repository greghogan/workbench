import {
  requireConsumerEvidence,
  createRunReport,
  measureCIPhase,
  recordCIPhase,
  runFailures,
  writeRunReport,
  runSucceeded,
  runSummary,
  errorMessage,
  type TargetResult,
  type CIPhaseTiming,
  type InfrastructureError,
  type RunReport,
} from "./support/ci-results.mjs";
import { projectPaths } from "../../projects/project-paths.js";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { terminalTable } from "../../diagnostics/terminal-table.js";
import { buildProjectImage } from "../../artifacts/buildkit.js";
import { ciImageContext, verifyCIImage } from "./support/ci-image.mjs";
import { provisionCollectionSnapshot } from "../../collections/collection-provision.js";
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { ciOperationJobs, ciTargets, printCITargets, type CITarget } from "./ci-targets.js";
import {
  prepareOfflineProfile,
  preparedOfflineProfile,
  preparedProfileExecution,
  offlineProfile,
  imageReferenceForInputs,
  locallyQualifiedImage,
} from "../../artifacts/offline-profiles.js";
import { distributionRoot } from "../../projects/project-context.js";
import { gitEnvironment } from "../../distribution/update-git.js";
import { readText } from "../../runtime/files.js";
import { readConfig, readProjects } from "../../projects/project-configuration.js";
import { CILifecycle, CIInterrupted, ciCompletion, executeCI, withCIProcessOwner } from "./support/ci-lifecycle.mjs";
import { acquireCIImage, ciPackageImageProfiles, ciRequiredImages } from "./ci-images.js";
import { planRehearsal, rehearsalUnits } from "./ci-job-plan.js";
import { rehearsalDestination } from "./ci-destinations.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import type { PreparedCIImage } from "./support/ci-image-contract.mjs";
import { parseCIWorkerRequest, type CIWorkerRequest } from "./support/ci-worker-request.mjs";
import { describeRoutes, routedPlan } from "./worker-plan.js";
import { userDirectory } from "../../storage/storage.js";
import { quote } from "../../toolchains/toolchains.js";
import { required } from "../../runtime/invariants.js";
import { readWorkerReport } from "./support/ci-worker-results.mjs";
import { CIWorkspace, identifyRehearsalSource, localCIBuildStorage, localCIScratchRoot } from "./ci-workspace.js";
import { localCIResources } from "../environments/execution-resources.js";
import { currentExecutionEnvironment, withExecutionEnvironment } from "../environments/execution-context.js";
import { cpuEnvironment } from "../checks/cpu-budget.mjs";
import { runCIWorkers, type CIWork } from "./local-ci-workers.js";
import { ciCacheEnvironment } from "./support/ci-layout.mjs";
import { CIOperation, operationPhases } from "./support/ci-operations.mjs";
import { targetPhases } from "./support/ci-contract.mjs";
import { plannedCIPackages } from "./ci-packages.js";

export interface LocalCIOptions {
  path?: string;
  target?: string[];
  release?: boolean;
  buildImages?: boolean;
  registryImages?: boolean;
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
  if (options.registryImages && options.buildImages)
    throw new Error("--registry-images and --build-images are mutually exclusive");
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
  const supported = (target: CITarget) => target.os === "linux" && target.architecture === "x64";
  const selected: CITarget[] = [];
  const excluded: { target: CITarget; reason: string }[] = [];
  for (const target of targets) {
    const reason = !supported(target)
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
  // Allocate consumer journeys on the full platform first. Omitting a language job
  // from a focused run must not transfer its starter checks to the application.
  const platform = targets.filter(supported);
  const byId = new Map(selected.map((target) => [target.id, target]));
  const operations = ciOperationJobs(root, platform).flatMap((job) => {
    const members = job.targets.flatMap(({ id }) => {
      const target = byId.get(id);
      return target && operationPhases(target, job.operation).length ? [target] : [];
    });
    return members.length ? [{ ...job, targets: members }] : [];
  });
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
    registryImages: options.registryImages === true,
    destination: existsSync(join(root, projectPaths.config)) ? rehearsalDestination(root, options.remote) : undefined,
    stage: "ci",
    prepared: existsSync(join(root, projectPaths.config)) ? (readConfig(root).ci?.images ?? {}) : {},
    selected,
    excluded,
    cache: userDirectory("cache"),
    storage: localCIBuildStorage(localRoot),
    scratch: localCIScratchRoot(localRoot),
    resources: {
      ...localCIResources(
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
  const routed = routedPlan(root, options);
  if (routed) {
    describeRoutes(routed.plan, json);
    return;
  }
  const plan = localCIPlan(root, options);
  if (json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  console.log("Local CI: Linux x64; native execution without emulation.");
  printCITargets(plan.selected);
  console.log(`Cache: ${plan.cache}`);
  console.log(`Build storage: ${plan.storage}`);
  console.log(`Scratch: ${plan.scratch}`);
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
      : plan.registryImages
        ? "Acquire configured toolchain images from the registry."
        : "Reuse matching locally qualified toolchain images, with registry acquisition as a fallback.",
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
  const routed = routedPlan(root, options);
  if (routed) {
    const { runRoutedChecks } = await import("./worker-coordinator.js");
    return runRoutedChecks(root, options, routed);
  }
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
    const resultsPath = join(resources.reports, "results.json");
    const captureTimings: CIPhaseTiming[] = [];
    let earlyPhase: string | undefined = "recovery";
    try {
      console.log(`Local CI reports and release artifacts: ${resources.reports}`);
      writeRunReport(resultsPath, { version: 1, targets: [], errors: [], timings: captureTimings });
      await measureCIPhase(captureTimings, earlyPhase, () => resources.recover());
      const captureStarted = performance.now();
      earlyPhase = "source capture";
      const trees = await resources.snapshot(lifecycle, captureTimings);
      earlyPhase = "CI planning";
      const plan = localCIPlan(resources.workspace, options, root);
      earlyPhase = "prepare captured workspace";
      const needsCandidate =
        plan.packages.length > 0 || rehearsalUnits(plan.operations, plan.prepared).some((unit) => unit.needsCandidate);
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
      let runtime =
        !existsSync(join(resources.workspace, guestDistribution, "bin/workbench.mjs")) &&
        existsSync(join(resources.workspace, "bin/workbench.mjs"))
          ? ""
          : guestDistribution;
      if (runtime === ".git/workbench/runtime") {
        renameSync(join(resources.workspace, runtime), resources.runtime);
        runtime = resources.runtime;
      }
      await withExecutionEnvironment(
        {
          ...currentExecutionEnvironment(),
          WORKBENCH_CONTAINER_CHECKOUT: realpathSync(root),
          WORKBENCH_LOCAL_CONFIG_ROOT: root,
          WORKBENCH_DISTRIBUTION_ROOT: resolve(resources.workspace, runtime),
        },
        () => {
          earlyPhase = undefined;
          return rehearse(
            plan,
            resources,
            lifecycle,
            { ...identity, guestDistribution: runtime },
            captureStarted,
            captureTimings,
          );
        },
      );
    } catch (error) {
      if (!earlyPhase) throw error;
      const report: RunReport = {
        version: 1,
        targets: [],
        timings: captureTimings,
        errors: [{ phase: earlyPhase, message: errorMessage(error) }],
      };
      report.errors.push(...(await resources.close()));
      writeRunReport(resultsPath, report);
      throw new Error(`Local CI failed during ${earlyPhase}; inspect ${resultsPath}`, { cause: error });
    } finally {
      try {
        for (const error of await resources.close()) writeDiagnosticText(`${error.phase}: ${error.message}`);
      } finally {
        lifecycle.close();
      }
    }
  });
}

type Preparation<T> = { state: "ready"; value: T } | { state: "failed" | "cancelled"; error: unknown };
function preparedValue<T>(result: Preparation<T> | undefined) {
  if (result && result.state !== "ready") throw result.error;
  return result?.value;
}

type RehearsalTarget = ReturnType<typeof planRehearsal>["targets"] extends Map<string, infer T> ? T : never;
function combinedOutcome(
  id: string,
  target: RehearsalTarget,
  operations: ReadonlyMap<string, { result: TargetResult }>,
): TargetResult {
  const outcomes = target.operations.flatMap((key) => {
    const completed = operations.get(key);
    return completed ? [completed.result] : [];
  });
  const errors = outcomes.filter(({ success }) => !success).map(({ error }) => error ?? "Operation failed");
  const partitions = outcomes.flatMap(({ partitions }) => partitions ?? []);
  const started = outcomes.flatMap(({ started }) => (started ? [started] : [])).sort()[0];
  const finished = outcomes.length === target.operations.length;
  const ended =
    finished && outcomes.every(({ finished }) => finished)
      ? outcomes
          .map(({ finished }) => finished ?? "")
          .sort()
          .at(-1)
      : undefined;
  return {
    id,
    report: target.operations.length > 1 ? target.report : (outcomes[0]?.report ?? target.report),
    success: finished && !errors.length,
    ...(partitions.length ? { partitions } : {}),
    ...(!finished || errors.length
      ? {
          error:
            errors.join("; ") || `Completed ${String(outcomes.length)}/${String(target.operations.length)} operations`,
        }
      : {}),
    ...(started === undefined ? {} : { started }),
    ...(ended === undefined ? {} : { finished: ended }),
  };
}

async function rehearse(
  plan: ReturnType<typeof localCIPlan>,
  resources: CIWorkspace,
  lifecycle: CILifecycle,
  { guestDistribution, uid, gid }: { guestDistribution: string; uid: number; gid: number },
  captureStarted: number,
  captureTimings: CIPhaseTiming[],
): Promise<void> {
  const root = resources.root;
  const snapshot = resources.workspace;
  const run = createRunReport(
    plan.selected.map((target) => target.id),
    resources.reports,
  );
  const resultsPath = join(resources.reports, "results.json");
  const elapsed = performance.now();
  const timings = [...captureTimings];
  run.timings = timings;
  recordCIPhase(timings, "source capture", captureStarted);
  const operationsPath = join(resources.reports, "operations.json");
  const { units, targets, inputConsumers, needsBase, needsCandidate } = planRehearsal(
    plan.operations,
    plan.prepared,
    run.targets,
  );
  const operations = new Map<
    string,
    {
      execution: TargetResult;
      result: TargetResult;
      stdout: string;
      stderr: string;
      timings: CIPhaseTiming[];
      logIssues: string[];
      consumer?: RunReport["consumer"];
      cleanup: InfrastructureError[];
    }
  >();
  const save = () => {
    writeRunReport(resultsPath, run);
    writeAtomic(operationsPath, JSON.stringify(Object.fromEntries(operations), null, 2) + "\n");
  };

  try {
    await lifecycle.checkpoint();
    save();
    writeFileSync(join(resources.reports, "plan.json"), JSON.stringify(plan, null, 2));
    await resources.recordDockerDaemon();
    if (plan.selected.some((target) => ["nix-docker", "devcontainer"].includes(target.environment)))
      rehearsalDocker(
        resources.adapter,
        (await executeCI("sh", ["-eu", "-c", "command -v docker"], { capture: true })).trim(),
      );
    const prepared = new Map<string, PreparedCIImage>();
    const imageSources = new Map<string, "local" | "registry" | "build">();

    const linkedProfiles = new Set<string>();
    const profileExecutions = new Map<string, Awaited<ReturnType<typeof preparedProfileExecution>>>();
    const checkProfiles = new Set(
      units.filter(({ operation }) => operation === CIOperation.Checks).map(({ profile }) => profile),
    );
    const packageRows = plan.packages.map(({ row }) => row);
    const packageProfiles = ciPackageImageProfiles(snapshot, packageRows);
    const checkImages = units.flatMap(({ profile }) => (profile ? [{ profile, architecture: "x64" }] : []));
    const profiles = new Set(
      ciRequiredImages(snapshot, checkImages, packageRows, packageProfiles).map(({ profile }) => profile),
    );

    const prepareImage = async (profile: string) => {
      const imageStarted = performance.now();
      try {
        await lifecycle.checkpoint();
        const definition = offlineProfile(snapshot, profile);
        const checkout = realpathSync(root);
        const local =
          !plan.registryImages && !plan.buildImages
            ? await locallyQualifiedImage(snapshot, definition, checkout)
            : undefined;
        if (local || plan.buildImages) {
          if (!local) await prepareOfflineProfile(snapshot, profile, { build: true, fresh: true, checkout });
          const receipt = local ?? preparedOfflineProfile(snapshot, definition, process.arch, checkout);
          prepared.set(profile, {
            version: 1,
            profile,
            image: receipt.image,
            inputs: receipt.inputs,
            reference: imageReferenceForInputs(checkout, definition, receipt.inputs),
            platform: "linux-x64",
          });
          imageSources.set(profile, local ? "local" : "build");
        } else {
          if (!definition.offline.registry && !plan.destination?.registries[definition.builder])
            throw new Error(
              `No matching locally qualified image and no registry configured for '${profile}'; use --build-images to qualify a local image.`,
            );
          try {
            prepared.set(profile, await acquireCIImage(snapshot, profile, plan.destination, plan.registryImages));
          } catch (error) {
            if (plan.registryImages || error instanceof CIInterrupted) throw error;
            throw new Error(`${errorMessage(error)}\nUse --build-images to qualify a local image.`, { cause: error });
          }
          imageSources.set(profile, "registry");
        }
      } finally {
        recordCIPhase(timings, `image:${profile}:${imageSources.get(profile) ?? "unavailable"}`, imageStarted);
      }
      const selected = required(prepared.get(profile), "Missing prepared CI image");
      const image = selected.image;
      if (image) {
        try {
          const execution = await preparedProfileExecution(snapshot, offlineProfile(snapshot, profile), image);
          profileExecutions.set(profile, execution);
          if (checkProfiles.has(profile) && execution.identity === `${String(uid)}:${String(gid)}`)
            linkedProfiles.add(profile);
        } catch (error) {
          writeDiagnosticText(`Using independent checkouts for ${profile}: ${errorMessage(error)}`);
        }
      }
      return selected;
    };
    const saveImages = () => {
      if (prepared.size)
        writeAtomic(
          join(resources.reports, "prepared-images.json"),
          JSON.stringify(
            [...prepared.values()].map((image) => ({ ...image, source: imageSources.get(image.profile) })),
            null,
            2,
          ) + "\n",
        );
    };
    const shared: Record<string, string> = {
      ...ciCacheEnvironment(plan.cache, undefined, true, process.platform, plan.storage),
      WORKBENCH_CONTAINER_CHECKOUT: realpathSync(root),
      WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
    };
    await lifecycle.checkpoint();
    if (existsSync(join(resources.workspace, projectPaths.projects)))
      await executeCI(
        process.execPath,
        [resolve(resources.workspace, guestDistribution, "bin/workbench.mjs"), "validate"],
        {
          cwd: resources.workspace,
          env: {
            ...gitEnvironment(),
            WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
            WORKBENCH_PROJECT_ROOT: resources.workspace,
            WORKBENCH_EPHEMERAL_CHECKOUT: "1",
            WORKBENCH_LOCAL_CONFIG_ROOT: root,
            WORKBENCH_DISTRIBUTION_ROOT: resolve(resources.workspace, guestDistribution),
          },
        },
      );
    await lifecycle.checkpoint();
    const workers: CIWork[] = [];
    // Readiness and outcome are one promise. A failed dependency blocks only
    // the jobs that consume it. Waiting preparations never hold a worker slot.
    function schedule<T>(id: string, phase: string, build: () => Promise<T>, ready?: Promise<void>) {
      const completion = ciCompletion<Preparation<T>>();
      const cancel = () => {
        completion.resolve({ state: "cancelled", error: new CIInterrupted() });
      };
      lifecycle.signal.addEventListener("abort", cancel, { once: true });
      workers.push({
        id,
        ...(ready ? { ready } : {}),
        prepare: async () => {
          try {
            await lifecycle.checkpoint();
            completion.resolve({ state: "ready", value: await build() });
          } catch (error) {
            if (error instanceof CIInterrupted) cancel();
            else {
              run.errors.push({ phase, message: errorMessage(error) });
              completion.resolve({ state: "failed", error });
            }
          } finally {
            lifecycle.signal.removeEventListener("abort", cancel);
          }
        },
      });
      return completion.promise;
    }
    const baseReady = needsBase
      ? schedule("base image", "container preparation", () =>
          measureCIPhase(timings, "image:base", () =>
            rehearsalImage(root, resolve(resources.workspace, guestDistribution), resources.context, plan.image),
          ),
        )
      : undefined;
    await lifecycle.checkpoint();
    for (const path of [
      plan.cache,
      required(shared.CARGO_HOME, "CI Cargo cache"),
      required(shared.RUSTUP_HOME, "CI rustup cache"),
    ])
      mkdirSync(path, { recursive: true });
    const candidateReady = needsCandidate
      ? schedule("candidate", "candidate", () => buildLocalCandidate(resources, guestDistribution, lifecycle))
      : undefined;
    const imageReady = new Map<string, Promise<Preparation<PreparedCIImage>>>();
    let previousImage: Promise<void> | undefined;
    for (const profile of profiles) {
      const result = schedule(profile, `image:${profile}`, () => prepareImage(profile), previousImage);
      imageReady.set(profile, result);
      if (plan.buildImages) previousImage = result.then(() => undefined);
    }
    for (const unit of units) {
      const { target, consumer, operation, profile, inputKey } = unit;
      const targetResult = required(targets.get(target.id), "Selected CI target");
      const multiple = targetResult.operations.length > 1;
      const report = multiple ? join(targetResult.report, "operations", operation) : targetResult.report;
      const queuedAt = performance.now();
      let admittedAt = queuedAt;
      const jobTimings: CIPhaseTiming[] = [];
      const ready = <T>(name: string, value: Promise<T> | undefined) => {
        if (!value) return Promise.resolve(undefined);
        return value.then((result) => {
          recordCIPhase(jobTimings, `wait for ${name}`, queuedAt);
          return result;
        });
      };
      const prerequisites = Promise.all([
        ready("candidate", unit.needsCandidate ? required(candidateReady, "Missing candidate preparation") : undefined),
        ready("base", unit.needsBase ? required(baseReady, "Missing base preparation") : undefined),
        ready("image", profile ? required(imageReady.get(profile), "Missing CI image preparation") : undefined),
      ] as const);
      mkdirSync(report, { recursive: true });
      const cleanupTimings: CIPhaseTiming[] = [];
      workers.push({
        id: unit.id,
        log: join(report, "job.log"),
        ready: prerequisites.then(() => {
          recordCIPhase(jobTimings, "prerequisites", queuedAt);
          admittedAt = performance.now();
        }),
        start: async () => {
          const [build, base, environment] = await prerequisites;
          recordCIPhase(jobTimings, "worker admission", admittedAt);
          const setupStarted = performance.now();
          const selectedCandidate = preparedValue(build);
          const image = preparedValue(base);
          const preparedTarget = preparedValue(environment);
          const imageExecution = profile ? profileExecutions.get(profile) : undefined;
          const shareGit =
            operation === CIOperation.Checks &&
            (preparedTarget
              ? linkedProfiles.has(preparedTarget.profile)
              : image !== undefined && target.kind !== "environment");
          const workspace = await measureCIPhase(jobTimings, "job checkout", () =>
            resources.fork(
              unit.id,
              shareGit ? (target.environment === "native" ? "private" : "linked") : "independent",
              guestDistribution,
            ),
          );
          // The frozen checkout may contain bundles from before the candidate was built.
          if (selectedCandidate)
            await measureCIPhase(jobTimings, "activate candidate bundles", () =>
              executeCI(process.execPath, ["scripts/ci-candidate.mts", "activate", selectedCandidate.directory], {
                cwd: workspace,
                env: {
                  ...gitEnvironment(),
                  GITHUB_REPOSITORY: rehearsalCandidateRepository,
                  GITHUB_SHA: selectedCandidate.revision,
                },
              }),
            );
          const gitDirectory = resources.sharedGitDirectory(workspace);
          const gitObjects = resources.sharedGitObjects(workspace);
          const jobShared: Record<string, string> = {
            ...shared,
            ...(selectedCandidate ? { WORKBENCH_CI_REPOSITORY: rehearsalCandidateRepository } : {}),
            ...cpuEnvironment(plan.resources.cpusPerJob),
            WORKBENCH_CI_TARGET: target.id,
            WORKBENCH_CI_PROGRESS: "1",
            WORKBENCH_LOCAL_CI_IMAGE: preparedTarget?.image ?? plan.image,
          };
          const jobDistribution = resolve(workspace, guestDistribution);
          const request = join(report, "request.json");
          const env = {
            ...gitEnvironment(),
            ...checkoutStorage,
            ...jobShared,
            // A rehearsal owns its frozen checkout; an enclosing hosted candidate belongs to another run.
            WORKBENCH_CI_CANDIDATE: undefined,
            WORKBENCH_LOCAL_CI_WORKSPACE: workspace,
            WORKBENCH_CI_REUSE_INPUTS: (inputConsumers.get(inputKey) ?? 0) > 1 ? "1" : undefined,
            WORKBENCH_CI_IMAGE_EXECUTION:
              imageExecution && preparedTarget
                ? JSON.stringify({ ...imageExecution, inputs: preparedTarget.inputs })
                : undefined,
            WORKBENCH_PROJECT_ROOT: workspace,
            WORKBENCH_DISTRIBUTION_ROOT: jobDistribution,
            WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          };
          const value: CIWorkerRequest = {
            version: 1,
            workspace,
            ...(gitDirectory ? { gitDirectory } : {}),
            ...(gitObjects ? { gitObjects } : {}),
            distribution: jobDistribution,
            target,
            operation,
            ...(selectedCandidate ? { candidate: selectedCandidate.directory } : {}),
            ...(consumer ? { consumer } : {}),
            reports: report,
            ...(preparedTarget
              ? { image: preparedTarget.image, profile: preparedTarget.profile }
              : image
                ? { image }
                : {}),
            cache: plan.cache,
            storage: plan.storage,
            shared: jobShared,
            adapter: resources.adapter,
            uid,
            gid,
          };
          writeFileSync(request, JSON.stringify(parseCIWorkerRequest(value)));
          recordCIPhase(jobTimings, "worker setup", setupStarted);
          return {
            command: process.execPath,
            args: [join(jobDistribution, "scripts/ci-linux/job.mjs"), request],
            env,
          };
        },
        cleanup: (descendantsActive) =>
          measureCIPhase(cleanupTimings, "cleanup", () => resources.release(unit.id, descendantsActive)),
        finish: ({ error, cleanup, logs, logIssues, logRetentionFailed, executionMilliseconds }) => {
          if (executionMilliseconds !== undefined)
            jobTimings.push({ phase: "worker elapsed", milliseconds: executionMilliseconds });
          let execution: TargetResult;
          let consumerOutcome: RunReport["consumer"];
          try {
            const returned = readWorkerReport(join(report, "job-results.json"), [target.id], report, unit.id, error);
            requireConsumerEvidence(returned, unit.consumer);
            jobTimings.push(...(returned.timings ?? []));
            consumerOutcome = returned.consumer;
            const outcome = required(returned.targets[0], "Worker target result");
            const infrastructure = returned.errors[0];
            execution =
              outcome.success && infrastructure
                ? { ...outcome, success: false, error: infrastructure.message }
                : outcome;
            run.errors.push(...returned.errors);
          } catch (failure) {
            const message = errorMessage(error ?? failure);
            execution = { id: target.id, report, success: false, error: message };
            run.errors.push({ phase: unit.id, message });
          }
          jobTimings.push(...cleanupTimings);
          run.errors.push(...cleanup);
          const failures = [
            ...(!execution.success ? [execution.error ?? "Execution failed"] : []),
            ...(logRetentionFailed ? logIssues : []),
            ...cleanup.map(({ message }) => message),
          ];
          const result = failures.length ? { ...execution, success: false, error: failures.join("; ") } : execution;
          const completed = {
            execution,
            result,
            ...logs,
            timings: jobTimings,
            logIssues,
            cleanup,
            ...(consumerOutcome ? { consumer: consumerOutcome } : {}),
          };
          writeAtomic(join(report, "operation.json"), JSON.stringify(completed, null, 2) + "\n");
          operations.set(unit.id, completed);
          run.targets[targetResult.index] = combinedOutcome(target.id, targetResult, operations);
        },
      });
    }
    await runCIWorkers(workers, plan.resources.maxJobs, lifecycle, root);
    saveImages();
    const candidateResult = await candidateReady;
    const candidate = candidateResult?.state === "ready" ? candidateResult.value : undefined;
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
        const runtime = resolve(workspace, guestDistribution);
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
              ...gitEnvironment(),
              ...checkoutStorage,
              ...shared,
              ...(candidate ? { WORKBENCH_CI_REPOSITORY: rehearsalCandidateRepository } : {}),
              ...cpuEnvironment(plan.resources.cpusPerJob),
              WORKBENCH_CI_CANDIDATE: candidate?.directory,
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
  } catch (error) {
    if (!(error instanceof CIInterrupted))
      run.errors.push({ phase: "preparation or execution", message: errorMessage(error) });
  } finally {
    run.errors.push(...(await measureCIPhase(timings, "cleanup", () => resources.close())));
    if (lifecycle.interrupted) run.errors.push({ phase: "interruption", message: new CIInterrupted().message });
    recordCIPhase(timings, "operation elapsed", elapsed);
    for (const [id, result] of operations) {
      for (const item of result.timings) timings.push({ ...item, phase: id + "/" + item.phase });
    }
    save();
  }
  console.log(runSummary(run, resources.reports));
  for (const message of runFailures(run)) writeDiagnosticText(message);
  if (!runSucceeded(run)) throw new Error(`Local CI failed; inspect ${resultsPath}`);
}

async function buildLocalCandidate(resources: CIWorkspace, guestDistribution: string, lifecycle: CILifecycle) {
  const source = resources.workspace;
  if (
    guestDistribution !== "" ||
    !existsSync(join(source, "scripts/setup-development.mts")) ||
    !existsSync(join(source, "scripts/package-workbench.mts"))
  )
    return;
  const packageMetadata = JSON.parse(readText(join(source, "package.json"))) as { name?: string };
  if (packageMetadata.name !== "@workbench/cli") return;
  const candidate = join(resources.reports, "candidate");
  return resources.prepareJob("candidate", async (root) => {
    const env = {
      ...gitEnvironment(),
      ...checkoutStorage,
      WORKBENCH_PROJECT_ROOT: root,
      WORKBENCH_DISTRIBUTION_ROOT: root,
      WORKBENCH_LOCAL_CONFIG_ROOT: resources.root,
      WORKBENCH_CI_CANDIDATE: undefined,
      WORKBENCH_RELEASE_OUTPUT: candidate,
    };
    await lifecycle.checkpoint();
    await executeCI(process.execPath, ["scripts/setup-development.mts", "--reuse-prepared"], { cwd: root, env });
    await lifecycle.checkpoint();
    await executeCI(process.execPath, ["scripts/package-workbench.mjs", "--prepared-bundles"], { cwd: root, env });
    await lifecycle.checkpoint();
    const revision = (await executeCI("git", ["rev-parse", "HEAD"], { cwd: root, env, capture: true })).trim();
    await executeCI(process.execPath, ["scripts/ci-candidate.mts", "record", candidate], {
      cwd: root,
      env: { ...env, GITHUB_REPOSITORY: rehearsalCandidateRepository, GITHUB_SHA: revision },
    });
    return { directory: candidate, revision };
  });
}

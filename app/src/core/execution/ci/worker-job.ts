import { workerRecordLimit } from "./worker-channel.js";
import { withTransferSpace } from "../../artifacts/transfer-space.js";
import { maximumBundleBytes } from "../../distribution/bundle-receipt.mts";
import { deliverImage, parsePublication } from "./worker-delivery.js";
import { qualifiedImage, saveQualification } from "./worker-qualified.js";
import { checksOnly } from "./worker-plan.js";
import { join } from "node:path";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { machine } from "node:os";
import { cacheScratchRoot } from "../../storage/storage.js";
import { withCIScratch } from "./support/ci-lifecycle.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { record, string, strings } from "../../runtime/values.mjs";
import { headAt } from "../../git/git-snapshot.js";
import { distributionRoot } from "../../projects/project-context.js";
import { executingToolPin } from "../../distribution/launcher-identity.js";
import { materializeDistribution } from "../../distribution/runtime-distribution.js";
import { projectPaths } from "../../projects/project-paths.js";
import { provisionCollectionSnapshot } from "../../collections/collection-provision.js";
import { withExecutionEnvironment, currentExecutionEnvironment } from "../environments/execution-context.js";
import { installContainerTools } from "../../toolchains/native/native-tools.js";
import {
  preparedOfflineProfile,
  prepareOfflineProfile,
  offlineProfile,
  offlineInputs,
} from "../../artifacts/offline-profiles.js";
import { executePreparedCISelection, executeHostedCISelection } from "./ci-hosted-target.js";
import { CIOperation } from "./support/ci-operations.mjs";
import { runFailures, runSucceeded, writeRunReport, errorMessage } from "./support/ci-results.mjs";
import { profileRequiresBinfmt } from "../../artifacts/image-emulation.js";
import { hostPlatform, workerAccess, fields, resolveCheckRoute } from "./ci-routing.js";
import { readConfig } from "../../projects/project-configuration.js";
import { ciTargets } from "./ci-targets.js";
import { WorkerStore, contentID, digest, workerRoot, workerStorePath } from "./worker-store.js";
import {
  sourceFiles,
  readSource,
  restoreSource,
  readImage,
  restoreImage,
  captureImage,
  findImage,
  imageSelection,
  type WorkerSource,
  type SavedImage,
} from "./worker-inputs.js";
import { acquireProcessLock, inspectProcessLock } from "../../storage/process-lock.js";

export const workerProtocol = 4;
export function runtimeRevision(project: string) {
  const root = distributionRoot(project);
  const revision = executingToolPin(root)?.revision ?? headAt(root);
  if (!revision) throw new Error("Worker requires a pinned or committed Workbench executable");
  // A source launcher can rebuild without advancing HEAD. Bind the handshake
  // and the durable request to the CLI payload as well as its source revision.
  const cli = join(root, "bundle", "main.cjs");
  return revision + "@sha256:" + digest(readBoundedFile(cli, maximumBundleBytes, "worker CLI bundle"));
}
export function requireNativePlatform(platform: string) {
  if (platform !== hostPlatform()) throw new Error("Expected " + platform + ", received " + hostPlatform());
  let actual = machine();
  if (
    process.platform === "darwin" &&
    process.arch === "x64" &&
    execFileSync("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" }).trim() === "1"
  )
    actual = "arm64";
  if (process.platform === "win32") {
    if (process.env.PROCESSOR_ARCHITEW6432)
      throw new Error("Translated Windows process cannot verify native execution");
    actual = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture",
      ],
      { encoding: "utf8" },
    ).trim();
  }
  if (!(process.arch === "arm64" ? /^(arm64|aarch64|12)$/i : /^(x64|amd64|x86_64|9)$/i).test(actual))
    throw new Error("Native CPU mismatch: " + actual);
}
export interface WorkerTask {
  id: string;
  source: WorkerSource;
  platform: string;
  operation: "checks" | "prepare" | "publish" | "export";
  publication?: { reference: string; replace?: string; manifest: string };
  targets: string[];
  mode: "native" | "emulated";
  profile?: string;
  inputs?: string;
  image?: SavedImage;
  retain: boolean;
  storage?: "shared";
  expectedManifest?: string;
  engineOnly?: boolean;
  pullOnly?: boolean;
  build: boolean;
  fresh: boolean;
}
export function parseTask(value: unknown): WorkerTask {
  const data = fields(
    value,
    [
      "source",
      "platform",
      "operation",
      "publication",
      "expectedManifest",
      "pullOnly",
      "engineOnly",
      "targets",
      "mode",
      "profile",
      "inputs",
      "image",
      "retain",
      "storage",
      "build",
      "fresh",
      "id",
    ],
    "worker request",
  );
  if (data.storage !== undefined && data.storage !== "shared") throw new Error("Unknown worker storage");
  const source = readSource(data.source);
  const id = contentID(data.id);
  const platform = string(data.platform, "Missing platform");
  const operation = data.operation,
    mode = data.mode;
  if (
    !/^(linux|windows|macos)-(x64|arm64)$/.test(platform) ||
    (operation !== "checks" && operation !== "prepare" && operation !== "publish" && operation !== "export") ||
    (mode !== "native" && mode !== "emulated")
  )
    throw new Error("Invalid worker operation");
  if (data.pullOnly !== undefined && (data.pullOnly !== true || operation !== "prepare" || data.build))
    throw new Error("Invalid registry-only request");
  if ((operation === "export") !== (data.expectedManifest !== undefined))
    throw new Error("Expected export manifest mismatch");
  if (data.engineOnly !== undefined && (data.engineOnly !== true || operation !== "prepare" || data.retain))
    throw new Error("Invalid engine-only preparation");
  const publication = parsePublication(data.publication);
  if ((operation === "publish") !== !!publication) throw new Error("Publication request mismatch");
  if (
    (operation === "publish" || operation === "export") &&
    (mode !== "native" || data.build || data.fresh || data.image || data.retain)
  )
    throw new Error("Invalid delivery options");
  const targets = strings(data.targets, "Missing worker targets");
  if ((operation === "checks") !== Boolean(targets.length) || new Set(targets).size !== targets.length)
    throw new Error("Invalid check selection");
  if (operation === "checks" && (data.build || data.fresh || data.retain))
    throw new Error("Unexpected preparation options on checks");
  if (operation === "prepare" && data.image) throw new Error("Preparation selects its image from pinned inputs");
  const profile = data.profile === undefined ? undefined : string(data.profile, "Missing profile");
  if ((operation !== "checks" || mode === "emulated" || data.image !== undefined) && !profile)
    throw new Error("Worker operation needs an image profile");
  if (profile && (!platform.startsWith("linux-") || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(profile)))
    throw new Error("Invalid Linux image selection");
  if (typeof data.retain !== "boolean" || typeof data.build !== "boolean" || typeof data.fresh !== "boolean")
    throw new Error("Invalid worker policy");
  return {
    source,
    id,
    platform,
    operation,
    targets,
    mode,
    ...(data.engineOnly ? { engineOnly: true } : {}),
    ...(data.pullOnly ? { pullOnly: true } : {}),
    ...(operation === "export" ? { expectedManifest: contentID(data.expectedManifest) } : {}),
    ...(publication ? { publication } : {}),
    retain: data.retain,
    ...(data.storage === "shared" ? { storage: data.storage } : {}),
    build: data.build,
    fresh: data.fresh,
    ...(profile ? { profile, inputs: contentID(data.inputs) } : {}),
    ...(data.image ? { image: readImage(data.image) } : {}),
  };
}
export const workerJobPath = (project: string, id: string) =>
  join(workerRoot(), "projects", digest(realpathSync(project)), "jobs", contentID(id));
export function checkTaskPlatform(job: WorkerTask) {
  if (job.mode === "native") {
    requireNativePlatform(job.platform);
    return;
  }
  if (
    job.operation !== "checks" ||
    !job.profile ||
    !job.platform.startsWith("linux-") ||
    hostPlatform() === job.platform ||
    process.platform !== "linux" ||
    profileRequiresBinfmt(job.platform.slice(6))
  )
    throw new Error("Explicit emulation requires a prepared Linux image and enabled persistent binfmt handler");
}
export function savedTask(directory: string) {
  const bytes = readBoundedFile(join(directory, "request.json"), workerRecordLimit);
  return parseTask(JSON.parse(bytes.toString()));
}
export function workerOutcome(directory: string) {
  const file = join(directory, "outcome.json");
  if (existsSync(file))
    return record(JSON.parse(readBoundedFile(file, workerRecordLimit).toString()), "Invalid worker receipt");
  const request = join(directory, "request.json");
  if (!existsSync(request)) return { state: "unknown" };
  const failed = join(directory, "launch-error");
  if (existsSync(failed)) return { state: "launch failed: " + readBoundedFile(failed, 8192).toString() };
  const owner = join(directory, "owner");
  if (existsSync(owner)) return { state: inspectProcessLock(owner).abandoned ? "incomplete" : "running" };
  // Count the launch window once, from durable submission. Reconnecting cannot extend it.
  return { state: Date.now() - statSync(request).mtimeMs < 15_000 ? "starting" : "incomplete" };
}

export function verifyCheckSelection(workspace: string, job: WorkerTask) {
  const configured = ciTargets(workspace, true);
  const profiles = readConfig(workspace).ci?.images ?? {};
  return job.targets.map((id) => {
    const target = configured.find((t) => t.id === id);
    if (!target) throw new Error("Snapshot has no CI target " + id);
    const route = resolveCheckRoute(
      target,
      {
        hosts: new Map(),
        routes: new Map([[job.platform, { routine: true, checks: job.mode === "emulated" ? "emulate" : "local" }]]),
      },
      profiles,
      true,
    );
    if (typeof route === "string" || route.platform !== job.platform || route.profile !== job.profile)
      throw new Error("Mismatched worker check recipe for " + id);
    return checksOnly(target);
  });
}

async function checkWorkspace(anchor: string, workspace: string, reports: string, job: WorkerTask, store: WorkerStore) {
  const targets = verifyCheckSelection(workspace, job);
  if (!job.profile) {
    await executeHostedCISelection(workspace, targets, reports, {
      operation: CIOperation.Checks,
      resultFile: join(reports, "results.json"),
    });
    return;
  }
  await installContainerTools(workspace);
  const architecture = job.platform.slice(6);
  const profile = offlineProfile(workspace, job.profile);
  if (offlineInputs(workspace, profile, architecture) !== job.inputs) throw new Error("Pinned image inputs changed");
  const selection = { profile: job.profile, architecture, inputs: contentID(job.inputs) };
  const prior = job.image ? undefined : await qualifiedImage(anchor, selection, workspace);
  const input = job.image ?? (prior ? undefined : findImage(store, selection));
  if (input && (input.profile !== job.profile || input.architecture !== architecture || input.inputs !== job.inputs))
    throw new Error("Unexpected worker image");
  // Local preparation qualifies the checkout. Recompute the recipe from the frozen source.
  const receipt = prior ?? (input ? await restoreImage(workspace, store, input) : undefined);
  if (!receipt)
    throw new Error("No verified image for " + job.profile + " on " + job.platform + "; prepare it before checking");
  const run = await executePreparedCISelection(workspace, targets, reports, {
    operation: CIOperation.Checks,
    profile: job.profile,
    image: receipt.image,
    preparedRuntime: true,
    architecture,
  });
  writeRunReport(join(reports, "results.json"), run);
  if (!runSucceeded(run)) throw new Error(runFailures(run).join("\n") || "Worker check failed");
}
async function prepareWorkspace(workspace: string, job: WorkerTask, store: WorkerStore) {
  const name = string(job.profile, "Missing image profile"),
    architecture = job.platform.slice(6);
  const profile = offlineProfile(workspace, name);
  if (offlineInputs(workspace, profile, architecture) !== job.inputs)
    throw new Error("Worker recipe differs from requested inputs");
  await installContainerTools(workspace);
  const retained =
    !job.pullOnly && !job.fresh && !job.build
      ? findImage(store, imageSelection(workspace, name, architecture))
      : undefined;
  if (retained) {
    await restoreImage(workspace, store, retained);
    return retained;
  }
  await prepareOfflineProfile(workspace, name, {
    architecture,
    build: job.build,
    fresh: job.fresh,
    pullOnly: !!job.pullOnly,
  });
  // Preparing and executing on the same host needs only the qualified engine
  // image. Export blocks only for a delivery or a different execution host.
  if (job.engineOnly) {
    saveQualification(
      imageSelection(workspace, name, architecture),
      preparedOfflineProfile(workspace, profile, architecture),
    );
    return;
  }
  return captureImage(workspace, store, name, architecture);
}
export function imageStoreFor(job: WorkerTask, local: WorkerStore, mount?: string) {
  if (job.storage !== "shared") return local;
  if (!mount) throw new Error("Shared cache not configured");
  return new WorkerStore(workerStorePath("", mount));
}
export async function executeTask(
  anchor: string,
  job: WorkerTask,
  store: WorkerStore,
  reports: string,
  images = store,
) {
  checkTaskPlatform(job);

  return withCIScratch(cacheScratchRoot(), "ci-worker", async (dir) => {
    const workspace = join(dir, "source");
    const estimate = sourceFiles(job.source).reduce((n, file) => n + file.bytes, 0);
    return withTransferSpace(dir, estimate, "Worker checkout", async () => {
      await restoreSource(workspace, job.source, store);
      if (existsSync(join(workspace, projectPaths.projects))) provisionCollectionSnapshot(anchor, workspace);
      const runtime = materializeDistribution(anchor, workspace, "");
      // Use the pre-authorized worker's distribution and user settings. Never launch
      // commands from the coordinator's shell environment or copy its SSH/Git config.
      return withExecutionEnvironment(
        {
          ...currentExecutionEnvironment(),
          WORKBENCH_PROJECT_ROOT: workspace,
          WORKBENCH_LOCAL_CONFIG_ROOT: anchor,
          WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          WORKBENCH_CONTAINER_CHECKOUT: realpathSync(anchor),
          WORKBENCH_DISTRIBUTION_ROOT: runtime,
          ...(runtime === workspace ? { WORKBENCH_SELF_HOSTED_SOURCE: anchor } : {}),
          WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
        },
        async () => {
          mkdirSync(reports, { recursive: true, mode: 0o700 });
          if (job.operation === "publish" || job.operation === "export")
            return deliverImage(workspace, job, images, workerAccess(anchor).registries, anchor);
          if (job.operation === "prepare") return prepareWorkspace(workspace, job, images);
          await checkWorkspace(anchor, workspace, reports, job, images);
          return undefined;
        },
      );
    });
  });
}
export async function runWorkerJob(root: string, id: string) {
  const directory = workerJobPath(root, id);
  const job = savedTask(directory);
  const access = workerAccess(root);
  if (job.id !== id || !access.actions.includes(job.operation)) throw new Error("Worker operation denied");
  const store = new WorkerStore(workerStorePath(realpathSync(root)));
  const reports = join(directory, "reports");
  const start = new Date().toISOString();
  const receipt = {
    id,
    start,
    snapshot: job.source.snapshot.identity,
    platform: job.platform,
    mode: job.mode,
    targets: job.targets,
    revision: runtimeRevision(root),
    executable: process.version,
    host: hostPlatform(),
    nativeCPU: machine(),
    profile: job.profile,
    inputs: job.inputs,
  };
  await store.use(async () => {
    const lock = acquireProcessLock(join(directory, "owner"));
    if (!lock) throw new Error("Worker request already running");
    try {
      if (existsSync(join(directory, "outcome.json"))) throw new Error("Worker request already completed");
      const images = imageStoreFor(job, store, access.sharedCache);
      // Only the actual owner handles a cancellation. A stale request can
      // never select a PID belonging to an unrelated process after a reboot.
      const cancel = () => existsSync(join(directory, "cancel"));
      const timer = setInterval(() => {
        if (!cancel()) return;
        clearInterval(timer);
        process.emit("SIGINT", "SIGINT");
      }, 800).unref();
      let image;
      try {
        if (readBoundedFile(join(directory, "runtime"), 512, "worker runtime").toString() !== receipt.revision)
          throw new Error("Worker runtime changed after dispatch");
        if (cancel()) throw new Error("Worker request cancelled before execution");
        image = await images.use(() => executeTask(root, job, store, reports, images));
        if (cancel()) throw new Error("Worker request cancelled");
      } finally {
        clearInterval(timer);
      }

      writeAtomic(
        join(directory, "outcome.json"),
        JSON.stringify({ ...receipt, state: "passed", completed: new Date().toISOString(), image }),
      );
    } catch (error) {
      writeAtomic(
        join(directory, "outcome.json"),
        JSON.stringify({
          ...receipt,
          state: "failed",
          completed: new Date().toISOString(),
          failure: errorMessage(error).slice(-8192),
        }),
      );
      throw error;
    } finally {
      lock.release();
    }
  });
}

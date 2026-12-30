import { checksOnly } from "./worker-plan.js";
import { join } from "node:path";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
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
  prepareOfflineProfile,
  offlineProfile,
  offlineInputs,
  preparedOfflineProfile,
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

export const workerProtocol = 1;
export function runtimeRevision(project: string) {
  const root = distributionRoot(project);
  const revision = executingToolPin(root)?.revision ?? headAt(root);
  if (!revision) throw new Error("Worker requires a pinned or committed Workbench executable");
  return revision;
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
  operation: "checks" | "prepare";
  targets: string[];
  mode: "native" | "emulated";
  profile?: string;
  inputs?: string;
  image?: SavedImage;
  retain: boolean;
  storage?: "shared" | "transient";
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
  if (data.storage !== undefined && data.storage !== "shared" && data.storage !== "transient")
    throw new Error("Unknown worker storage");
  const source = readSource(data.source);
  const id = contentID(data.id);
  const platform = string(data.platform, "Missing platform");
  const operation = data.operation,
    mode = data.mode;
  if (
    !/^(linux|windows|macos)-(x64|arm64)$/.test(platform) ||
    (operation !== "checks" && operation !== "prepare") ||
    (mode !== "native" && mode !== "emulated")
  )
    throw new Error("Invalid worker operation");
  if (data.storage === "shared" && !data.retain && data.operation === "prepare")
    throw new Error("Shared preparation requires retention");
  const targets = strings(data.targets, "Missing worker targets");
  if ((operation === "checks") !== Boolean(targets.length) || new Set(targets).size !== targets.length)
    throw new Error("Invalid check selection");
  if (operation === "checks" && (data.build || data.fresh || data.retain))
    throw new Error("Unexpected preparation options on checks");
  if (operation === "prepare" && data.image) throw new Error("Preparation selects its image from pinned inputs");
  const profile = data.profile === undefined ? undefined : string(data.profile, "Missing profile");
  if ((operation === "prepare" || mode === "emulated" || data.image !== undefined) && !profile)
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
    retain: data.retain,
    ...(data.storage === "shared" || data.storage === "transient" ? { storage: data.storage } : {}),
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
export function workerOutcome(directory: string) {
  const file = join(directory, "outcome.json");
  if (existsSync(file))
    return record(JSON.parse(readBoundedFile(file, 8 * 1024 * 1024).toString()), "Invalid worker receipt");
  if (!existsSync(join(directory, "request.json"))) return { state: "unknown" };
  const lock = inspectProcessLock(join(directory, "owner"));
  return { state: lock.abandoned ? "incomplete" : "running" };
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

async function checkWorkspace(workspace: string, reports: string, job: WorkerTask, store: WorkerStore) {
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
  const input = job.image ?? findImage(store, imageSelection(workspace, job.profile, architecture));
  if (input && (input.profile !== job.profile || input.architecture !== architecture || input.inputs !== job.inputs))
    throw new Error("Unexpected worker image");
  const receipt = input
    ? await restoreImage(workspace, store, input)
    : preparedOfflineProfile(workspace, profile, architecture);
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
    !job.fresh && !job.build ? findImage(store, imageSelection(workspace, name, architecture)) : undefined;
  if (retained) {
    await restoreImage(workspace, store, retained);
    return retained;
  }
  await prepareOfflineProfile(workspace, name, { architecture, build: job.build, fresh: job.fresh });
  const image = await captureImage(workspace, store, name, architecture);
  return image;
}
export function imageStoreFor(job: WorkerTask, directory: string, local: WorkerStore, mount?: string) {
  if (job.storage === "transient") return new WorkerStore(join(directory, "transfer"));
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
    await restoreSource(workspace, job.source, store);
    if (existsSync(join(workspace, projectPaths.projects))) provisionCollectionSnapshot(anchor, workspace);
    const runtime = materializeDistribution(anchor, workspace, "");
    // Use the pre-authorized worker's distribution and user settings. Never launch
    // commands from the coordinator's shell environment or copy its SSH/Git config.
    return withExecutionEnvironment(
      {
        ...currentExecutionEnvironment(),
        WORKBENCH_LOCAL_CONFIG_ROOT: anchor,
        WORKBENCH_EPHEMERAL_CHECKOUT: "1",
        WORKBENCH_CONTAINER_CHECKOUT: realpathSync(anchor),
        WORKBENCH_DISTRIBUTION_ROOT: runtime,
        WORKBENCH_COLLECTIONS_MATERIALIZED: "1",
      },
      async () => {
        mkdirSync(reports, { recursive: true, mode: 0o700 });
        if (job.operation === "prepare") return prepareWorkspace(workspace, job, images);
        await checkWorkspace(workspace, reports, job, images);
        return undefined;
      },
    );
  });
}
export async function runWorkerJob(root: string, id: string) {
  const directory = workerJobPath(root, id);
  const job = parseTask(JSON.parse(readBoundedFile(join(directory, "request.json"), 8 * 1024 * 1024).toString()));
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
      const images = imageStoreFor(job, directory, store, access.sharedCache);
      // Only the actual owner handles a cancellation. A stale request can
      // never select a PID belonging to an unrelated process after a reboot.
      const cancel = () => existsSync(join(directory, "cancel"));
      const timer = setInterval(() => {
        if (cancel()) process.emit("SIGINT", "SIGINT");
      }, 800).unref();
      let image;
      try {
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

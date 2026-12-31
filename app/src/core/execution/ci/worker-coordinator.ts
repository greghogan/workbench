import { connectWorker } from "./worker-ssh.js";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { isDeepStrictEqual } from "node:util";
import { receiveDelivery, assertPublicationAllowed } from "./worker-delivery.js";
import { qualifiedImage } from "./worker-qualified.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { type LocalCIOptions } from "./local-ci.js";
import { type routedPlan } from "./worker-plan.js";
import { readRouting, type CheckRoute, type Worker, type Routing, type WorkerOperation } from "./ci-routing.js";
import { workerRoot, workerStorePath, digest, WorkerStore, content, contentID } from "./worker-store.js";
import {
  type WorkerSource,
  storeSource,
  sourceFiles,
  imageSelection,
  findImage,
  verifyTransfer,
  retainImage,
  imageFiles,
  captureImage,
  readImage,
  type SavedImage,
} from "./worker-inputs.js";
import { workerSnapshot } from "./worker-snapshot.js";
import { runtimeRevision, workerProtocol, executeTask, type WorkerTask } from "./worker-job.js";
import {
  workerRecordLimit,
  workerRequestRecord,
  sendContent,
  getContent,
  type Channel,
  type Message,
} from "./worker-channel.js";
import { record, string, strings } from "../../runtime/values.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { ownedPath } from "../../runtime/paths.js";
import { prepareOfflineProfile } from "../../artifacts/offline-profiles.js";
import { errorMessage, runSucceeded } from "./support/ci-results.mjs";
import { readWorkerReport } from "./support/ci-worker-results.mjs";

export async function workerSession<T>(
  root: string,
  worker: Worker,
  action: WorkerOperation,
  operation: (link: Channel) => Promise<T>,
  inspect = false,
) {
  if (!worker.actions.includes(action)) throw new Error(worker.alias + " does not allow " + action);
  return connectWorker(worker.alias, async (link) => {
    const revision = runtimeRevision(root);
    const reply = await link.request({
      op: "hello",
      version: workerProtocol,
      revision,
      platform: worker.platform,
      action,
      inspect,
      sharedSource: !!worker.sharedSource,
      sharedCache: !!worker.sharedCache,
    });
    if (
      !revision ||
      reply.platform !== worker.platform ||
      reply.version !== workerProtocol ||
      reply.revision !== revision ||
      !strings(reply.operations, "Missing worker permissions").includes(action)
    )
      throw new Error("Worker platform, permissions or executable pin mismatch");
    if (inspect) return operation(link);
    return sourceStore(retained(root), worker).use(() => retained(root, worker).use(() => operation(link)));
  });
}
function authorized(routing: Routing, alias: string) {
  const host = routing.hosts.get(alias);
  if (!host) throw new Error("No authorized worker " + alias + " for this checkout");
  return host;
}
export function retained(root: string, worker?: Worker) {
  const base = worker?.sharedCache;
  return new WorkerStore(workerStorePath(realpathSync(root), base));
}
export function sourceStore(store: WorkerStore, worker: Worker) {
  return worker.sharedSource ? new WorkerStore(workerStorePath("", worker.sharedSource)) : store;
}
function runDirectory(root: string, id: string) {
  return join(workerRoot(), "projects", digest(realpathSync(root)), "outgoing", contentID(id));
}
export function resultEvidence(task: WorkerTask, result: Message, revision: string) {
  if (
    result.id !== task.id ||
    result.snapshot !== task.source.snapshot.identity ||
    result.revision !== revision ||
    result.mode !== task.mode ||
    result.platform !== task.platform ||
    !isDeepStrictEqual(result.targets, task.targets) ||
    result.inputs !== task.inputs ||
    result.profile !== task.profile
  )
    throw new Error("Worker result does not match this request, inputs or runtime");
}
function progressOffset(directory: string) {
  const path = join(directory, "log-offset");
  if (!existsSync(path)) return 0;
  const n = Number(readBoundedFile(path, 24, "worker log position").toString());
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid saved worker log offset");
  return n;
}
async function receiveOutcome(
  root: string,
  link: Channel,
  task: WorkerTask,
  worker: Worker,
  store: WorkerStore,
  message: Message,
  destination?: string,
) {
  const directory = runDirectory(root, task.id);
  const checkpoint = join(directory, "log-offset");
  let displayed = progressOffset(directory);
  while (message.progress !== undefined) {
    const bytes = Buffer.from(string(message.progress, "Invalid progress"), "base64");
    process.stderr.write(bytes);
    displayed += bytes.length;
    writeAtomic(checkpoint, String(displayed), 0o600);
    message = await link.receive();
  }
  const result = record(message.result, "Missing worker result");
  if (result.state !== "passed" && result.state !== "failed")
    throw new Error(
      task.id + " is " + String(result.state) + "; inspect the original host before starting a replacement",
    );
  resultEvidence(task, result, runtimeRevision(root));
  const files = Object.entries(record(message.files, "Missing check reports")).map(([path, file]) => {
    if (
      !/^(?:reports\/|job\.log$)/.test(path) ||
      path.includes("\\") ||
      path.split("/").some((p) => !p || p === "." || p === ".." || p.includes(":"))
    )
      throw new Error("Invalid worker output name");
    return { path, file: content(file) };
  });
  const delivery = task.operation === "publish" || task.operation === "export";
  const image = result.image === undefined ? undefined : readImage(result.image);
  if (
    image &&
    ((task.operation !== "prepare" && !delivery) ||
      image.inputs !== task.inputs ||
      image.profile !== task.profile ||
      image.architecture !== task.platform.slice(6))
  )
    throw new Error("Stale worker image result");
  await getContent(
    link,
    store,
    files.map((row) => row.file),
  );
  for (const { path, file } of files) {
    const location = ownedPath(directory, path);
    mkdirSync(dirname(location), { recursive: true });
    const stage = location + "." + randomUUID();
    try {
      await store.restore(file, stage);
      renameSync(stage, location);
    } finally {
      rmSync(stage, { force: true });
    }
  }
  if (image && task.retain) {
    const destination = retained(root, worker);
    await destination.use(async () => {
      if (!worker.sharedCache) await getContent(link, destination, imageFiles(image));
      if (findImage(destination, image)?.manifest !== image.manifest) await verifyTransfer(destination, image);
      retainImage(destination, image);
    });
  }
  if (
    result.state === "passed" &&
    task.operation === "checks" &&
    !files.some((row) => row.path === "reports/results.json")
  )
    throw new Error("Worker returned no check report");
  if (result.state === "passed" && task.operation === "checks") {
    const reports = join(directory, "reports");
    const run = readWorkerReport(join(reports, "results.json"), task.targets, reports, "worker");
    if (!runSucceeded(run)) throw new Error("Returned report does not confirm the selected checks");
  }
  if (result.state === "passed" && task.operation === "prepare" && !image && !task.engineOnly)
    throw new Error("Worker has no verified image");
  const delivered =
    delivery && result.state === "passed"
      ? await receiveDelivery(root, worker, link, task, result.image, destination)
      : undefined;
  const receipt = {
    ...result,
    ...(delivered ? { image: delivered } : {}),
    host: worker.alias,
    files: Object.fromEntries(files.map((row) => [row.path, row.file])),
    retained: !!image && task.retain,
  };
  writeAtomic(join(directory, "result.json"), JSON.stringify(receipt, null, 2) + "\n");
  writeDiagnosticText(
    worker.alias + " " + task.platform + " " + task.mode + " " + result.state + "; evidence " + directory,
  );

  if (result.state !== "passed") throw new Error(string(result.failure, "Remote check failed"));
  return delivered ?? image;
}
export async function remoteTask(
  root: string,
  host: Worker,
  link: Channel,
  task: WorkerTask,
  store: WorkerStore,
  destination?: string,
) {
  if (host.sharedCache) task.storage = "shared";

  const dir = runDirectory(root, task.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeAtomic(
    join(dir, "request.json"),
    workerRequestRecord({ host: host.alias, revision: runtimeRevision(root), task, destination }),
  );
  writeDiagnosticText(
    "Worker " + host.alias + " request " + task.id + " (" + task.platform + ", " + task.source.snapshot.identity + ")",
  );
  const preflight = await link.request({ op: "probe", task });
  if (
    preflight.ready !== true ||
    typeof preflight.space !== "number" ||
    typeof preflight.cpus !== "number" ||
    preflight.cpus < 1
  )
    throw new Error("Worker preflight failed");
  const sourceBytes = sourceFiles(task.source).reduce((n, f) => n + f.bytes, 0);
  const bytes = task.image?.archive.bytes ?? 0;
  const warm = task.image && preflight.image && readImage(preflight.image).manifest === task.image.manifest;
  const peak = sourceBytes * 2 + (warm ? 0 : bytes * 2);
  writeDiagnosticText(
    host.alias +
      " preflight: " +
      String(preflight.cpus) +
      " CPUs; " +
      String(peak) +
      " estimated scratch bytes; " +
      String(preflight.space) +
      " available",
  );
  if (peak > preflight.space) throw new Error("Insufficient temporary space on " + host.alias);
  if (warm) writeDiagnosticText("Worker has the matching image. Reusing verified content.");
  if (!host.sharedSource) await sendContent(link, store, sourceFiles(task.source));
  if (task.image && !host.sharedCache) await sendContent(link, store, imageFiles(task.image), task.id);
  const result = await link.request({ op: "start", id: task.id, task, wait: true, offset: progressOffset(dir) });
  return receiveOutcome(root, link, task, host, store, result, destination);
}
export function request(source: WorkerSource, platform: string): WorkerTask {
  return {
    source,
    id: digest(randomUUID()),
    operation: "checks",
    targets: [],
    mode: "native",
    platform,
    retain: false,
    build: false,
    fresh: false,
  };
}
export async function prepareOnWorker(
  root: string,
  profile: string,
  options: {
    architecture?: string;
    build?: boolean;
    fresh?: boolean;
    pullOnly?: boolean;
    assembleOnly?: boolean;
    refreshBootstrap?: boolean;
  },
  routing = readRouting(root),
) {
  const architecture = options.architecture ?? process.arch;
  const platform = "linux-" + architecture;
  const name = routing.routes.get(platform)?.prepare;
  if (!name || name === "local" || name === "emulate") return false;
  if (name === "off") throw new Error("Preparation disabled for " + platform);
  if (options.assembleOnly || options.refreshBootstrap)
    throw new Error("Explicit worker preparation requires a qualified image; unsupported build options");
  const host = authorized(routing, name);
  const store = retained(root);
  await store.use(async () => {
    await workerSession(root, host, "prepare", async (link) => {
      const snapshot = await workerSnapshot(root);
      const source = await storeSource(root, snapshot, sourceStore(store, host));
      const key = imageSelection(root, profile, architecture);
      const task: WorkerTask = {
        ...request(source, platform),
        operation: "prepare",
        profile,
        inputs: key.inputs,
        build: options.build === true,
        fresh: options.fresh === true,
        ...(options.pullOnly ? { pullOnly: true } : {}),
        retain: false,
      };
      const image = await remoteTask(root, host, link, task, store);
      if (!image) throw new Error("Worker has no image");
      writeDiagnosticText(
        "Verified image " + image.manifest + " for " + profile + " (" + platform + ") retained on " + host.alias,
      );
    });
  });
  return true;
}

export async function runRoutedChecks(
  root: string,
  options: LocalCIOptions,
  selection: NonNullable<ReturnType<typeof routedPlan>>,
) {
  const { routing, plan } = selection;
  const store = retained(root);
  await store.use(async () => {
    const snapshot = await workerSnapshot(root);
    const captured = await storeSource(root, snapshot, store);
    const sourceFor = async (worker?: Worker) => {
      if (worker?.sharedSource) {
        const shared = sourceStore(store, worker);
        await shared.use(() => {
          shared.copyFrom(store, sourceFiles(captured));
        });
      }
      return captured;
    };
    const prepared = new Map<string, SavedImage>();
    async function imageFor(route: CheckRoute, checkHost?: Worker) {
      if (!route.profile) return;
      const architecture = route.platform.slice(6);
      const selection = imageSelection(root, route.profile, architecture);
      const prepareHost = routing.hosts.get(route.prepare);
      const cache = retained(root, prepareHost ?? checkHost);
      const key = JSON.stringify([selection, route.prepare, checkHost?.alias]);
      if (!options.buildImages && !options.registryImages) {
        // An execution host with usable inputs should work even if its builder is offline.
        if (checkHost) {
          const inventory = await workerSession(root, checkHost, "checks", (link) =>
            link.request({ op: "selection", platform: route.platform, ...selection }),
          );
          if (inventory.qualified === true || inventory.image !== undefined) return;
        } else if (await qualifiedImage(root, selection)) return;
        const prior = prepared.get(key) ?? findImage(cache, selection) ?? findImage(store, selection);
        if (prior) return prior;
        if (route.prepare === "off") return;
      }
      if (route.prepare === "off") throw new Error("Image preparation is disabled for " + route.platform);
      if (prepareHost) {
        const result = await workerSession(root, prepareHost, "prepare", async (link) => {
          const source = await sourceFor(prepareHost);
          const task: WorkerTask = {
            ...request(source, route.platform),
            operation: "prepare",
            profile: selection.profile,
            inputs: selection.inputs,
            ...(prepareHost.alias === route.host ? { engineOnly: true } : {}),
            build: !!options.buildImages,
            fresh: false,
            ...(options.registryImages ? { pullOnly: true } : {}),
            retain:
              prepareHost.alias !== route.host &&
              (!prepareHost.sharedCache || prepareHost.sharedCache !== checkHost?.sharedCache),
          };
          return remoteTask(root, prepareHost, link, task, store);
        });
        if (prepareHost.alias === route.host) return;
        if (!result) throw new Error("Remote preparation failed to produce an image");
        if (prepareHost.sharedCache && prepareHost.sharedCache === checkHost?.sharedCache) return;
        prepared.set(key, result);
        return result;
      }
      if (process.platform !== "linux")
        throw new Error("Select a Linux preparation worker or retain a verified image for " + route.platform);
      await prepareOfflineProfile(root, route.profile, {
        architecture,
        build: !!options.buildImages,
        pullOnly: !!options.registryImages,
      });
      if (!checkHost) return;
      const result = await captureImage(root, cache, route.profile, architecture);
      prepared.set(key, result);
      return result;
    }
    // Reuse one snapshot across all requested roots. A job never runs directly
    // against the user's mutable checkout, even on shared storage.
    const groups = new Map<string, typeof plan.selected>();
    for (const row of plan.selected) {
      const key = JSON.stringify(row.route);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    const failures: string[] = [];
    // Independent machines can run concurrently. Serialize routes that
    // use the same builder or executor, including local emulation.
    const tails = new Map<string, Promise<void>>();
    const jobs = [...groups.values()].map((rows) => {
      const route = rows[0]?.route;
      if (!route) throw new Error("Empty worker route");
      const hosts = [route.host, ...(route.profile && route.prepare !== "off" ? [route.prepare] : [])].map((name) =>
        name === "emulate" ? "local" : name,
      );
      const ready = Promise.all(hosts.map((name) => tails.get(name) ?? Promise.resolve()));
      const job = ready.then(() => execute(route, rows));
      for (const host of hosts) tails.set(host, job);
      return job;
    });
    async function execute(route: CheckRoute, rows: typeof plan.selected) {
      try {
        const worker = routing.hosts.get(route.host);
        const ids = rows.map((row) => row.target.id);
        const source = await sourceFor(worker);
        const image = await imageFor(route, worker);
        const task: WorkerTask = {
          ...request(source, route.platform),
          targets: ids,
          mode: route.mode,
          ...(route.profile
            ? { profile: route.profile, inputs: imageSelection(root, route.profile, route.platform.slice(6)).inputs }
            : {}),
          ...(image ? { image } : {}),
        };
        if (worker) {
          // A worker can own the only copy. Bridge distinct coordinator-visible
          // stores only; the SSH inventory negotiates missing blocks on the host.
          if (image) {
            const area = retained(root, routing.hosts.get(route.prepare) ?? worker);
            const from = area.missing(imageFiles(image)).length ? store : area;
            const destination = worker.sharedCache ? retained(root, worker) : store;
            if (from.directory !== destination.directory) {
              const copy = () => {
                destination.copyFrom(from, imageFiles(image));
              };
              if (worker.sharedCache) await destination.use(copy);
              else copy();
            }
          }
          await workerSession(root, worker, "checks", (link) => remoteTask(root, worker, link, task, store));
        } else {
          const directory = runDirectory(root, task.id);
          mkdirSync(directory, { recursive: true });
          const reports = join(directory, "reports");
          writeDiagnosticText("Running " + route.platform + " " + route.mode + " checks. Reports: " + reports);
          const revision = runtimeRevision(root);
          const start = new Date().toISOString();
          const finish = (state: "passed" | "failed", failure?: string) => {
            writeAtomic(
              join(directory, "result.json"),
              JSON.stringify({
                id: task.id,
                snapshot: snapshot.identity,
                platform: route.platform,
                mode: route.mode,
                targets: ids,
                profile: task.profile,
                inputs: task.inputs,
                revision,
                start,
                completed: new Date().toISOString(),
                state,
                failure,
              }) + "\n",
            );
          };
          try {
            const area = retained(root, routing.hosts.get(route.prepare));
            const images = image && !area.missing(imageFiles(image)).length ? area : store;
            await images.use(() => executeTask(root, task, store, reports, images));
            finish("passed");
          } catch (error) {
            finish("failed", errorMessage(error));
            throw error;
          }
        }
      } catch (error) {
        failures.push(route.host + ": " + errorMessage(error));
      }
    }
    await Promise.all(jobs);
    if (failures.length) throw new Error("Routed checks failed:\n" + failures.join("\n"));
  });
}
export async function workerMaintenance(root: string, name: string, options: { resume?: string; cancel?: string }) {
  const routing = readRouting(root);
  const store = retained(root);
  const host = authorized(routing, name);
  const selected = options.resume ?? options.cancel;
  if (selected) {
    const id = contentID(selected);
    const saved = record(
      JSON.parse(readBoundedFile(join(runDirectory(root, id), "request.json"), workerRecordLimit).toString()),
      "Missing local request",
    );
    if (saved.host !== name || saved.revision !== runtimeRevision(root))
      throw new Error("Worker or coordinator changed since submission");
    const { parseTask } = await import("./worker-job.js");
    const task = parseTask(saved.task);
    if (task.publication) assertPublicationAllowed(task.publication, host.registries);
    if (task.id !== id) throw new Error("Mismatched saved worker request");
    const destination =
      saved.destination === undefined ? undefined : string(saved.destination, "Invalid export directory");
    await store.use(() =>
      workerSession(root, host, task.operation, async (link) => {
        if (options.cancel) {
          console.log(JSON.stringify(await link.request({ op: "cancel", id })));
          return;
        }
        const reply = await link.request({
          op: "resume",
          id,
          wait: true,
          offset: progressOffset(runDirectory(root, id)),
        });
        // A dropped upload has a local request but no durable start. Only an
        // explicit unknown from the original peer permits resubmission of that ID.
        if (reply.result && record(reply.result, "Missing request status").state === "unknown") {
          await remoteTask(root, host, link, task, store, destination);
          return;
        }
        await receiveOutcome(root, link, task, host, store, reply, destination);
      }),
    );
    return;
  }
  throw new Error("Select --resume or --cancel");
}

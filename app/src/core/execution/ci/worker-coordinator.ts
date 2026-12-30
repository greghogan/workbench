import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, renameSync } from "node:fs";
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
  restoreImage,
  type SavedImage,
} from "./worker-inputs.js";
import { workerSnapshot } from "./worker-snapshot.js";
import { runtimeRevision, workerProtocol, executeTask, type WorkerTask } from "./worker-job.js";
import { connectWorker, sendContent, getContent, type Channel, type Message } from "./worker-channel.js";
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
function retained(root: string, worker?: Worker) {
  const base = worker?.sharedCache;
  return new WorkerStore(workerStorePath(realpathSync(root), base));
}
function sourceStore(store: WorkerStore, worker: Worker) {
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
    JSON.stringify(result.targets) !== JSON.stringify(task.targets) ||
    result.inputs !== task.inputs ||
    result.profile !== task.profile
  )
    throw new Error("Worker result does not match this request, inputs or runtime");
}
async function receiveOutcome(
  root: string,
  link: Channel,
  task: WorkerTask,
  worker: Worker,
  store: WorkerStore,
  message: Message,
) {
  while (message.progress !== undefined) {
    process.stderr.write(Buffer.from(string(message.progress, "Invalid progress"), "base64"));
    message = await link.receive();
  }
  const result = record(message.result, "Missing worker result");
  if (result.state !== "passed" && result.state !== "failed")
    throw new Error(
      task.id + " is " + String(result.state) + "; inspect the original host before starting a replacement",
    );
  resultEvidence(task, result, runtimeRevision(root));
  const directory = runDirectory(root, task.id);
  const files = Object.entries(record(message.files, "Missing check reports")).map(([path, file]) => {
    if (
      !/^(?:reports\/|job\.log$)/.test(path) ||
      path.includes("\\") ||
      path.split("/").some((p) => !p || p === "." || p === ".." || p.includes(":"))
    )
      throw new Error("Invalid worker output name");
    return { path, file: content(file) };
  });
  const image = result.image === undefined ? undefined : readImage(result.image);
  if (
    image &&
    (task.operation !== "prepare" ||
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
  if (result.state === "passed" && task.operation === "prepare" && !image)
    throw new Error("Worker has no verified image");
  const receipt = {
    ...result,
    host: worker.alias,
    files: Object.fromEntries(files.map((row) => [row.path, row.file])),
    retained: !!image && task.retain,
  };
  writeAtomic(join(directory, "result.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(worker.alias + " " + task.platform + " " + task.mode + " " + result.state + "; evidence " + directory);
  if (task.storage === "transient" && result.state === "passed") await link.request({ op: "ack", id: task.id });
  if (result.state !== "passed") throw new Error(string(result.failure, "Remote check failed"));
  return image;
}
async function remoteTask(root: string, host: Worker, link: Channel, task: WorkerTask, store: WorkerStore) {
  if (host.sharedCache) task.storage = "shared";
  else if (host.retention === "coordinator") task.storage = "transient";
  const dir = runDirectory(root, task.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeAtomic(
    join(dir, "request.json"),
    JSON.stringify({ host: host.alias, revision: runtimeRevision(root), task }) + "\n",
  );
  console.log(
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
  const peak = sourceBytes * 2 + (warm ? 0 : bytes * 3);
  console.log(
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
  if (warm) console.log("Worker has the matching image. Reusing verified content.");
  if (!host.sharedSource) await sendContent(link, store, sourceFiles(task.source));
  if (task.image && !host.sharedCache) await sendContent(link, store, imageFiles(task.image), task.id);
  const result = await link.request({ op: "start", id: task.id, task, wait: true });
  return receiveOutcome(root, link, task, host, store, result);
}
function request(source: WorkerSource, platform: string): WorkerTask {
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
  if (!name || name === "local") return false;
  if (name === "off") throw new Error("Preparation disabled for " + platform);
  if (options.assembleOnly || options.refreshBootstrap || options.pullOnly)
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
        retain: host.retention !== "worker",
      };
      const image = await remoteTask(root, host, link, task, store);
      if (!image) throw new Error("Worker has no image");
      if (task.retain) {
        console.log("Retained verified image " + image.manifest + " for " + profile + " (" + platform + ")");
        if (process.platform === "linux" && process.arch === architecture)
          await restoreImage(root, retained(root, host), image);
      }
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
  if (options.release === true && plan.selected.some(({ target }) => target.kind === "native"))
    throw new Error("Routed runs are checks only; use --no-release");
  await store.use(async () => {
    const snapshot = await workerSnapshot(root);
    const captured = new Map<string, WorkerSource>();
    const sourceFor = async (worker?: Worker) => {
      const area = worker ? sourceStore(store, worker) : store;
      const saved = captured.get(area.directory);
      if (saved) return saved;
      const source = await storeSource(root, snapshot, area);
      captured.set(area.directory, source);
      return source;
    };
    const prepared = new Map<string, SavedImage>();
    async function imageFor(route: CheckRoute, checkHost?: Worker) {
      if (!route.profile) return;
      const architecture = route.platform.slice(6);
      const selection = imageSelection(root, route.profile, architecture);
      const prepareHost = routing.hosts.get(route.prepare);
      const cache = retained(root, prepareHost ?? checkHost);
      const key = JSON.stringify([selection, route.prepare, route.retention, checkHost?.alias]);
      const prior = prepared.get(key) ?? findImage(cache, selection);
      if (prior && !options.buildImages && !options.registryImages) return prior;
      if (route.prepare === "off") {
        if (checkHost && !checkHost.actions.includes("prepare")) return;
        throw new Error("No verified inputs; preparation is disabled for " + route.platform);
      }
      if (prepareHost) {
        const result = await workerSession(root, prepareHost, "prepare", async (link) => {
          const source = await sourceFor(prepareHost);
          const task: WorkerTask = {
            ...request(source, route.platform),
            operation: "prepare",
            profile: selection.profile,
            inputs: selection.inputs,
            build: !!options.buildImages,
            fresh: !!options.registryImages,
            retain: route.retention !== "worker" || prepareHost.alias !== route.host,
          };
          return remoteTask(root, prepareHost, link, task, store);
        });
        if (!result) throw new Error("Remote preparation failed to produce an image");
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
    for (const rows of groups.values()) {
      const route = rows[0]?.route;
      if (!route) continue;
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
          const copy = () => {
            if (image && store.missing(imageFiles(image)).length) {
              const from = retained(root, routing.hosts.get(route.prepare) ?? worker);
              for (const hash of store.missing(imageFiles(image))) store.put(hash, from.read(hash));
            }
          };
          if (!worker.sharedCache) copy();
          else if (image) {
            const cache = retained(root, worker);
            await cache.use(() => {
              const from = retained(root, routing.hosts.get(route.prepare) ?? worker);
              for (const hash of cache.missing(imageFiles(image))) cache.put(hash, from.read(hash));
            });
          }
          await workerSession(root, worker, "checks", (link) => remoteTask(root, worker, link, task, store));
        } else {
          const directory = runDirectory(root, task.id);
          mkdirSync(directory, { recursive: true });
          const reports = join(directory, "reports");
          console.log("Running " + route.platform + " " + route.mode + " checks. Reports: " + reports);
          await executeTask(root, task, store, reports);
          writeAtomic(
            join(directory, "result.json"),
            JSON.stringify({
              id: task.id,
              snapshot: snapshot.identity,
              platform: route.platform,
              mode: route.mode,
              targets: ids,
              state: "passed",
              revision: runtimeRevision(root),
            }) + "\n",
          );
        }
      } catch (error) {
        failures.push(route.host + ": " + errorMessage(error));
      }
    }
    if (failures.length) throw new Error("Routed checks failed:\n" + failures.join("\n"));
  });
}
export async function workerMaintenance(
  root: string,
  name: string,
  options: { resume?: string; cancel?: string; prune?: boolean },
) {
  const routing = readRouting(root);
  const store = retained(root);
  if (name === "local") {
    if (options.resume || options.cancel) throw new Error("Request management requires a worker alias");
    const here = store.inspect(!!options.prune);
    const mounts = new Set(
      [...routing.hosts.values()].flatMap((h) => [h.sharedSource, h.sharedCache]).filter((p): p is string => !!p),
    );
    const mapped = [...mounts].map((path) => {
      try {
        return { path, ...new WorkerStore(workerStorePath("", path)).inspect(!!options.prune) };
      } catch (error) {
        return { path, unavailable: errorMessage(error) };
      }
    });
    console.log(JSON.stringify(mapped.length ? { ...here, mapped } : here));
    return;
  }
  const host = authorized(routing, name);
  const selected = options.resume ?? options.cancel;
  if (selected) {
    const id = contentID(selected);
    const saved = record(
      JSON.parse(readBoundedFile(join(runDirectory(root, id), "request.json"), 8 * 1024 * 1024).toString()),
      "Missing local request",
    );
    if (saved.host !== name || saved.revision !== runtimeRevision(root))
      throw new Error("Worker or coordinator changed since submission");
    const { parseTask } = await import("./worker-job.js");
    const task = parseTask(saved.task);
    await store.use(() =>
      workerSession(root, host, task.operation, async (link) => {
        if (options.cancel) {
          console.log(JSON.stringify(await link.request({ op: "cancel", id })));
          return;
        }
        const reply = await link.request({ op: "resume", id, wait: true });
        // A dropped upload has a local request but no durable start. Only an
        // explicit unknown from the original peer permits resubmission of that ID.
        if (reply.result && record(reply.result, "Missing request status").state === "unknown") {
          await remoteTask(root, host, link, task, store);
          return;
        }
        await receiveOutcome(root, link, task, host, store, reply);
      }),
    );
    return;
  }
  const action = options.prune ? "prune" : host.actions.includes("checks") ? "checks" : "prepare";
  const result = await workerSession(root, host, action, (link) => link.receive(), true);
  console.log(JSON.stringify(result.cache));
}

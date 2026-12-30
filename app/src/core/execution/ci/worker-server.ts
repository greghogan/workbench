import { join, relative } from "node:path";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  readdirSync,
  statSync,
  statfsSync,
  readSync,
  openSync,
  closeSync,
} from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Channel } from "./worker-channel.js";
import { workerAccess, hostPlatform, type WorkerOperation } from "./ci-routing.js";
import { WorkerStore, workerStorePath, contentID, content, type Content } from "./worker-store.js";
import { readImage, imageFiles, sourceFiles, findImage, checkSpace } from "./worker-inputs.js";
import {
  imageStoreFor,
  workerOutcome,
  checkTaskPlatform,
  workerJobPath,
  workerProtocol,
  runtimeRevision,
  parseTask,
} from "./worker-job.js";
import { strings, string } from "../../runtime/values.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { writeNew } from "../../runtime/file-publication.mjs";
import { errorMessage } from "./support/ci-results.mjs";
import { distributionRoot } from "../../projects/project-context.js";

export async function reportFiles(directory: string, store: WorkerStore) {
  const files: Record<string, Content> = {};
  async function collect(root: string) {
    if (!existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const file = join(root, entry.name);
      if (entry.isDirectory()) await collect(file);
      else if (entry.isFile() && lstatSync(file).nlink === 1) {
        const name = relative(directory, file).replaceAll("\\", "/");
        files[name] = await store.capture(file);
      }
    }
  }
  await collect(join(directory, "reports"));
  if (existsSync(join(directory, "job.log"))) files["job.log"] = await store.capture(join(directory, "job.log"));
  return files;
}

function authorize(actions: WorkerOperation[], op: unknown): WorkerOperation {
  const action = actions.find((key) => key === op);
  if (!action) throw new Error("Worker does not allow " + String(op));
  return action;
}
// Check only fixed host tools here. Recipe discovery belongs to the verified
// snapshot and must never evaluate a coordinator-supplied command before admission.
export function workerCapacity(task: ReturnType<typeof parseTask>, directory: string) {
  checkTaskPlatform(task);
  const tools = ["git", ...(task.profile || task.targets.some((t) => t.includes(":devcontainer:")) ? ["docker"] : [])];
  for (const tool of tools) {
    try {
      const args = tool === "git" ? ["--version"] : ["version", "--format", "{{.Server.Os}}"];
      const answer = execFileSync(tool, args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (tool === "docker" && answer !== "linux") throw new Error("Expected Linux containers");
    } catch (error) {
      throw new Error("Worker needs working " + tool + ": " + errorMessage(error), { cause: error });
    }
  }
  const { bavail, bsize } = statfsSync(directory);
  const source = sourceFiles(task.source).reduce((n, f) => n + f.bytes, 0);
  checkSpace(directory, source * 2);
  return { space: bavail * bsize, cpus: availableParallelism(), freeMemory: freemem(), tools };
}
async function dispatch(root: string, task: ReturnType<typeof parseTask>) {
  const directory = workerJobPath(root, task.id);
  if (existsSync(join(directory, "request.json"))) return;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Exclusive durable request ownership precedes execution. Never retry an
  // interrupted build merely because the coordinator's SSH connection went away.
  writeNew(join(directory, "request.json"), JSON.stringify(task) + "\n", 0o600);
  const log = openSync(join(directory, "job.log"), "wx", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [join(distributionRoot(root), "bin/workbench.mjs"), "ci", "worker", "--execute", task.id],
      {
        cwd: root,
        env: { ...process.env, WORKBENCH_PROJECT_ROOT: root },
        windowsHide: true,
        stdio: ["ignore", log, log],
        detached: true,
      },
    );
    await once(child, "spawn");
    child.unref();
  } finally {
    closeSync(log);
  }
}
async function results(directory: string, store: WorkerStore, link: Channel, wait: boolean) {
  let sent = 0;
  const log = join(directory, "job.log");
  const starting = Date.now() + 15_000;
  for (;;) {
    const result = workerOutcome(directory);
    if (existsSync(log)) {
      const bytes = statSync(log).size;
      if (bytes > sent) {
        const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, bytes - sent));
        const fd = openSync(log, "r");
        try {
          const n = readSync(fd, buffer, 0, buffer.length, sent);
          if (n > 0) {
            sent += n;
            await link.send({ progress: buffer.subarray(0, n).toString("base64") });
            continue;
          }
        } finally {
          closeSync(fd);
        }
      }
    }
    if (wait && (result.state === "running" || (result.state === "incomplete" && Date.now() < starting))) {
      await delay(600);
      continue;
    }
    const files = result.state === "passed" || result.state === "failed" ? await reportFiles(directory, store) : {};
    await link.send({ result, files });
    return [...Object.values(files), ...(result.image ? imageFiles(readImage(result.image)) : [])];
  }
}
async function takeUpload(link: Channel, store: WorkerStore, body: unknown) {
  if (!Array.isArray(body)) throw new Error("Missing worker file inventory");
  const files = body.map(content);
  const missing = store.missing(files);
  checkSpace(store.directory, missing.length * 4 * 1024 * 1024);
  await link.send({ need: missing });
  for (const id of missing) {
    const frame = await link.receive();
    if (frame.op !== "block" || frame.id !== id) throw new Error("Unexpected source block");
    store.put(id, Buffer.from(string(frame.data, "Empty input"), "base64"));
  }
  if ((await link.receive()).op !== "received") throw new Error("Unfinished transfer");
  await link.send({ complete: store.missing(files).length === 0 });
}

export async function serveWorker(root: string, link = new Channel(process.stdin, process.stdout)) {
  try {
    const access = workerAccess(root);
    const hello = await link.receive();
    if (hello.op !== "hello" || hello.version !== workerProtocol || hello.revision !== runtimeRevision(root))
      throw new Error("Mismatched Workbench worker protocol or revision");
    const action = authorize(access.actions, hello.action);
    const platform = hostPlatform();
    if (hello.platform !== platform)
      throw new Error("Expected " + String(hello.platform) + ", worker runs " + platform);
    if ((hello.sharedCache && !access.sharedCache) || (hello.sharedSource && !access.sharedSource))
      throw new Error("Shared worker mapping missing");
    const local = new WorkerStore(workerStorePath(realpathSync(root)));
    const source = hello.sharedSource ? new WorkerStore(workerStorePath(root, access.sharedSource)) : local;
    const images = hello.sharedCache ? new WorkerStore(workerStorePath(root, access.sharedCache)) : local;
    const revision = runtimeRevision(root);
    await link.send({ platform, revision, version: workerProtocol, operations: access.actions });
    if (hello.inspect === true) {
      const prune = action === "prune";
      const cache = local.inspect(prune);
      const mounts = new Set([access.sharedSource, access.sharedCache].filter((p): p is string => !!p));
      const shared = [...mounts].map((mount) => new WorkerStore(workerStorePath("", mount)).inspect(prune));
      await link.send({ cache: shared.length ? { ...cache, shared } : cache });
      if ((await link.receive()).op !== "close") throw new Error("Expected worker disconnect");
      return;
    }
    if (action === "prune") throw new Error("Cache cleanup must explicitly select inspection");
    // Protect mapped stores for the entire exchange, including the interval
    // between publishing a result and the coordinator fetching its final block.
    await local.use(() =>
      images.use(async () => {
        // The server holds the destination lease while the child acquires its
        // own. A disconnect must never imply the detached process stopped.
        const available = new Set<string>();
        const output = new Map<string, WorkerStore>();
        const probed = new Map<string, ReturnType<typeof parseTask>>();
        for (;;) {
          const data = await link.receive();
          switch (data.op) {
            case "close":
              return;
            case "missing":
              if (data.imageFor !== undefined) {
                const task = probed.get(contentID(data.imageFor));
                if (!task?.image || JSON.stringify(data.files) !== JSON.stringify(imageFiles(task.image)))
                  throw new Error("No matching image request");
                const area = imageStoreFor(task, workerJobPath(root, task.id), local, access.sharedCache);
                await area.use(() => takeUpload(link, area, data.files));
              } else await takeUpload(link, local, data.files);
              break;
            case "ack": {
              const directory = workerJobPath(root, contentID(data.id));
              const saved = parseTask(
                JSON.parse(readBoundedFile(join(directory, "request.json"), 8 * 1024 * 1024).toString()),
              );
              if (
                saved.operation !== action ||
                saved.storage !== "transient" ||
                workerOutcome(directory).state !== "passed"
              )
                throw new Error("Invalid transfer acknowledgement");
              imageStoreFor(saved, directory, local).inspect(true);
              await link.send({ released: true });
              break;
            }
            case "fetch": {
              for (const id of strings(data.ids, "Invalid result block request")) {
                if (!available.has(contentID(id))) throw new Error("Block is not part of this worker result");
                await link.send({ id, data: (output.get(id) ?? local).read(id).toString("base64") });
              }
              break;
            }
            case "probe": {
              const task = parseTask(data.task);
              if (task.operation !== action) throw new Error("Operation differs from authorization");
              const capacity = workerCapacity(task, local.directory);
              if ((task.storage === "shared") !== !!hello.sharedCache) throw new Error("Worker cache mapping changed");
              probed.set(task.id, task);
              const image = task.profile
                ? findImage(images, {
                    profile: task.profile,
                    architecture: task.platform.slice(6),
                    inputs: contentID(task.inputs),
                  })
                : undefined;
              await link.send({
                ready: true,
                image,
                ...capacity,
              });
              break;
            }
            case "start":
            case "cancel":
            case "resume": {
              const id = contentID(data.id),
                directory = workerJobPath(root, id);
              if (data.op === "start") {
                const task = parseTask(data.task);
                if (task.id !== id || task.operation !== action) throw new Error("Worker request mismatch");
                checkTaskPlatform(task);
                if (hello.sharedSource) {
                  await source.use(() => {
                    for (const block of local.missing(sourceFiles(task.source))) local.put(block, source.read(block));
                  });
                }
                const dataStore = imageStoreFor(task, directory, local, access.sharedCache);
                if (JSON.stringify(task) !== JSON.stringify(probed.get(id)))
                  throw new Error("Request changed after preflight");
                if (
                  local.missing(sourceFiles(task.source)).length ||
                  (task.image && dataStore.missing(imageFiles(task.image)).length)
                )
                  throw new Error("Incomplete or stale worker mapping");
                if (existsSync(join(directory, "request.json"))) {
                  const saved = readBoundedFile(join(directory, "request.json"), 8 * 1024 * 1024).toString();
                  if (saved.trim() !== JSON.stringify(task)) throw new Error("Conflicting worker request ID");
                } else await dispatch(root, task);
              } else if (existsSync(directory)) {
                const request = parseTask(
                  JSON.parse(readBoundedFile(join(directory, "request.json"), 8 * 1024 * 1024).toString()),
                );
                if (request.operation !== action) throw new Error("Worker result belongs to another operation");
              }
              if (data.op === "cancel") {
                const current = workerOutcome(directory);
                if (current.state === "running" || current.state === "incomplete") {
                  const file = join(directory, "cancel");
                  if (!existsSync(file)) writeNew(file, "cancel\n", 0o600);
                  await link.send({ state: "cancellation requested" });
                } else await link.send({ state: current.state });
                break;
              }
              const files = await results(directory, local, link, data.wait === true);
              if (files.length) {
                const saved = parseTask(
                  JSON.parse(readBoundedFile(join(directory, "request.json"), 8 * 1024 * 1024).toString()),
                );
                const area = imageStoreFor(saved, directory, local, access.sharedCache);
                if (saved.operation === "prepare" && workerOutcome(directory).image)
                  for (const file of files.slice(-2)) for (const id of file.blocks) output.set(id, area);
              }
              for (const file of files) for (const id of file.blocks) available.add(id);
              break;
            }
            default:
              throw new Error("Unknown worker operation");
          }
        }
      }),
    );
  } catch (error) {
    await link.send({ error: errorMessage(error).slice(-8192) });
  }
}

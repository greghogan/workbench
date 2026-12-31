import { isDeepStrictEqual } from "node:util";
import { serveWorkerCache } from "./worker-cache.js";
import { assertPublicationAllowed } from "./worker-delivery.js";
import { qualifiedImage } from "./worker-qualified.js";
import { join, relative } from "node:path";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  readdirSync,
  fstatSync,
  constants,
  statfsSync,
  readSync,
  openSync,
  closeSync,
} from "node:fs";
import { availableParallelism, freemem } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Channel, encodeBlock, receiveContent, workerRequestRecord } from "./worker-channel.js";
import { workerAccess, hostPlatform, type WorkerOperation } from "./ci-routing.js";
import { WorkerStore, workerStorePath, contentID, type Content } from "./worker-store.js";
import { readImage, imageFiles, sourceFiles, findImage, checkSpace } from "./worker-inputs.js";
import {
  imageStoreFor,
  workerOutcome,
  savedTask,
  checkTaskPlatform,
  workerJobPath,
  workerProtocol,
  runtimeRevision,
  parseTask,
} from "./worker-job.js";
import { strings, string } from "../../runtime/values.mjs";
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
async function dispatch(root: string, task: ReturnType<typeof parseTask>, revision: string) {
  const directory = workerJobPath(root, task.id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Exclusive durable request ownership precedes execution. Never retry an
  // interrupted build merely because the coordinator's SSH connection went away.
  writeNew(join(directory, "request.json"), workerRequestRecord(task), 0o600);
  let log;
  try {
    writeNew(join(directory, "runtime"), revision, 0o600);
    log = openSync(join(directory, "job.log"), "wx", 0o600);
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
  } catch (error) {
    writeNew(join(directory, "launch-error"), errorMessage(error).slice(-2048), 0o600);
    throw error;
  } finally {
    if (log !== undefined) closeSync(log);
  }
}
// The job can append while we read. Size and read the same regular file and
// release its descriptor before waiting for the network.
function readProgress(path: string, offset: number): Buffer | undefined {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (offset) throw new Error("Worker log was truncated", { cause: error });
    return undefined;
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1) throw new Error("Invalid worker log");
    if (file.size < offset) throw new Error("Worker log was truncated");
    if (file.size === offset) return undefined;
    const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, file.size - offset));
    const length = readSync(fd, bytes, 0, bytes.length, offset);
    if (!length) throw new Error("Worker log was truncated");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

async function results(directory: string, store: WorkerStore, link: Channel, wait: boolean, offset: unknown) {
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Invalid worker log offset");
  let sent = offset;
  const log = join(directory, "job.log");
  for (;;) {
    const result = workerOutcome(directory);
    const chunk = readProgress(log, sent);
    if (chunk) {
      sent += chunk.length;
      await link.send({ progress: chunk.toString("base64") });
      continue;
    }
    if (wait && (result.state === "running" || result.state === "starting")) {
      await delay(600);
      continue;
    }
    const files = result.state === "passed" || result.state === "failed" ? await reportFiles(directory, store) : {};
    await link.send({ result, files });
    return { reports: Object.values(files), image: result.image ? readImage(result.image) : undefined };
  }
}
export async function serveWorker(root: string, link = new Channel(process.stdin, process.stdout)) {
  try {
    const access = workerAccess(root);
    const hello = await link.receive();
    if (hello.op !== "hello" || hello.version !== workerProtocol || hello.revision !== runtimeRevision(root))
      throw new Error("Mismatched Workbench worker protocol or revision");
    const action = authorize(access.actions, hello.action);
    if ((hello.inspect === true) !== (action === "inspect" || action === "prune"))
      throw new Error("Invalid cache request");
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
    if (action === "inspect" || action === "prune") {
      await serveWorkerCache(
        root,
        link,
        action,
        [source, images].filter((s) => s.shared),
      );
      return;
    }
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
                if (!task?.image || !isDeepStrictEqual(data.files, imageFiles(task.image)))
                  throw new Error("No matching image request");
                const area = imageStoreFor(task, local, access.sharedCache);
                await area.use(() => receiveContent(link, area, data.files));
              } else await receiveContent(link, local, data.files);
              break;
            case "fetch": {
              for (const id of strings(data.ids, "Invalid result block request")) {
                if (!available.has(contentID(id))) throw new Error("Block is not part of this worker result");
                await link.send({ id, ...encodeBlock((output.get(id) ?? local).read(id)) });
              }
              break;
            }
            case "selection": {
              if (action !== "publish" && action !== "export" && action !== "checks")
                throw new Error("Image inventory not authorized");
              if (data.platform !== platform || !platform.startsWith("linux-")) throw new Error("Wrong image platform");
              const profile = string(data.profile, "Missing image profile");
              if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(profile)) throw new Error("Invalid image profile");
              const selection = { profile, architecture: platform.slice(6), inputs: contentID(data.inputs) };
              const qualified = action === "checks" && !!(await qualifiedImage(root, selection));
              const image = qualified ? undefined : findImage(images, selection);
              await link.send({
                image,
                qualified,
              });
              break;
            }
            case "probe": {
              const task = parseTask(data.task);
              if (task.operation !== action) throw new Error("Operation differs from authorization");
              if (task.publication) assertPublicationAllowed(task.publication, access.registries);
              const capacity = workerCapacity(task, local.directory);
              if ((task.storage === "shared") !== !!hello.sharedCache) throw new Error("Worker cache mapping changed");
              probed.set(task.id, task);
              const image =
                task.image && task.profile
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
              const saved = existsSync(join(directory, "request.json")) ? savedTask(directory) : undefined;
              if (saved && (saved.id !== id || saved.operation !== action)) throw new Error("Worker request mismatch");
              if (data.op === "start") {
                const task = parseTask(data.task);

                if (task.id !== id || task.operation !== action || !isDeepStrictEqual(task, probed.get(id)))
                  throw new Error("Request changed after preflight");
                if (saved && !isDeepStrictEqual(task, saved)) throw new Error("Conflicting worker request ID");
                if (!saved) {
                  checkTaskPlatform(task);
                  if (hello.sharedSource) {
                    await source.use(() => {
                      local.copyFrom(source, sourceFiles(task.source));
                    });
                  }
                  const dataStore = imageStoreFor(task, local, access.sharedCache);
                  if (
                    local.missing(sourceFiles(task.source)).length ||
                    (task.image && dataStore.missing(imageFiles(task.image)).length)
                  )
                    throw new Error("Incomplete or stale worker mapping");
                  await dispatch(root, task, revision);
                }
              }
              if (data.op === "cancel") {
                const current = workerOutcome(directory);
                if (current.state === "running" || current.state === "starting") {
                  const file = join(directory, "cancel");
                  if (!existsSync(file)) writeNew(file, "cancel\n", 0o600);
                  await link.send({ state: "cancellation requested" });
                } else await link.send({ state: current.state });
                break;
              }
              const result = await results(directory, local, link, data.wait === true, data.offset ?? 0);
              for (const file of result.reports) for (const id of file.blocks) available.add(id);
              if (result.image) {
                const task = saved ?? savedTask(directory);
                if (task.operation === "publish") break;
                if (task.operation !== "prepare" && task.operation !== "export")
                  throw new Error("Unexpected worker image result");
                const area = imageStoreFor(task, local, access.sharedCache);
                for (const file of imageFiles(result.image)) {
                  for (const key of file.blocks) {
                    available.add(key);
                    output.set(key, area);
                  }
                }
              }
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

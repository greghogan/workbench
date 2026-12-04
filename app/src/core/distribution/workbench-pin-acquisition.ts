import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { ByteLimit, withArtifactResponse } from "../toolchains/acquisition/artifact-streams.js";
import { metadataJSON } from "../toolchains/acquisition/metadata-http.mts";
import { networkResponse } from "../toolchains/acquisition/network-retry.mts";
import { toolPinIdentity, type ToolPin } from "../toolchains/tool-pin.js";
import { workbenchPublisher, type WorkbenchArchive } from "./managed-workbench.js";

export function pinMissing(pin: ToolPin): string {
  return [
    `Workbench revision ${pin.revision} is not installed.`,
    "Use 'workbench install --pin --archive FILE' for a signed release.",
    "Use 'workbench install --pin --build' to build the exact source.",
    `Repository ${pin.repository}`,
  ].join("\n");
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

async function github(path: string, signal: AbortSignal): Promise<unknown> {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  const response = await networkResponse(`https://api.github.com${path}`, {
    signal,
    redirect: "error",
    headers: { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  return metadataJSON(response, 2 * 1024 * 1024, "Workbench release metadata", signal);
}

async function fetchReleaseFile(url: string, destination: string, limit: number, signal: AbortSignal): Promise<void> {
  await withArtifactResponse(
    url,
    (source) =>
      pipeline(
        source,
        new ByteLimit(limit, "Workbench release download"),
        createWriteStream(destination, { flags: "wx", mode: 0o600 }),
        { signal },
      ),
    signal,
  );
}

/** Public GitHub tags locate candidates only. The installer independently verifies their signature and exact source. */
export async function findWorkbenchArchive(
  pin: ToolPin,
  scratch: string,
  cancellation: AbortSignal,
): Promise<WorkbenchArchive> {
  const identity = toolPinIdentity(pin);
  const repository = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)#/.exec(identity)?.[1];
  if (!repository || process.env.WORKBENCH_OFFLINE === "1" || !workbenchPublisher(pin))
    throw new Error(pinMissing(pin));
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(120_000)]);
  const host = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  const target = `-${host}-${process.arch}`;
  const endpoint = `/repos/${repository}`;
  for (let page = 1; page <= 5; page++) {
    const tags = await github(`${endpoint}/tags?per_page=100&page=${String(page)}`, signal);
    if (!Array.isArray(tags)) break;
    for (const raw of tags) {
      const tag = object(raw);
      if (typeof tag?.name !== "string" || !tag.name || object(tag.commit)?.sha !== pin.revision) continue;
      const escaped = encodeURIComponent(tag.name);
      const release = object(await github(`${endpoint}/releases/tags/${escaped}`, signal));
      if (release?.draft || !Array.isArray(release?.assets)) continue;
      const names = new Set(release.assets.map((asset: unknown) => object(asset)?.name));
      for (const suffix of host === "linux"
        ? [".tar.gz", ".tar.zst", ".tar.bz2", ".tar"]
        : [".zip", "-uncompressed.zip", ".tar.gz"]) {
        const archiveName = [...names].find(
          (name): name is string =>
            typeof name === "string" &&
            /^workbench-[0-9A-Za-z.+_-]+$/.test(name) &&
            name.endsWith(target + suffix) &&
            names.has(`${name}.sig`),
        );
        if (!archiveName) continue;
        const url = `https://github.com/${repository}/releases/download/${escaped}/${encodeURIComponent(archiveName)}`;
        const archive = join(scratch, archiveName);
        const signature = `${archive}.sig`;
        await fetchReleaseFile(url + ".sig", signature, 64 * 1024, signal);
        await fetchReleaseFile(url, archive, 512 * 1024 * 1024, signal);
        return { archive, signature };
      }
    }
    if (tags.length < 100) break;
  }
  throw new Error(pinMissing(pin));
}

/** This entry point is reserved for the explicit source-build command. */
export async function buildWorkbenchPin(pin: ToolPin, scratch: string, signal: AbortSignal): Promise<WorkbenchArchive> {
  const checkout = join(scratch, "source");
  const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "WORKBENCH_PROJECT_ROOT",
    "WORKBENCH_DISTRIBUTION_ROOT",
    "WORKBENCH_ARCHIVE_INSTALLATION",
    "WORKBENCH_EXECUTING_SPEC",
    "WORKBENCH_LAUNCH_CHAIN",
    "NODE_OPTIONS",
    "NODE_PATH",
  ])
    Reflect.deleteProperty(env, key);
  const run = async (executable: string, args: string[], cwd: string) => {
    const result = await captureOwnedChild(
      executable,
      args,
      { cwd, env, signal, stopDescendantsOnExit: true },
      1024 * 1024,
    );
    const failure = processFailure("Build pinned Workbench", result, result);
    if (failure) throw failure;
    signal.throwIfAborted();
    return result.stdout.trim();
  };
  const git = (args: string[], cwd = checkout) =>
    run("git", ["-c", `core.hooksPath=${join(scratch, "disabled-hooks")}`, ...args], cwd);
  await git(["init", "--quiet", checkout], scratch);
  await git(["remote", "add", "origin", pin.repository.replace(/^git\+/, "")]);
  await git(["fetch", "--no-tags", "--depth=1", "origin", pin.revision]);
  if ((await git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])) !== pin.revision)
    throw new Error("Source fetch did not return the requested Workbench commit");
  await git(["checkout", "--detach", "--quiet", "FETCH_HEAD"]);
  const pinVersion = (await readFile(join(checkout, ".node-version"), "utf8")).trim().replace(/^v/, "");
  if (process.versions.node !== pinVersion)
    throw new Error(`Building this Workbench revision requires Node.js ${pinVersion} on PATH`);
  const archive = join(scratch, "source.tar.gz");
  await run(process.execPath, ["scripts/setup-development.mjs"], checkout);
  await run(process.execPath, ["scripts/package-workbench.mjs", "--archive", archive], checkout);
  return { archive };
}

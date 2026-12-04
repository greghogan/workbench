import { releaseArchiveByteLimit } from "./bundle-layout.mts";
import { createWriteStream } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { ByteLimit, withArtifactResponse } from "../toolchains/acquisition/artifact-streams.js";
import { metadataJSON } from "../toolchains/acquisition/metadata-http.mts";
import { networkResponse, retryNetwork } from "../toolchains/acquisition/network-retry.mts";
import { withDownloadStaging } from "../toolchains/acquisition/download-staging.mjs";
import { toolPinIdentity, workbenchReleaseRepository, type ToolPin } from "../toolchains/tool-pin.js";
import { workbenchPublisher, type WorkbenchArchive } from "./managed-workbench.js";
import { releaseArchiveExtensions, releaseSignatureName } from "../artifacts/release-assets.mts";
import { buildNodeEnvironment, withBuildNode } from "./startup-runtime.js";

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

async function releaseMetadata(
  repository: NonNullable<ReturnType<typeof workbenchReleaseRepository>>,
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  return retryNetwork(
    "Read Workbench release metadata",
    async () => {
      const response = await networkResponse(repository.api + path, {
        signal,
        redirect: "error",
        ...(repository.kind === "github"
          ? {
              headers: {
                Accept: "application/vnd.github+json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
              },
            }
          : {}),
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return;
      }
      return metadataJSON(response, 2 * 1024 * 1024, "Workbench release metadata", signal);
    },
    { signal },
  );
}

async function fetchReleaseFile(url: string, destination: string, limit: number, signal: AbortSignal): Promise<void> {
  await withArtifactResponse(
    url,
    (source) =>
      withDownloadStaging(destination, async (temporary) => {
        await pipeline(
          source,
          new ByteLimit(limit, "Workbench release download"),
          createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
          { signal },
        );
        signal.throwIfAborted();
        await rename(temporary, destination);
      }),
    signal,
  );
}

/** Public forge tags locate candidates only. The installer independently verifies their signature and exact source. */
export async function findWorkbenchArchive(
  pin: ToolPin,
  scratch: string,
  cancellation: AbortSignal,
): Promise<WorkbenchArchive> {
  const repository = workbenchReleaseRepository(toolPinIdentity(pin).split("#")[0] ?? "");
  if (!repository || process.env.WORKBENCH_OFFLINE === "1" || !workbenchPublisher(pin))
    throw new Error(pinMissing(pin));
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(120_000)]);
  const host = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  const target = `-${host}-${process.arch}`;
  const github = repository.kind === "github";
  for (let page = 1; page <= 5; page++) {
    const tags = await releaseMetadata(
      repository,
      `${github ? "/tags" : "/repository/tags"}?per_page=100&page=${String(page)}`,
      signal,
    );
    if (!Array.isArray(tags)) break;
    for (const raw of tags) {
      const tag = object(raw);
      if (typeof tag?.name !== "string" || !tag.name || object(tag.commit)?.[github ? "sha" : "id"] !== pin.revision)
        continue;
      const escaped = encodeURIComponent(tag.name);
      const release = object(
        await releaseMetadata(repository, `${github ? "/releases/tags" : "/releases"}/${escaped}`, signal),
      );
      const assets = github ? release?.assets : object(release?.assets)?.links;
      if (release?.draft || !Array.isArray(assets)) continue;
      const names = new Set(assets.map((asset: unknown) => object(asset)?.name));
      for (const suffix of releaseArchiveExtensions(host)) {
        const archiveName = [...names].find(
          (name): name is string =>
            typeof name === "string" &&
            /^workbench-[0-9A-Za-z.+_-]+$/.test(name) &&
            name.endsWith(target + suffix) &&
            names.has(releaseSignatureName(name)),
        );
        if (!archiveName) continue;
        const file = encodeURIComponent(archiveName);
        const url = github
          ? `https://github.com/${repository.path}/releases/download/${escaped}/${file}`
          : `${repository.api}/packages/generic/workbench-artifacts/${escaped}/${file}`;
        const archive = join(scratch, archiveName);
        const signature = releaseSignatureName(archive);
        await fetchReleaseFile(releaseSignatureName(url), signature, 64 * 1024, signal);
        await fetchReleaseFile(url, archive, releaseArchiveByteLimit, signal);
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
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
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
  const run = async (executable: string, args: string[], cwd: string, environment: NodeJS.ProcessEnv = env) => {
    const result = await captureOwnedChild(
      executable,
      args,
      { cwd, env: environment, signal, stopDescendantsOnExit: true },
      1024 * 1024,
    );
    const failure = processFailure("Build pinned Workbench", result, result);
    if (failure) throw failure;
    signal.throwIfAborted();
    return result.stdout.trim();
  };
  const git = (args: string[], cwd = checkout) =>
    run("git", ["-c", `core.hooksPath=${join(scratch, "disabled-hooks")}`, ...args], cwd);
  const format = pin.revision.length === 64 ? "sha256" : "sha1";
  await git(["init", "--quiet", `--object-format=${format}`, checkout], scratch);
  await git(["remote", "add", "origin", pin.repository.replace(/^git\+/, "")]);
  await git(["fetch", "--no-tags", "--depth=1", "origin", pin.revision]);
  if ((await git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"])) !== pin.revision)
    throw new Error("Source fetch did not return the requested Workbench commit");
  await git(["checkout", "--detach", "--quiet", "FETCH_HEAD"]);
  return withBuildNode(checkout, signal, async (node) => {
    const buildEnv = buildNodeEnvironment(node, env);
    const archive = join(scratch, "source.tar.gz");
    await run(node, ["scripts/setup-development.mjs"], checkout, buildEnv);
    await run(node, ["scripts/package-workbench.mjs", "--archive", archive], checkout, buildEnv);
    return { archive };
  });
}

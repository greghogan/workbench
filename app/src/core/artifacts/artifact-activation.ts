import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { stageArtifactPayload } from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { openStoreArchiveShell } from "./offline-profiles.js";
import { restoreNativeArchive } from "./native-archive.js";
import { linuxOfflineCommand } from "../execution/checks/check-isolation.js";
import { distributionRoot } from "../projects/project-context.js";
import { readLanguageRoots } from "../projects/project-configuration.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { required } from "../runtime/invariants.js";
import { ciCacheEnvironment } from "../execution/ci/support/ci-layout.mjs";
import { userDirectory } from "../storage/storage.js";
import { publisherSigningPolicy } from "./publisher-signatures.mts";
import {
  nativeArchiveSeed,
  nativeSelection,
  nativeArchiveIdentity,
  storeSelection,
  inputKey,
  nativeArchiveWorkspace,
  matchesNativeArchiveSeed,
  requireLocalHost,
} from "./artifact-recipe.js";
import { selectFileArtifacts, inspectFileArtifact, inspectFileArtifactGenerations } from "./artifact-inventory.js";

/** Keep the selected generation in use while its verified inputs supply the local session. */
export async function useDevelopmentArchive(
  root: string,
  rows: ArtifactPlanEntry[],
  command: string[],
  options: { path?: string; generation?: string; toolchain?: string },
): Promise<number> {
  const { generation, toolchain } = options;
  if (!generation && new Set(rows.map(({ target }) => target)).size > 1)
    throw new InvalidInput("Select one archive target with --target");
  const matches = generation
    ? inspectFileArtifactGenerations(root, rows, [generation], toolchain)
    : selectFileArtifacts(root, rows, toolchain).flatMap(({ row, artifact }) => (artifact ? [{ row, artifact }] : []));
  const verified = matches.filter(({ artifact }) => artifact.manifest.verification);
  const available = verified.length ? verified : matches;
  const [match] = available;
  if (!match) throw new InvalidInput("Build or import the selected archive before using it");
  if (available.length > 1)
    throw new InvalidInput(
      `Several archives are available. Select --generation from:\n${available.map(({ artifact }) => artifact.generation).join("\n")}`,
    );
  const { row, artifact: selected } = match;
  requireLocalHost(row);
  const recipe = row.definition;
  const native = "nativeProfile" in recipe ? nativeSelection(root, row, recipe) : undefined;
  const managed =
    "storeProfile" in recipe && recipe.bootstrapImage
      ? { ...storeSelection(root, row, recipe), bootstrap: recipe.bootstrapImage }
      : undefined;
  const profile = native?.profile ?? managed?.profile;
  if (!profile) throw new InvalidInput("Select a native archive or a managed export with a pinned bootstrap");
  const roots = profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path);
  const path = options.path ?? (roots.length === 1 ? roots[0] : roots.includes(".") ? "." : undefined);
  if (path === undefined || !roots.includes(path))
    throw new InvalidInput(`Select a language root covered by this archive with --path (${roots.join(", ")})`);
  const cancellation = processCancellation();
  try {
    return await withCacheLock(
      selected.directory,
      async () => {
        const artifact = inspectFileArtifact(root, row, toolchain, selected.generation);
        if (!artifact) throw new StateConflict("The selected archive is no longer available");
        if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
          throw new StateConflict("The archive does not match the current profile inputs");
        if (!artifact.manifest.verification) throw new InvalidInput("Verify the selected archive before using it");
        if (managed) {
          const scratch = mkdtempSync(join(artifact.directory, ".store-shell-"));
          try {
            const file = await stageArtifactPayload(artifact.directory, artifact.manifest, scratch, {
              signal: cancellation.signal,
            });
            if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
              throw new StateConflict("The project profile changed during archive activation");
            cancellation.signal.throwIfAborted();
            return await openStoreArchiveShell(
              root,
              profile,
              managed.bootstrap,
              { file, expected: managed.expected },
              path,
              command,
              cancellation.signal,
            );
          } finally {
            rmSync(scratch, { recursive: true, force: true });
          }
        }
        if (!("nativeProfile" in recipe) || !native) throw new InvalidInput("Expected a native archive selection");
        const identity = nativeArchiveIdentity(row, recipe, native.kind, artifact.manifest.inputs);
        const cache = nativeArchiveWorkspace(root, artifact.directory);
        await withCacheWriter(
          cache,
          async (publish) => {
            if (existsSync(cache)) return;
            await publish(
              async (stage) => {
                // Stage a private copy so the bytes authenticated here are the bytes restored below.
                const archive = await stageArtifactPayload(artifact.directory, artifact.manifest, stage, {
                  signal: cancellation.signal,
                  verifyClone: false,
                });
                const seed = join(stage, "cache");
                const signing = existsSync(join(artifact.directory, artifact.manifest.file + ".sig"))
                  ? publisherSigningPolicy(root)
                  : undefined;
                await restoreNativeArchive(
                  archive,
                  seed,
                  identity,
                  artifact.manifest.sha256,
                  signing,
                  cancellation.signal,
                );
                cancellation.signal.throwIfAborted();
                writeAtomic(join(seed, nativeArchiveSeed), artifact.manifest.sha256);
                return "cache";
              },
              { mode: "create" },
            );
          },
          { signal: cancellation.signal },
        );
        if (!matchesNativeArchiveSeed(cache, artifact.manifest.sha256))
          throw new StateConflict(
            "The native archive workspace does not match its verified seed; rebuild or reimport in a fresh cache",
          );
        const distribution = distributionRoot(root);
        const launcher = join(distribution, "bin/workbench.mjs");
        const env = {
          ...process.env,
          ...ciCacheEnvironment(cache, userDirectory("data"), true),
          XDG_CACHE_HOME: join(cache, "xdg"),
          PATH: [join(distribution, "bin"), process.env.PATH ?? ""].join(delimiter),
          WORKBENCH_PROJECT_ROOT: root,
          WORKBENCH_TOOLCHAIN: profile.toolchain ?? "",
          WORKBENCH_TOOLCHAIN_ROOT: root,
          WORKBENCH_OFFLINE: "1",
        };
        const args = ["--path", path, ...(profile.toolchain ? ["--toolchain", profile.toolchain] : [])];
        const invocation = { cwd: root, env, signal: cancellation.signal, inheritOutput: true, inheritInput: true };
        const execute = ([program, ...arguments_]: string[]) =>
          runOwnedChild(required(program, "Offline archive command is empty"), arguments_, invocation);
        const install = await execute(
          linuxOfflineCommand([process.execPath, launcher, "tools", "install", ...args, "--exclude-tool", "miri"], env),
        );
        const failure = processFailure("Install tools from the archive", install);
        if (failure) throw failure;
        if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
          throw new StateConflict("The project profile changed during archive activation");
        const session = await execute(
          linuxOfflineCommand(
            [process.execPath, launcher, "shell", "--environment", "native", ...args, "--", ...command],
            env,
          ),
        );
        if (session.error || session.signal !== null || session.status === null)
          throw processFailure("Run archive shell", session) ?? new Error("Archive shell returned no exit status");
        return session.status;
      },
      undefined,
      cancellation.signal,
    );
  } finally {
    cancellation.close();
  }
}

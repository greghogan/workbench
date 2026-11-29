import { generatedSource } from "../../runtime/generated-file.ts";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { captureOwnedChild } from "../../runtime/owned-child.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { sourceCheckoutPaths, sourceCheckoutPathIncluded } from "./source-checkout.mjs";
import { untrackedToolingOutput } from "../../distribution/tooling-artifacts.mts";
import { ownedPath } from "../../runtime/paths.ts";
import { gitBytes, readGitObjects, readGitTree } from "../../git/git-snapshot.ts";
import type { ProcessLock } from "../../storage/process-lock.js";

/** Capture source in a private Git object store; the caller's index, refs, and working files remain untouched. */
export async function createSourceSnapshot(options: {
  source: string;
  destination: string;
  environment: NodeJS.ProcessEnv;
  signal: AbortSignal;
  owner?: ProcessLock;
  revision?: string;
}): Promise<{ directory: string; tree: string }> {
  options.signal.throwIfAborted();
  const source = realpathSync(options.source),
    destination = resolve(options.destination);
  const inside = relative(source, destination);
  if (!inside || (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`)))
    throw new Error("Source snapshot destination must be outside the source checkout");
  mkdirSync(dirname(destination), { recursive: true });
  const capture = mkdtempSync(join(dirname(destination), ".source-capture-"));
  let destinationCreated = false;
  const env = { ...options.environment };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
  ])
    Reflect.deleteProperty(env, key);
  Object.assign(env, {
    GIT_AUTHOR_NAME: "Workbench source rehearsal",
    GIT_COMMITTER_NAME: "Workbench source rehearsal",
    GIT_AUTHOR_EMAIL: "source-rehearsal@example.invalid",
    GIT_COMMITTER_EMAIL: "source-rehearsal@example.invalid",
  });
  let gitDirectory = join(capture, ".git"),
    worktree = source;
  const run = async (args: string[], cwd: string, reject = true) => {
    const outcome = await captureOwnedChild(
      "git",
      ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
      { cwd, env, signal: options.signal, ...(options.owner ? { owner: options.owner } : {}) },
      32 * 1024 * 1024,
    );
    options.signal.throwIfAborted();
    if (reject) {
      const failure = processFailure("source snapshot Git", outcome, outcome);
      if (failure) throw failure;
    }
    return outcome;
  };
  const git = async (args: string[]) =>
    (
      await run(
        [
          "--git-dir",
          gitDirectory,
          "--work-tree",
          worktree,
          "-c",
          "core.autocrlf=false",
          "-c",
          "core.symlinks=true",
          "-c",
          "commit.gpgsign=false",
          "-c",
          `core.hooksPath=${join(capture, "disabled-hooks")}`,
          ...args,
        ],
        source,
      )
    ).stdout;
  try {
    mkdirSync(destination, { mode: 0o700 });
    destinationCreated = true;
    await run(["init", "--quiet", capture], source);
    let committedPaths: string[] | undefined;
    if (options.revision) {
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(options.revision))
        throw new Error("Source snapshot requires a full Git commit ID");
      const result = await run(["rev-parse", "--verify", `${options.revision}^{commit}`], source);
      if (result.stdout.trim() !== options.revision) throw new Error("Source snapshot revision must be a commit");
      const entries = readGitTree(source, options.revision, (args) =>
        gitBytes(source, args, undefined, env).toString(),
      );
      const files = [...entries].filter(
        ([path]) =>
          sourceCheckoutPathIncluded(path) &&
          !path.startsWith("bundle/") &&
          !(untrackedToolingOutput(path) && entries.has(generatedSource(path) ?? "")),
      );
      committedPaths = files.map(([path]) => path);
      for (let first = 0; first < files.length; first += 128) {
        options.signal.throwIfAborted();
        const batch = files.slice(first, first + 128);
        for (const [path, { mode }] of batch)
          if (mode !== "100644" && mode !== "100755") throw new Error(`Unsupported source snapshot path: ${path}`);
        const blobs = readGitObjects(
          source,
          batch.map(([, entry]) => entry.oid),
          32 * 1024 * 1024,
          {
            requirePresent: true,
            readBatch: (args, input) => gitBytes(source, args, input, env),
          },
        );
        for (const [path, { oid, mode }] of batch) {
          const bytes = blobs.get(oid);
          if (!bytes) throw new Error(`Unable to read committed source: ${path}`);
          const file = ownedPath(destination, path);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, bytes, { flag: "wx", mode: mode === "100755" ? 0o755 : 0o644 });
        }
      }
      worktree = destination;
    }
    const top = committedPaths ? undefined : await run(["-C", source, "rev-parse", "--show-toplevel"], source, false);
    const gitSource = top?.status === 0 && realpathSync(top.stdout.trim()) === source;
    const files = async (): Promise<string[]> => {
      let paths: string[];
      if (gitSource)
        paths = (
          await run(["-C", source, "ls-files", "--cached", "--others", "--exclude-standard", "-z"], source)
        ).stdout
          .split("\0")
          .filter(Boolean);
      else {
        paths = [];
        const visit = (name: string) => {
          if (
            !sourceCheckoutPathIncluded(name) ||
            name === "bundle" ||
            name.startsWith("bundle/") ||
            (untrackedToolingOutput(name) && existsSync(join(source, generatedSource(name) ?? ""))) ||
            !existsSync(join(source, name))
          )
            return;
          const metadata = lstatSync(ownedPath(source, name));
          if (metadata.isDirectory()) for (const child of readdirSync(join(source, name))) visit(`${name}/${child}`);
          else paths.push(name);
        };
        for (const path of sourceCheckoutPaths) visit(path);
      }
      return [...new Set(paths)]
        .filter(
          (path) =>
            sourceCheckoutPathIncluded(path) &&
            !path.startsWith("bundle/") &&
            !(untrackedToolingOutput(path) && existsSync(join(source, generatedSource(path) ?? ""))) &&
            existsSync(join(source, path)),
        )
        .sort();
    };
    const selected = committedPaths ?? (await files());
    if (!selected.length) throw new Error("No source files selected for the checkout rehearsal");
    for (const path of selected)
      if (!lstatSync(ownedPath(worktree, path)).isFile()) throw new Error(`Unsupported source snapshot path: ${path}`);
    const manifest = join(capture, "source-paths");
    writeFileSync(manifest, selected.join("\0") + "\0", { mode: 0o600 });
    await git(["--literal-pathspecs", "add", "--force", `--pathspec-from-file=${manifest}`, "--pathspec-file-nul"]);
    if (!options.revision) {
      const changed = await git(["diff-files", "--name-only", "-z"]);
      if (changed || JSON.stringify(await files()) !== JSON.stringify(selected))
        throw new Error("Source changed while capturing the checkout rehearsal; retry with stable inputs");
      await git(["checkout-index", "--all", `--prefix=${destination}${sep}`]);
    }
    const tree = (await git(["write-tree"])).trim();
    renameSync(gitDirectory, join(destination, ".git"));
    gitDirectory = join(destination, ".git");
    worktree = destination;
    // Consumers copy this repository immediately. A detached repack can remove
    // loose objects between directory enumeration and the copy.
    await git([
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      "-c",
      "user.name=Workbench source rehearsal",
      "-c",
      "user.email=source-rehearsal@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "Capture source checkout rehearsal",
    ]);
    rmSync(capture, { recursive: true, force: true });
    return { directory: destination, tree };
  } catch (failure) {
    const cleanup: unknown[] = [];
    for (const path of [capture, ...(destinationCreated ? [destination] : [])])
      try {
        rmSync(path, { recursive: true, force: true });
      } catch (error) {
        cleanup.push(error);
      }
    if (cleanup.length)
      throw new AggregateError([failure, ...cleanup], "Source snapshot capture and cleanup failed", { cause: failure });
    throw failure;
  }
}

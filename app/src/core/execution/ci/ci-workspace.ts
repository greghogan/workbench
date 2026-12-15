import { ciCheckoutRetirement } from "../../projects/ci-checkout-retirement.js";
import { projectPaths } from "../../projects/project-paths.js";
import { readConfig } from "../../projects/project-configuration.js";
import { collectionSubmodulePath, validateCollectionSubmodules } from "../../collections/collection-git.js";
import { materializeDistribution } from "../../distribution/runtime-distribution.js";
import { gitEnvironment } from "../../distribution/update-git.js";
import { buildStorageSettings } from "../../artifacts/builds.js";
import { userDirectory } from "../../storage/storage.js";
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { CILifecycle, executeCI, withCIProcessOwner } from "./support/ci-lifecycle.mjs";
import { errorMessage, recordCIPhase, type CIPhaseTiming, type InfrastructureError } from "./support/ci-results.mjs";
import { acquireProcessLock, inspectProcessLock, type ProcessLock } from "../../storage/process-lock.js";
import { releaseAfterFailure, withCacheLockSync } from "../../storage/cache-lock.js";
import { captureWorkingGitTree, gitPaths, headAt, readGitTree } from "../../git/git-snapshot.js";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { InvalidInput } from "../../runtime/input-errors.js";
import { removeOwnedTreeAsync } from "../../runtime/owned-scratch.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";

const runForWorkspace = (path: string) =>
  basename(dirname(path)) === "jobs" ? dirname(dirname(dirname(path))) : dirname(dirname(path));
const legacyJobOwner = (path: string) => join(dirname(dirname(path)), "owners", basename(path));
const jobOwner = (path: string) => join(runForWorkspace(path), "owners", basename(path));
const formerJobOwner = (path: string) => join(path, ".git/workbench/ci-job-owner");
const dependencyMarker = (workspace: string) => jobOwner(workspace) + ".docker";
const workspaceMarker = (workspace: string) => jobOwner(workspace) + ".workspace";
const dependencyLabel = "workbench.ci.dependency-owner";
const recoveryMarker = ".workbench-ci-run";
const daemonReceipt = "docker-daemon";
const commonGitDirectory = (job: string) => join(dirname(dirname(job)), "linked", ".git");
const sourceGitObjects = (job: string) => join(dirname(dirname(job)), "source", ".git", "objects");

export function localCIJobDirectory(root: string): string | undefined {
  if (process.env.WORKBENCH_LOCAL_CI_WORKSPACE !== root || basename(dirname(root)) !== "jobs") return undefined;
  return dirname(dirname(root));
}

/** Leave the run able to recover a Docker resource before asking Docker to create it. */
export function markCIDependencies(root: string, shared = false): string | undefined {
  const run = localCIJobDirectory(root);
  if (!run) return undefined;
  const workspace = shared ? join(run, "source") : root;
  const marker = dependencyMarker(workspace);
  mkdirSync(dirname(marker), { recursive: true, mode: 0o700 });
  writeFileSync(marker, "1\n", { mode: 0o600 });
  return `${dependencyLabel}=${workspace}`;
}

export function clearCIDependencies(root: string): void {
  if (localCIJobDirectory(root)) rmSync(dependencyMarker(root), { force: true });
}

/** The private job repository can borrow only the immutable objects from its own rehearsal. */
export function privateCIJobObjects(root: string): string | undefined {
  if (!localCIJobDirectory(root)) return undefined;
  const directory = join(root, ".git");
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const alternates = join(directory, "objects", "info", "alternates");
  if (!lstatSync(alternates, { throwIfNoEntry: false })?.isFile()) return undefined;
  const objects = sourceGitObjects(root);
  if (
    readBoundedFile(alternates, 32 * 1024, "local CI Git alternate")
      .toString()
      .trimEnd() !== objects
  )
    throw new Error(`Local CI object store does not belong to its run: ${root}`);
  return objects;
}

/** Resolve only linked checkouts created by this local rehearsal. */
export function linkedCIJobGitDirectory(root: string): string | undefined {
  if (process.env.WORKBENCH_LOCAL_CI_WORKSPACE !== root || basename(dirname(root)) !== "jobs") return undefined;
  const link = join(root, ".git");
  if (!lstatSync(link, { throwIfNoEntry: false })?.isFile()) return undefined;
  const common = commonGitDirectory(root);
  if (
    readBoundedFile(link, 32 * 1024, "local CI Git link")
      .toString()
      .trimEnd() !== `gitdir: ${join(common, "worktrees", basename(root))}`
  )
    throw new Error(`Local CI worktree does not belong to its run: ${root}`);
  return common;
}

const checkoutCopyOptions = {
  recursive: true,
  mode: constants.COPYFILE_FICLONE,
  verbatimSymlinks: true,
  errorOnExist: true,
  force: false,
};

function workspaceGit(args: string[], options: { cwd?: string; capture?: boolean } = {}): Promise<string> {
  return executeCI("git", args, { ...options, env: gitEnvironment() });
}

export async function forkCapturedCIWorktree(
  root: string,
  destination: string,
  tree: string,
  source = root,
): Promise<void> {
  await workspaceGit(
    ["-c", "worktree.useRelativePaths=false", "worktree", "add", "--detach", "--no-checkout", "--lock", destination],
    { cwd: root },
  );
  await workspaceGit(["read-tree", tree], { cwd: destination });
  await copyCheckoutFiles(source, destination);
}

async function copyCheckoutFiles(source: string, destination: string): Promise<void> {
  for (const name of readdirSync(source))
    if (name !== ".git") await cp(join(source, name), join(destination, name), checkoutCopyOptions);
}

export async function forkCapturedCIRepository(
  repository: string,
  destination: string,
  tree: string,
  source?: string,
): Promise<void> {
  await workspaceGit([
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    "--no-recurse-submodules",
    "--",
    repository,
    destination,
  ]);
  await workspaceGit(["read-tree", tree], { cwd: destination });
  if (source) await copyCheckoutFiles(source, destination);
  else await workspaceGit(["-c", "core.symlinks=true", "checkout-index", "--index", "--all"], { cwd: destination });
}

export async function removeCapturedCIWorktree(root: string, destination: string): Promise<void> {
  await workspaceGit(["worktree", "remove", "--force", "--force", destination], { cwd: root });
}

/** Child launchers keep their detached command claims within the coordinator's job directory. */
export async function withCIJobOwner<T>(root: string, action: () => Promise<T>): Promise<T> {
  return localCIJobDirectory(root) ? trackCIJob(root, action) : action();
}

async function trackCIJob<T>(root: string, action: () => Promise<T>): Promise<T> {
  const owner = acquireProcessLock(jobOwner(root), true);
  if (!owner) throw new Error(`Local CI job already owns ${root}`);
  let failure: unknown;
  try {
    return await withCIProcessOwner(owner, action);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        () => {
          owner.release();
        },
      ],
      failure,
    );
  }
}

export function captureCIWorkingTree(root: string): Promise<string> {
  return captureWorkingGitTree(root, (args, env) =>
    executeCI("git", args, {
      cwd: root,
      env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: "0" },
      capture: true,
      outputLimit: 64 * 1024 * 1024,
    }),
  );
}

async function captureRepository(root: string): Promise<{ base: string; tree: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = headAt(root);
    const tree = await captureCIWorkingTree(root);
    if (headAt(root) === base) return { base, tree };
  }
  throw new Error(`Git HEAD changed during source capture: ${root}`);
}

/** Materialize pending files and an independent index so Nix sees newly added inputs. */
export async function snapshotCIProject(
  root: string,
  destination: string,
  lifecycle?: CILifecycle,
  timings?: CIPhaseTiming[],
): Promise<{ path: string; tree: string }[]> {
  const nested: { path: string; tree: string }[] = [];
  let started = performance.now();
  const { base, tree } = await captureRepository(root);
  const gitlinks = [...readGitTree(root, tree)].filter(([, entry]) => entry.mode === "160000");
  if (timings) recordCIPhase(timings, "capture Git tree", started);
  await lifecycle?.checkpoint();
  started = performance.now();
  await workspaceGit([
    "clone",
    "--quiet",
    "--no-hardlinks",
    "--dissociate",
    "--no-checkout",
    "--no-recurse-submodules",
    "--",
    root,
    destination,
  ]);
  const clonedBase = headAt(destination, gitEnvironment());
  if (clonedBase !== base) {
    if (!base) throw new Error(`The repository gained its first commit during source capture: ${root}`);
    await workspaceGit(["update-ref", "--no-deref", "HEAD", base, clonedBase], { cwd: destination });
  }
  const [alternates] = gitPaths(root, ["objects/info/alternates"]);
  if (process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES || (alternates && existsSync(alternates))) {
    // A dissociated clone packs reachable history. The captured tree can reference additional alternate objects.
    const objects = join(destination, ".git", "objects", "pack");
    await executeCI("git", ["pack-objects", "--quiet", "--revs", join(objects, "workbench-capture")], {
      cwd: root,
      input: base ? `${tree}\n^${base}\n` : `${tree}\n`,
      capture: true,
    });
  }
  if (timings) recordCIPhase(timings, "copy Git objects", started);
  await lifecycle?.checkpoint();
  started = performance.now();
  await workspaceGit(["read-tree", tree], { cwd: destination });
  await workspaceGit(["-c", "core.symlinks=true", "checkout-index", "--all"], { cwd: destination });
  if (timings) recordCIPhase(timings, "materialize Git tree", started);
  started = performance.now();
  const collections = existsSync(join(destination, projectPaths.config))
    ? (readConfig(destination).collections?.sources ?? [])
    : [];
  const collectionPaths = new Set(collections.map((pin) => collectionSubmodulePath(pin.id)));
  for (const [name] of gitlinks) {
    await lifecycle?.checkpoint();
    if (collectionPaths.has(name)) continue;
    const path = resolve(root, name);
    const output = join(destination, name);
    if (existsSync(join(path, ".git"))) {
      nested.push(
        ...(await snapshotCIProject(path, output, lifecycle)).map((entry) => ({
          ...entry,
          path: join(name, entry.path).replaceAll("\\", "/"),
        })),
      );
    }
  }
  await lifecycle?.checkpoint();
  // A deinitialized collection contributes only its gitlink; never copy or check out its upstream records.
  for (const pin of collections)
    await workspaceGit(
      ["update-index", "--add", "--cacheinfo", `160000,${pin.commit ?? ""},.workbench/collections/${pin.id}`],
      { cwd: destination },
    );
  validateCollectionSubmodules(destination, collections);
  materializeDistribution(root, destination, "");
  const finalTree = collections.length
    ? (await workspaceGit(["write-tree"], { cwd: destination, capture: true })).trim()
    : tree;
  if (timings) recordCIPhase(timings, "prepare snapshot runtime and collections", started);
  return [{ path: ".", tree: finalTree }, ...nested];
}

/** Package verification needs a commit-shaped source identity in the disposable repository. */
export async function identifyRehearsalSource(workspace: string, tree: string) {
  const git = (...args: string[]) => workspaceGit(args, { cwd: workspace, capture: true });
  const base = (await git("rev-parse", "HEAD")).trim();
  if ((await git("rev-parse", "HEAD^{tree}")).trim() === tree) return { base, revision: base };
  const revision = (
    await git(
      "-c",
      "user.name=Workbench CI",
      "-c",
      "user.email=rehearsal@workbench.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit-tree",
      tree,
      "-p",
      base,
      "-m",
      "Workbench local CI rehearsal",
    )
  ).trim();
  await git("update-ref", "--no-deref", "HEAD", revision, base);
  return { base, revision };
}

function privateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Error(`${path}: local CI requires an owned private directory`);
}

async function removeCIContainers(workspace: string): Promise<void> {
  const containers = new Set<string>();
  for (const label of ["devcontainer.local_folder", "workbench.ci.workspace"]) {
    const found = await executeCI("docker", ["ps", "-aq", "--filter", `label=${label}=${workspace}`], {
      capture: true,
    });
    for (const container of found.trim().split("\n").filter(Boolean)) containers.add(container);
  }
  if (containers.size) await executeCI("docker", ["rm", "--force", ...containers]);
  await removeCIDependencies(workspace);
}

async function removeCIDependencies(workspace: string): Promise<void> {
  const markers = new Set([dependencyMarker(workspace), legacyJobOwner(workspace) + ".docker"]);
  if (![...markers].some((path) => existsSync(path))) return;
  const filter = `label=${dependencyLabel}=${workspace}`;
  const images = await executeCI(
    "docker",
    ["image", "ls", "--filter", filter, "--format", "{{.Repository}}:{{.Tag}}"],
    {
      capture: true,
    },
  );
  const volumes = await executeCI("docker", ["volume", "ls", "--filter", filter, "--format", "{{.Name}}"], {
    capture: true,
  });
  for (const image of new Set(images.trim().split("\n")))
    if (/^workbench-offline:ci-dependencies-[a-f0-9-]{36}$/.test(image))
      await executeCI("docker", ["image", "rm", image]);
  for (const volume of new Set(volumes.trim().split("\n")))
    if (/^workbench-ci-dependencies-[a-f0-9-]{36}$/.test(volume)) await executeCI("docker", ["volume", "rm", volume]);
  for (const marker of markers) rmSync(marker, { force: true });
}

function assertNoCIJobOwner(workspace: string): void {
  const paths = new Set([jobOwner(workspace), legacyJobOwner(workspace)]);
  if (lstatSync(join(workspace, ".git"), { throwIfNoEntry: false })?.isDirectory())
    paths.add(formerJobOwner(workspace));
  for (const owner of paths) {
    if (lstatSync(owner, { throwIfNoEntry: false }) && !inspectProcessLock(owner).abandoned)
      throw new Error(`Local CI job may still own ${workspace}; preserving it`);
  }
}

async function dockerDaemonIdentity(): Promise<string> {
  const id = (await executeCI("docker", ["info", "--format", "{{.ID}}"], { capture: true })).trim();
  if (!/^[a-zA-Z0-9:._-]{1,256}$/.test(id)) throw new Error("Docker did not report a usable daemon ID");
  return id;
}

async function verifyDockerDaemon(expected: string | undefined): Promise<void> {
  if (expected && (await dockerDaemonIdentity()) !== expected)
    throw new Error("Local CI Docker resources belong to a different daemon; use that Docker context to recover them");
}

function ciOwnershipDirectory(root: string, parent: string): string {
  const checkout = realpathSync(root);
  return join(parent, createHash("sha256").update(checkout).digest("hex").slice(0, 24), "owned");
}

export function localCIBuildStorage(root: string): string {
  const settings = buildStorageSettings(root);
  return settings.external ? settings.root : userDirectory("cache");
}

export function localCIScratchRoot(root: string): string {
  const directory = resolve(localCIBuildStorage(root), "local-ci");
  const inside = relative(root, directory);
  if (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`))
    throw new Error("Local CI scratch must be outside the project checkout");
  return directory;
}

function previousScratch(receipt: string): { directory: string; token?: string } | undefined {
  const body = readBoundedFile(receipt, 16 * 1024, "CI recovery receipt").toString();
  if (body === "1\n") return { directory: join(tmpdir(), basename(receipt)) };
  const record: unknown = JSON.parse(body);
  if (
    typeof record === "object" &&
    record !== null &&
    "directory" in record &&
    "token" in record &&
    typeof record.directory === "string" &&
    isAbsolute(record.directory) &&
    basename(record.directory) === basename(receipt) &&
    typeof record.token === "string" &&
    /^[a-f0-9-]{36}$/.test(record.token)
  )
    return { directory: record.directory, token: record.token };
  return undefined;
}

/** Own only this rehearsal's disposable resources; reports and caches outlive the scope. */
export class CIWorkspace {
  readonly workspace: string;
  readonly owner: ProcessLock;
  readonly temporary: string;
  readonly reports: string;
  readonly context: string;
  readonly adapter: string;
  readonly runtime: string;
  private readonly receipts: string;
  private readonly receipt: string;
  private created = false;
  private closed = false;
  private daemon?: string;
  private worktreeSource?: string;
  private linkedSource?: Promise<void>;
  private readonly forks = new Map<string, "independent" | "linked" | "private">();
  private readonly preserved = new Set<string>();

  constructor(readonly root: string) {
    const slot = ciOwnershipDirectory(root, join(userDirectory("state"), "local-ci"));
    privateDirectory(slot);
    const lock = join(slot, "active");
    const owner = withCacheLockSync(join(slot, "admission"), () => acquireProcessLock(lock, true));
    if (!owner) throw new Error(`Local CI workspace is busy or needs recovery: ${lock}`);
    this.owner = owner;
    try {
      this.receipts = join(slot, "runs");
      privateDirectory(this.receipts);
      const scratch = localCIScratchRoot(root);
      privateDirectory(scratch);
      this.temporary = mkdtempSync(join(realpathSync(scratch), "workbench-ci-reports-"));
      // Each run gets new paths so recovering a dead owner cannot reuse or delete its checkouts.
      this.workspace = join(this.temporary, "checkout", "source");
      this.reports = join(this.temporary, "reports");
      this.context = join(this.temporary, "image");
      this.adapter = join(this.temporary, "docker");
      this.runtime = join(this.temporary, "runtime");
      mkdirSync(this.reports);
      this.receipt = join(this.receipts, basename(this.temporary));
      const token = randomUUID();
      writeFileSync(join(this.temporary, recoveryMarker), token, { flag: "wx", mode: 0o600 });
      writeFileSync(this.receipt, JSON.stringify({ directory: this.temporary, token }), { flag: "wx", mode: 0o600 });
    } catch (error) {
      releaseAfterFailure(() => {
        this.owner.release();
      }, error);
    }
  }

  async recover(): Promise<void> {
    await this.recoverReceipts(this.receipts);
    // Older releases bound recovery to a temporary directory. Honor their active owner before using any receipts.
    const legacy = ciOwnershipDirectory(this.root, join(tmpdir(), `workbench-ci-${String(process.getuid?.())}`));
    if (!existsSync(legacy)) return;
    privateDirectory(legacy);
    const lock = join(legacy, "active");
    const owner = withCacheLockSync(join(legacy, "admission"), () => acquireProcessLock(lock, true));
    if (!owner) throw new Error(`Local CI workspace is busy or needs recovery: ${lock}`);
    try {
      const receipts = join(legacy, "runs");
      if (existsSync(receipts)) await this.recoverReceipts(receipts);
    } finally {
      owner.release();
    }
  }

  private async recoverReceipts(directory: string): Promise<void> {
    privateDirectory(directory);
    for (const name of readdirSync(directory)) {
      const receipt = join(directory, name);
      if (receipt === this.receipt || !/^workbench-ci-reports-[A-Za-z0-9]+$/.test(name)) continue;
      let prior: ReturnType<typeof previousScratch>;
      try {
        prior = previousScratch(receipt);
      } catch (error) {
        if (
          error instanceof InvalidInput ||
          error instanceof SyntaxError ||
          ["ENOENT", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")
        )
          continue;
        throw error;
      }
      if (!prior) continue;
      const { directory: temporary, token } = prior;
      try {
        if (lstatSync(temporary, { throwIfNoEntry: false })) {
          privateDirectory(temporary);
          if (token && readBoundedFile(join(temporary, recoveryMarker), 36, "CI recovery marker").toString() !== token)
            throw new Error(`Unrecognized local CI run at ${temporary}`);
          const checkout = join(temporary, "checkout");
          const jobs = join(checkout, "jobs");
          for (const directory of [checkout, jobs]) {
            const info = lstatSync(directory, { throwIfNoEntry: false });
            if (info && !info.isDirectory()) throw new Error(`Unrecognized checkout path ${directory}`);
          }
          const entries = existsSync(jobs) ? readdirSync(jobs, { withFileTypes: true }) : [];
          if (entries.some((entry) => !entry.isDirectory() || !/^[a-f0-9]{24}$/.test(entry.name)))
            throw new Error(`Unrecognized job workspace in ${jobs}`);
          const names = new Set(entries.map(({ name }) => name));
          const owners = join(temporary, "owners");
          if (lstatSync(owners, { throwIfNoEntry: false })) {
            privateDirectory(owners);
            for (const name of readdirSync(owners)) {
              const job = /^([a-f0-9]{24})(?:\.(?:workspace|docker))?$/.exec(name)?.[1];
              if (job) names.add(job);
            }
          }
          const savedDaemon = join(temporary, daemonReceipt);
          const daemon = existsSync(savedDaemon)
            ? readBoundedFile(savedDaemon, 256, "local CI Docker daemon").toString()
            : undefined;
          const workspaces = [...[...names].map((name) => join(jobs, name)), join(checkout, "source")];
          for (const workspace of workspaces) assertNoCIJobOwner(workspace);
          const retirements = token ? workspaces.flatMap((workspace) => ciCheckoutRetirement(workspace) ?? []) : [];
          const dockerWorkspaces = workspaces.filter(
            (workspace) =>
              existsSync(workspaceMarker(workspace)) ||
              existsSync(dependencyMarker(workspace)) ||
              existsSync(legacyJobOwner(workspace) + ".docker") ||
              (!daemon && lstatSync(workspace, { throwIfNoEntry: false }) !== undefined),
          );
          if (dockerWorkspaces.length) await verifyDockerDaemon(daemon);
          for (const workspace of dockerWorkspaces) await removeCIContainers(workspace);
          await removeOwnedTreeAsync(checkout);
          for (const record of retirements) record();
          await removeOwnedTreeAsync(owners);
          for (const name of ["docker", "image", "runtime"])
            await rm(join(temporary, name), { force: true, recursive: true });
        }
        await rm(receipt);
      } catch (error) {
        throw new Error(`Could not recover local CI scratch at ${temporary}`, { cause: error });
      }
    }
  }

  async recordDockerDaemon(): Promise<void> {
    this.daemon = await dockerDaemonIdentity();
    writeAtomic(join(this.temporary, daemonReceipt), this.daemon);
  }

  async snapshot(lifecycle: CILifecycle, timings?: CIPhaseTiming[]) {
    this.created = true;
    await mkdir(dirname(this.workspace));
    const snapshots = await snapshotCIProject(this.root, this.workspace, lifecycle, timings);
    const source = snapshots[0];
    if (source && ![...readGitTree(this.workspace, source.tree).values()].some(({ mode }) => mode === "160000"))
      this.worktreeSource = source.tree;
    return snapshots;
  }

  private jobPath(id: string): string {
    return join(dirname(this.workspace), "jobs", createHash("sha256").update(id).digest("hex").slice(0, 24));
  }

  async fork(
    id: string,
    preferred: "independent" | "linked" | "private" = "independent",
    runtime = "",
  ): Promise<string> {
    const destination = this.jobPath(id);
    if (existsSync(destination)) throw new Error(`Preserving an existing local CI job workspace: ${destination}`);
    const tree = preferred !== "independent" ? this.worktreeSource : undefined;
    const prefer = process.env.WORKBENCH_CI_GIT_LAYOUT ?? preferred;
    const layout = tree ? (prefer === "private" ? "private" : "linked") : "independent";
    this.forks.set(destination, layout);
    await mkdir(dirname(jobOwner(destination)), { recursive: true, mode: 0o700 });
    if (this.daemon) writeFileSync(workspaceMarker(destination), "1\n", { mode: 0o600 });
    if (tree && layout === "private") {
      await forkCapturedCIRepository(this.workspace, destination, tree);
      if (!isAbsolute(runtime)) {
        const bundle = join(runtime, "bundle");
        if (existsSync(join(this.workspace, bundle)))
          await cp(join(this.workspace, bundle), join(destination, bundle), {
            ...checkoutCopyOptions,
            force: true,
          });
      }
    } else if (tree) {
      const linked = dirname(commonGitDirectory(destination));
      // Independent jobs copy the frozen repository. Linked jobs may mutate their shared Git administration.
      this.linkedSource ??= mkdir(linked).then(() =>
        cp(join(this.workspace, ".git"), join(linked, ".git"), checkoutCopyOptions),
      );
      await this.linkedSource;
      await forkCapturedCIWorktree(linked, destination, tree, this.workspace);
    } else await cp(this.workspace, destination, checkoutCopyOptions);
    return destination;
  }

  sharedGitDirectory(workspace: string): string | undefined {
    return this.forks.get(workspace) === "linked" ? commonGitDirectory(workspace) : undefined;
  }

  sharedGitObjects(workspace: string): string | undefined {
    return this.forks.get(workspace) === "private" ? sourceGitObjects(workspace) : undefined;
  }

  async prepareJob<T>(id: string, action: (workspace: string) => Promise<T>): Promise<T> {
    const workspace = await this.fork(id);
    let failure: unknown;
    try {
      return await trackCIJob(workspace, () => action(workspace));
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await settleCleanup(
        [
          async () => {
            const errors = await this.release(id);
            if (errors.length) throw new Error(errors.map(({ message }) => message).join("\n"));
          },
        ],
        failure,
      );
    }
  }

  async release(id: string, descendantsActive = false): Promise<InfrastructureError[]> {
    const workspace = this.jobPath(id);
    if (descendantsActive) {
      this.preserved.add(workspace);
      return [{ phase: "cleanup:workspace", message: `${workspace}: preserving workspace with active descendants` }];
    }
    return this.releaseWorkspace(workspace);
  }

  private async releaseWorkspace(workspace: string): Promise<InfrastructureError[]> {
    if (!this.forks.has(workspace) || this.preserved.has(workspace)) return [];
    try {
      assertNoCIJobOwner(workspace);
      if (existsSync(workspaceMarker(workspace)) || existsSync(dependencyMarker(workspace))) {
        await verifyDockerDaemon(this.daemon);
        await removeCIContainers(workspace);
      }
    } catch (error) {
      this.preserved.add(workspace);
      return [{ phase: "cleanup:containers", message: `${workspace}: ${errorMessage(error)}` }];
    }
    try {
      if (this.forks.get(workspace) === "linked" && existsSync(join(workspace, ".git")))
        await removeCapturedCIWorktree(dirname(commonGitDirectory(workspace)), workspace);
      else await removeOwnedTreeAsync(workspace);
      rmSync(workspaceMarker(workspace), { force: true });
      this.forks.delete(workspace);
      return [];
    } catch (error) {
      this.preserved.add(workspace);
      return [{ phase: "cleanup:workspace", message: `${workspace}: ${errorMessage(error)}` }];
    }
  }

  async close(): Promise<InfrastructureError[]> {
    if (this.closed) return [];
    this.closed = true;
    try {
      this.owner.assertIdle();
    } catch (error) {
      return [{ phase: "cleanup:owner", message: errorMessage(error) }];
    }
    const errors: InfrastructureError[] = [];
    const cleanup = async (phase: string, action: () => void | Promise<void>) => {
      try {
        await action();
      } catch (error) {
        errors.push({ phase: `cleanup:${phase}`, message: errorMessage(error) });
      }
    };
    for (const fork of this.forks.keys()) errors.push(...(await this.releaseWorkspace(fork)));
    if (!this.preserved.size && existsSync(dependencyMarker(this.workspace)))
      await cleanup("dependencies", async () => {
        await verifyDockerDaemon(this.daemon);
        await removeCIDependencies(this.workspace);
      });
    // Uncertain container or filesystem ownership keeps the source snapshot and coordinator claim reserved.
    if (this.created && !this.preserved.size && !errors.length) {
      await cleanup("workspace", async () => {
        await removeOwnedTreeAsync(dirname(this.workspace));
        await removeOwnedTreeAsync(join(this.temporary, "owners"));
      });
      await cleanup("runtime", () => rm(this.runtime, { recursive: true, force: true }));
    }
    await cleanup("adapter", () => rm(this.adapter, { force: true }));
    await cleanup("image-context", () => rm(this.context, { recursive: true, force: true }));
    if (!errors.length && !this.preserved.size)
      await cleanup("lock", () => {
        rmSync(this.receipt);
        this.owner.release();
      });
    return errors;
  }
}

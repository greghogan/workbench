import { projectPaths } from "../../projects/project-paths.js";
import { readConfig } from "../../projects/project-configuration.js";
import { collectionSubmodulePath, validateCollectionSubmodules } from "../../collections/collection-git.js";
import { materializeDistribution } from "../../distribution/runtime-distribution.js";
import { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { CILifecycle, executeCI, withCIProcessOwner } from "./support/ci-lifecycle.mjs";
import { errorMessage, type InfrastructureError } from "./support/ci-results.mjs";
import { acquireProcessLock, inspectProcessLock, type ProcessLock } from "../../storage/process-lock.js";
import { releaseAfterFailure, withCacheLockSync } from "../../storage/cache-lock.js";
import { materializeGitTree, readGitTree, stagedReviewTree, workingReviewTree } from "../../git/git-snapshot.js";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { InvalidInput } from "../../runtime/input-errors.js";

const jobOwner = (path: string) => join(path, ".git/workbench/ci-job-owner");

/** Child launchers keep their detached command claims within the coordinator's job directory. */
export async function withCIJobOwner<T>(root: string, action: () => Promise<T>): Promise<T> {
  if (process.env.WORKBENCH_LOCAL_CI_WORKSPACE !== root) return action();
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

/** Materialize pending files and an independent index so Nix sees newly added inputs. */
export async function snapshotCIProject(
  root: string,
  destination: string,
  lifecycle?: CILifecycle,
): Promise<{ path: string; tree: string }[]> {
  const nested: { path: string; tree: string }[] = [];
  const tree = workingReviewTree(root, stagedReviewTree(root));
  const gitlinks = [...readGitTree(root, tree)].filter(([, entry]) => entry.mode === "160000");
  await executeCI("git", [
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
  materializeGitTree(root, tree, destination);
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
  await executeCI("git", ["-c", "advice.addEmbeddedRepo=false", "add", "--force", "--all"], { cwd: destination });
  for (const [name, entry] of gitlinks)
    if (!collectionPaths.has(name) && !existsSync(join(destination, name, ".git")))
      await executeCI("git", ["update-index", "--add", "--cacheinfo", `160000,${entry.oid},${name}`], {
        cwd: destination,
      });
  // A deinitialized collection contributes only its gitlink; never copy or check out its upstream records.
  for (const pin of collections)
    await executeCI(
      "git",
      ["update-index", "--add", "--cacheinfo", `160000,${pin.commit ?? ""},.workbench/collections/${pin.id}`],
      { cwd: destination },
    );
  validateCollectionSubmodules(destination, collections);
  materializeDistribution(root, destination, "");
  return [
    { path: ".", tree: (await executeCI("git", ["write-tree"], { cwd: destination, capture: true })).trim() },
    ...nested,
  ];
}

/** Package verification needs a commit-shaped source identity in the disposable repository. */
export async function identifyRehearsalSource(workspace: string, tree: string) {
  const git = (...args: string[]) => executeCI("git", args, { cwd: workspace, capture: true });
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
}

function assertNoCIJobOwner(workspace: string): void {
  const owner = jobOwner(workspace);
  if (lstatSync(owner, { throwIfNoEntry: false }) && !inspectProcessLock(owner).abandoned)
    throw new Error(`Local CI job may still own ${workspace}; preserving it`);
}

/** Own only this rehearsal's disposable resources; reports and caches outlive the scope. */
export class CIWorkspace {
  readonly workspace: string;
  readonly owner: ProcessLock;
  readonly temporary: string;
  readonly reports: string;
  readonly context: string;
  readonly adapter: string;
  private readonly receipts: string;
  private readonly receipt: string;
  private created = false;
  private closed = false;
  private readonly forks = new Set<string>();
  private readonly preserved = new Set<string>();

  constructor(readonly root: string) {
    const parent = join(tmpdir(), `workbench-ci-${String(process.getuid?.())}`);
    privateDirectory(parent);
    const project = join(parent, createHash("sha256").update(resolve(root)).digest("hex").slice(0, 24));
    privateDirectory(project);
    // Older rehearsals used the parent without an owner receipt. Keep their resources separate.
    const slot = join(project, "owned");
    privateDirectory(slot);
    const lock = join(slot, "active");
    const owner = withCacheLockSync(join(slot, "admission"), () => acquireProcessLock(lock, true));
    if (!owner) throw new Error(`Local CI workspace is busy or needs recovery: ${lock}`);
    this.owner = owner;
    try {
      this.receipts = join(slot, "runs");
      privateDirectory(this.receipts);
      this.temporary = mkdtempSync(join(tmpdir(), "workbench-ci-reports-"));
      // Each run gets new paths so recovering a dead owner cannot reuse or delete its checkouts.
      this.workspace = join(this.temporary, "checkout", "source");
      this.reports = join(this.temporary, "reports");
      this.context = join(this.temporary, "image");
      this.adapter = join(this.temporary, "docker");
      mkdirSync(this.reports);
      this.receipt = join(this.receipts, basename(this.temporary));
      writeFileSync(this.receipt, "1\n", { flag: "wx", mode: 0o600 });
    } catch (error) {
      releaseAfterFailure(() => {
        this.owner.release();
      }, error);
    }
  }

  async recover(): Promise<void> {
    for (const name of readdirSync(this.receipts)) {
      const receipt = join(this.receipts, name);
      if (receipt === this.receipt || !/^workbench-ci-reports-[A-Za-z0-9]+$/.test(name)) continue;
      try {
        if (readBoundedFile(receipt, 2, "CI recovery receipt").toString() !== "1\n") continue;
      } catch (error) {
        if (error instanceof InvalidInput || ["ENOENT", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? ""))
          continue;
        throw error;
      }
      const temporary = join(tmpdir(), name);
      try {
        if (lstatSync(temporary, { throwIfNoEntry: false })) {
          privateDirectory(temporary);
          const checkout = join(temporary, "checkout");
          const jobs = join(checkout, "jobs");
          for (const directory of [checkout, jobs]) {
            const info = lstatSync(directory, { throwIfNoEntry: false });
            if (info && !info.isDirectory()) throw new Error(`Unrecognized checkout path ${directory}`);
          }
          const entries = existsSync(jobs) ? readdirSync(jobs, { withFileTypes: true }) : [];
          if (entries.some((entry) => !entry.isDirectory() || !/^[a-f0-9]{24}$/.test(entry.name)))
            throw new Error(`Unrecognized job workspace in ${jobs}`);
          const workspaces = [join(checkout, "source"), ...entries.map(({ name }) => join(jobs, name))];
          for (const workspace of workspaces) assertNoCIJobOwner(workspace);
          for (const workspace of workspaces)
            if (lstatSync(workspace, { throwIfNoEntry: false })) await removeCIContainers(workspace);
          for (const path of [checkout, join(temporary, "docker"), join(temporary, "image")])
            await rm(path, { force: true, recursive: true });
        }
        await rm(receipt);
      } catch (error) {
        throw new Error(`Could not recover local CI scratch at ${temporary}`, { cause: error });
      }
    }
  }

  async snapshot(lifecycle: CILifecycle) {
    this.created = true;
    await mkdir(dirname(this.workspace));
    return snapshotCIProject(this.root, this.workspace, lifecycle);
  }

  private jobPath(id: string): string {
    return join(dirname(this.workspace), "jobs", createHash("sha256").update(id).digest("hex").slice(0, 24));
  }

  async fork(id: string): Promise<string> {
    const destination = this.jobPath(id);
    if (existsSync(destination)) throw new Error(`Preserving an existing local CI job workspace: ${destination}`);
    this.forks.add(destination);
    await cp(this.workspace, destination, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
    });
    return destination;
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
      await removeCIContainers(workspace);
    } catch (error) {
      this.preserved.add(workspace);
      return [{ phase: "cleanup:containers", message: `${workspace}: ${errorMessage(error)}` }];
    }
    try {
      await rm(workspace, { recursive: true, force: true });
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
    for (const fork of this.forks) errors.push(...(await this.releaseWorkspace(fork)));
    // Uncertain container or filesystem ownership keeps the source snapshot and coordinator claim reserved.
    if (this.created && !this.preserved.size)
      await cleanup("workspace", () => rm(dirname(this.workspace), { recursive: true, force: true }));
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

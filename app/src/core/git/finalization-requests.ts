import { withRepositoryReads } from "./repository-reads.js";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { gitBytes } from "./git-snapshot.js";
import { gitLayout, gitAncestor, gitRevision } from "./refs.js";
import { checkFinalizationCheckouts, finalizationBranch, finalizationCheckouts } from "./finalization-refs.js";
import { finalizationPlan, finalizeHistory, resumePreparedFinalization } from "./finalization.js";
import { resumePreparedSigning } from "./sign-history.js";
import { repositoryStateDirectory, repositoryStatePath } from "./repository-state.js";
import { distributionRoot } from "../projects/project-context.js";
import { gitEnvironment } from "../distribution/update-git.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { record, string, strings } from "../runtime/values.mjs";
import type { ProcessLock } from "../storage/process-lock.js";
import { BoundedState } from "../storage/bounded-state.js";
import {
  CacheBusy,
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLockSync,
} from "../storage/cache-lock.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { readTaskGraph } from "../tasks/task-model.js";
import { readTaskDecisions } from "../tasks/task-decisions.js";
import { acceptedTaskVersion, treeTasks } from "../tasks/task-snapshot.js";
import { checkPolicyCompatibility } from "../collections/policy-compatibility.js";
import { reviewStatus, ReviewSource } from "../review/review-service.js";

export const finalizationCommand = "finalization-run";
const requestDirectory = "finalization-requests";
interface Request {
  version: 1;
  branch: string;
  generation: string;
  tasks: string[];
  waiting?: string;
}

function requestBranch(root: string): string | undefined {
  const attached = finalizationBranch(root);
  if (attached) return attached;
  const metadata = gitLayout(root).checkout;
  for (const operation of ["rebase-merge", "rebase-apply"]) {
    const path = join(metadata, operation, "head-name");
    if (!existsSync(path)) continue;
    const branch = readBoundedFile(path, 4096, "rebase branch").toString().trim();
    if (branch.startsWith("refs/heads/") && gitRevision(root, branch)) return branch;
  }
  return undefined;
}

function requestState(root: string, branch: string) {
  return branchRequest(repositoryStatePath(root, requestDirectory), branch);
}

function branchRequest(directory: string, branch: string) {
  const key = createHash("sha256").update(branch).digest("hex"),
    path = join(directory, `${key}.json`);
  const store = new BoundedState<Request | undefined>(
    () => path,
    16 * 1024,
    (value) => {
      if (value === undefined) return undefined;
      const data = record(value, "Invalid pending finalization"),
        generation = string(data.generation, "Missing finalization generation"),
        tasks = strings(data.tasks, "Invalid pending finalization tasks");
      if (
        data.version !== 1 ||
        data.branch !== branch ||
        !/^[a-f0-9-]{36}$/.test(generation) ||
        tasks.length > 512 ||
        tasks.some((task) => !/^[a-z][a-z0-9_-]*:TSK-[0-9A-Z]+$/.test(task)) ||
        (data.waiting !== undefined && typeof data.waiting !== "string")
      )
        throw new InvalidInput("Invalid pending finalization");
      return {
        version: 1,
        branch,
        generation,
        tasks,
        ...(data.waiting === undefined ? {} : { waiting: data.waiting }),
      };
    },
    () => undefined,
  );
  return { path, store };
}

/** Record a handoff separately from any prepared Git rewrite, so acceptance remains usable after an interruption. */
function withRequestLock<T>(path: string, action: () => T, wait: number): T {
  const lock = inspectCacheMetadataLock(path);
  if (lock.state === CacheLockState.Abandoned) recoverCacheMetadataLock(path, { expected: lock.digest });
  return withCacheLockSync(path, action, wait);
}

interface FinalizationTrigger {
  tasks?: string[];
  revision?: string;
}
export function queueFinalization(root: string, { tasks = [], revision }: FinalizationTrigger = {}) {
  const branch = requestBranch(root),
    selected = revision && gitRevision(root, `${revision}^{commit}`);
  if (revision && !selected) throw new StateConflict("The reviewed commit is unavailable locally");
  const branches =
    selected && (!branch || !gitAncestor(root, selected, branch))
      ? gitBytes(root, ["for-each-ref", "--format=%(refname)", `--contains=${selected}`, "refs/heads"])
          .toString()
          .trim()
          .split("\n")
          .filter(Boolean)
      : branch
        ? [branch]
        : [];
  return branches.filter((target) => {
    if (!gitRevision(root, target)) return false;
    const { path, store } = requestState(root, target);
    withRequestLock(
      path,
      () => {
        const previous = store.read();
        store.write({
          version: 1,
          branch: target,
          generation: randomUUID(),
          tasks: [...new Set([...(previous?.tasks ?? []), ...tasks])],
        });
      },
      250,
    );
    return true;
  });
}

export function pendingFinalizationStatus(root: string): string | undefined {
  if (!existsSync(repositoryStatePath(root, requestDirectory))) return undefined;
  const branch = requestBranch(root);
  if (!branch) return undefined;
  const request = requestState(root, branch).store.read();
  return request && (request.waiting ?? "Waiting to inspect reviewed history");
}

function deferred(root: string, error: unknown): void {
  diagnostic(
    LogLevel.Warn,
    DiagnosticOperation.Command,
    DiagnosticOutcome.Degraded,
    { command: finalizationCommand, root },
    error,
    "Automatic finalization is pending",
  );
}

function waitingForDelivery(root: string, tasks: string[], tip: string): boolean {
  if (!tasks.length) return false;
  const working = readTaskGraph(root).byReference,
    retained = treeTasks(root, tip),
    decisions = readTaskDecisions(root);
  return tasks.some((reference) => {
    const task = working.get(reference),
      source = retained.get(reference);
    if (
      task?.metadata.status !== "Accepted" ||
      (source?.status === "Accepted" && source.outcome() === task.reviewDigest)
    )
      return false;
    return decisions.some(
      (decision) =>
        decision.reference === reference &&
        decision.status === "Accepted" &&
        decision.digest === task.digest &&
        acceptedTaskVersion(root, decision) === task.reviewDigest,
    );
  });
}

/** Recompute all authority for the current branch. The handoff is a wake request, never approval evidence. */
export function resumeFinalization(root: string): void {
  const branch = finalizationBranch(root);
  if (!branch) return;
  const { path, store } = requestState(root, branch);
  if (!existsSync(path)) return;
  try {
    withRequestLock(
      `${path}.run`,
      () => {
        for (;;) {
          const request = store.read();
          if (!request || finalizationBranch(root) !== branch) return;
          let waiting: string | undefined;
          try {
            checkFinalizationCheckouts(root, new Set([branch]));
            checkPolicyCompatibility(root);
            resumePreparedSigning(root);
            resumePreparedFinalization(root);
            const plan = finalizationPlan(root);
            if (plan.branch !== branch) return;
            const after = plan.eligible.length ? finalizeHistory(root, plan.digest, false, true).after : plan.before;
            if (plan.units.length > plan.eligible.length)
              waiting = plan.problems[0] ?? "Earlier work is awaiting review";
            else if (
              waitingForDelivery(root, request.tasks, after) ||
              reviewStatus(root, ReviewSource.Working).changes.some((change) => change.approved)
            )
              waiting = "Waiting for reviewed work to be retained in Git";
          } catch (error) {
            waiting =
              error instanceof StateConflict || error instanceof InvalidInput || error instanceof CacheBusy
                ? error.message
                : "Cannot finalize reviewed history; inspect Workbench diagnostics";
            deferred(root, error);
          }
          const settled = withRequestLock(
            path,
            () => {
              if (store.read()?.generation !== request.generation) return false;
              if (waiting) store.write({ ...request, waiting: waiting.slice(0, 1024) });
              else rmSync(path, { force: true });
              return true;
            },
            1000,
          );
          if (settled) return;
        }
      },
      2000,
    );
  } catch (error) {
    if (!(error instanceof CacheBusy)) throw error;
  }
}

const git = promisify(execFile);

/** A wake is only a hint. Resolve the branch and the shared directory together,
 * without blocking the listener. The child rechecks the actual checkout. */
async function currentRequest(root: string) {
  const { stdout } = await git(
    "git",
    [
      "-C",
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
      "--symbolic-full-name",
      "--verify",
      "--quiet",
      "HEAD",
    ],
    {
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    },
  ).catch((error: unknown) => {
    // Unborn branches have no history to finalize.
    if (error instanceof Error && "code" in error && error.code === 1) return { stdout: "" };
    throw error;
  });
  if (!stdout) return;
  const lines = stdout.trimEnd().split(process.platform === "win32" ? /\r?\n/ : /\n/);
  const branch = lines.pop(),
    common = lines.join("\n");
  if (branch === "HEAD") return;
  if (!branch?.startsWith("refs/heads/") || !isAbsolute(common))
    throw new StateConflict("Cannot inspect the finalization checkout");
  return branchRequest(repositoryStateDirectory(common, requestDirectory), branch);
}

export type ActiveFinalizations = Map<string, { finished: Promise<void>; retry: boolean }>;

/** The launch handshake lets snapshot-based Git hooks release their executable once the child has loaded it. */
export async function wakeFinalization(
  root: string,
  active?: ActiveFinalizations,
  cliPath?: string,
  owner?: ProcessLock,
  gitOperationFinished = false,
): Promise<void> {
  try {
    const state = await currentRequest(root);
    if (!state) return;
    const { path, store } = state;
    const running = active?.get(path);
    if (running) {
      // A completed Git operation may unblock this same generation.
      running.retry ||= gitOperationFinished;
      return;
    }
    const request = store.read();
    if (!request) return;
    const distribution = distributionRoot(root);
    await new Promise<void>((ready, reject) => {
      owner?.beforeSpawn();
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(process.execPath, [cliPath ?? join(distribution, "bundle/main.cjs"), finalizationCommand], {
          cwd: root,
          env: {
            ...gitEnvironment(),
            WORKBENCH_PROJECT_ROOT: root,
            WORKBENCH_DISTRIBUTION_ROOT: distribution,
            WORKBENCH_LOCAL_CONFIG_ROOT: root,
          },
          detached: !active,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
      } catch (error) {
        owner?.spawned(undefined, false);
        throw error;
      }
      let completed: (() => void) | undefined;
      try {
        completed = owner?.spawned(child.pid, false);
      } catch (error) {
        child.kill();
        throw error;
      }
      if (owner || active) {
        const closed = new Promise<void>((done) => {
          const closed = () => {
            try {
              completed?.();
            } catch (error) {
              deferred(root, error);
            } finally {
              done();
            }
          };
          child.once("exit", closed);
          child.once("error", () => {
            if (child.pid === undefined) closed();
          });
        });
        if (active) {
          // The request path identifies the repository and branch across linked
          // checkouts. The child drains newer generations until it settles one.
          // Check once more after exit to cover the handoff race.
          const run = { finished: closed, retry: false };
          active.set(path, run);
          run.finished = closed.then(async () => {
            active.delete(path);
            try {
              const next = store.read();
              if (next && (next.generation !== request.generation || run.retry))
                await wakeFinalization(root, active, cliPath, owner);
            } catch (error) {
              deferred(root, error);
            }
          });
        }
      }
      const release = () => {
        clearTimeout(timer);
        if (child.connected) child.disconnect();
        if (!active) child.unref();
      };
      const timer = setTimeout(() => {
        release();
        reject(new StateConflict("The finalization process has not reported startup"));
      }, 5000);
      child.on("error", (error) => {
        release();
        reject(error);
      });
      child.once("exit", () => {
        release();
        reject(new StateConflict("The finalization process exited before startup"));
      });
      child.once("message", (message: unknown) => {
        release();
        if (message === finalizationCommand) ready();
        else reject(new StateConflict("Unexpected finalization startup reply"));
      });
    });
  } catch (error) {
    deferred(root, error);
  }
}

/** Persist first. Browser decisions return the affected checkouts to the
 * listener, which owns child lifetime and can combine wakeups with refresh. */
export function queueAutomaticFinalization(root: string, trigger?: FinalizationTrigger): string[] {
  try {
    const branches = new Set(withRepositoryReads(() => queueFinalization(root, trigger)));
    if (!branches.size) return [];
    if (!trigger?.revision) return [root];
    return finalizationCheckouts(root).flatMap(({ directory, branch }) =>
      branch && branches.has(branch) ? [directory] : [],
    );
  } catch (error) {
    deferred(root, error);
    return [];
  }
}

export function requestAutomaticFinalization(root: string, trigger?: FinalizationTrigger): void {
  for (const directory of queueAutomaticFinalization(root, trigger)) void wakeFinalization(directory);
}

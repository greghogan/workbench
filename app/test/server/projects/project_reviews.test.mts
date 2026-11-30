import { EventEmitter } from "node:events";
import type { Worker } from "node:worker_threads";
import { rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { webServers } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { ReviewInventory, summaryObservations } from "../../../src/server/projects/review-inventory.ts";
import { ProjectReviews } from "../../../src/server/projects/project-reviews.ts";
import { WorkspaceCollector, WorkspaceIndex } from "../../../src/server/workspace/workspace-service.ts";
import { checkReviewFormatting } from "../../../src/server/workspace/review-preparation.ts";
import { ReviewFormatter, formatPendingReviews } from "../../../src/core/review/review-formatting.ts";
import { approveReviewFiles, reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";
import { changeTaskQueue } from "../../../src/core/tasks/task-queue.ts";
import { changeTaskStatus } from "../../../src/core/tasks/task-service.ts";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { observeGitInputs } from "../../../src/core/projects/workspace-inputs.ts";
import { gitNullConfiguration } from "../../../src/core/runtime/windows-host.ts";

const fixtures = webServers();

test("Git configuration observation skips the null device and tracks a real override", () => {
  const root = fixtures.project();
  const localConfig = join(root, ".git", "global-config");
  writeFileSync(
    localConfig,
    "[core]\n\tattributesFile = global attributes\n\texcludesFile = ignored\n[include]\n\tpath = rules\n",
  );
  const paths = new Set<string>();
  vi.stubEnv("GIT_CONFIG_SYSTEM", gitNullConfiguration);
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitNullConfiguration);
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "xdg"));
  observeGitInputs(root, (path) => paths.add(path));
  expect(paths).not.toContain(gitNullConfiguration);
  expect(paths).not.toContain(localConfig);
  expect(paths).toContain(join(root, "xdg/git/attributes"));

  paths.clear();
  vi.stubEnv("GIT_CONFIG_GLOBAL", localConfig);
  observeGitInputs(root, (path) => paths.add(path));
  expect(paths).toContain(localConfig);
  expect(paths).toContain(join(root, "global attributes"));
  expect(paths).toContain(join(root, "ignored"));
  expect(paths).toContain(join(root, ".git/rules"));
  expect(paths).not.toContain(join(root, "xdg/git/attributes"));
});

test("reviews follow the checkout and report an unreadable commit alongside healthy reviews", async () => {
  const root = fixtures.project();
  const gitConfigHome = `${root}-xdg`;
  vi.stubEnv("XDG_CONFIG_HOME", gitConfigHome);
  const branch = git(root, "branch", "--show-current");
  const registry = join(root, "workbench/projects.toml");
  const original = readFileSync(registry, "utf8");
  const adr = join(root, "workbench/decisions/ADR-00.md");
  git(root, "checkout", "-qb", "other-review");
  writeFileSync(adr, readFileSync(adr, "utf8") + "\nRetained feature decision.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Reviewable feature change\n\nWorkbench-Provisional: true");
  const readable = git(root, "rev-parse", "HEAD");
  writeFileSync(registry, original + '\n[[project]]\nid="demo"\npath="another"\n');
  git(root, "add", ".");
  git(root, "commit", "-qm", "Broken historical registry\n\nWorkbench-Provisional: true");
  const unreadable = git(root, "rev-parse", "HEAD");
  writeFileSync(registry, original);
  git(root, "add", ".");
  git(root, "commit", "-qm", "Restore registry");
  const collector = new WorkspaceCollector(root);
  const inventory = new ReviewInventory(root);
  const feature = collector.collect();
  expect(feature.commitReviews.map(({ revision }) => revision)).toEqual([readable]);
  expect(feature.commitReviewProblems?.map(({ revision }) => revision)).toEqual([unreadable]);
  expect(feature.commitReviewProblems?.[0]?.message).toContain("duplicate");
  expect(new WorkspaceIndex(feature).select({}).pendingReviews).toBe(2);
  const pending = await inventory.collect();
  expect(pending.count).toBe(2);
  expect(pending.inputs.has(join(gitConfigHome, "git", "ignore"))).toBe(true);
  expect(pending.inputs.has(dirname(root))).toBe(false);
  try {
    mkdirSync(join(gitConfigHome, "git"), { recursive: true });
    writeFileSync(join(gitConfigHome, "unrelated"), "outside the checkout");
    expect(await inventory.collect()).toBe(pending);
    writeFileSync(join(gitConfigHome, "git/ignore"), "*.scratch\n");
    const ignored = await inventory.collect();
    expect(ignored).not.toBe(pending);
    writeFileSync(join(gitConfigHome, "git/attributes"), "*.md text eol=lf\n");
    expect(await inventory.collect()).not.toBe(ignored);
  } finally {
    rmSync(gitConfigHome, { recursive: true, force: true });
  }
  git(root, "checkout", "-q", branch);
  const integration = collector.collect();
  expect(integration.commitReviews).toEqual([]);
  expect(integration.commitReviewProblems).toEqual([]);
  expect((await inventory.collect()).count).toBe(0);
});

test("lightweight counts agree with document queues across supporting files, acknowledgments, formatting and baseline changes", async () => {
  const root = fixtures.project(),
    observations = summaryObservations(),
    reader = new ReviewInventory(root, observations);
  const decision = join(root, "workbench/decisions/ADR-00.md");
  const original = readFileSync(decision, "utf8");
  const compare = async (expected: number) => {
    const snapshot = await checkReviewFormatting(new WorkspaceCollector(root).collect(), new ReviewFormatter());
    expect(new WorkspaceIndex(snapshot).select({}).pendingReviews).toBe(expected);
    expect((await reader.collect()).count).toBe(expected);
  };
  await compare(0);
  // The full reader may have been evicted while another project was displayed.
  const first = await reader.collect();
  const replacement = new ReviewInventory(root, observations);
  let visits = 0;
  expect(
    await replacement.collect(undefined, undefined, () => {
      visits++;
    }),
  ).toBe(first);
  expect(visits).toBe(first.inputs.size);

  writeFileSync(decision, original + "\nA changed decision.\n");
  expect((await replacement.collect()).count).toBe(1);
  mkdirSync(join(root, "workbench/decisions/ADR-00"));
  writeFileSync(join(root, "workbench/decisions/ADR-00/evidence.txt"), "evidence\n");
  mkdirSync(join(root, "workbench/experiments"));
  writeFileSync(
    join(root, "workbench/experiments/EXP-00.md"),
    "---\nstatus: Planned\nenvironment: null\n---\n\n# EXP-0: Draft\n",
  );
  await compare(1);
  await formatPendingReviews(root);
  approveReviewFiles(root, reviewStatus(root, ReviewSource.Working).changes, true, ReviewSource.Working);
  await compare(0);
  writeFileSync(decision, original + "\n" + "A long paragraph that needs reflow. ".repeat(10) + "\n");
  approveReviewFiles(root, reviewStatus(root, ReviewSource.Working).changes, true, ReviewSource.Working);
  await compare(1);
  await formatPendingReviews(root);
  approveReviewFiles(root, reviewStatus(root, ReviewSource.Working).changes, true, ReviewSource.Working);
  await compare(0);
  git(root, "add", ".");
  git(root, "commit", "-qm", "New baseline");
  git(root, "checkout", "--detach", "-q");
  await compare(0);
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "unrelated oversized task\n".repeat(100_000));
  writeFileSync(join(root, "workbench/decisions/ADR-01.md"), original.replaceAll("ADR-0", "ADR-1"));
  expect((await reader.collect()).count).toBe(1);
});

test("cold and open review counts follow task outcomes, revised approval and supporting-file invalidation", async () => {
  const root = fixtures.project(),
    reader = new ReviewInventory(root),
    directory = join(root, "workbench/tasks");
  mkdirSync(directory);
  const path = join(directory, "TSK-00.md");
  writeFileSync(path, "---\nstatus: Planned\n---\n\n# TSK-0: Recover work\n\nKeep progress after restart.\n");
  const approve = () => {
    changeTaskStatus(root, "TSK-0", "Approved", readTaskGraph(root).tasks[0]?.reviewDigest, true);
  };
  const compare = async (expected: number) => {
    const snapshot = await checkReviewFormatting(new WorkspaceCollector(root).collect(), new ReviewFormatter());
    expect(new WorkspaceIndex(snapshot).select({}).pendingReviews).toBe(expected);
    expect((await reader.collect()).count).toBe(expected);
  };
  await compare(0);
  approve();
  changeTaskQueue(root, { action: "start", reference: "TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "TSK-0", detail: "Recovery verified." });
  await compare(1);
  mkdirSync(join(directory, "TSK-00"));
  mkdirSync(join(directory, "TSK-00/details"));
  await compare(1);
  writeFileSync(join(directory, "TSK-00/details/requirement.md"), "Preserve pending work.\n");
  await compare(1);
  approve();
  await compare(0);
  changeTaskQueue(root, { action: "start", reference: "TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "TSK-0", detail: "Supporting requirement verified." });
  await compare(1);
  // Invalid unrelated records do not hide independently actionable outcomes.
  writeFileSync(join(directory, "TSK-01.md"), "invalid task\n");
  await compare(1);
  writeFileSync(join(directory, "TSK-01.md"), "---\nstatus: Planned\n---\n\n# TSK-1: Future work\n");
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  await compare(0);
});

class ControlledWorker extends EventEmitter {
  requests: { id: string; path: string; generation: number }[] = [];
  postMessage(input: unknown) {
    if (input && typeof input === "object" && "generation" in input)
      this.requests.push(input as (typeof this.requests)[number]);
  }
  terminate = vi.fn(() => {
    this.emit("exit", 0);
    return Promise.resolve(0);
  });
  complete(count: number) {
    this.emit("message", { ...this.requests.at(-1), count, inputs: [] });
  }
}
const projects = ["a", "b", "c", "d"].map((id) => ({ id: id.repeat(24), path: `/fixture/${id}` }));
test("a stalled summary does not block the queue, superseded results cannot publish, and failures affect only outstanding work", async () => {
  const workers: ControlledWorker[] = [],
    updates: { id: string; count?: number; problem?: string }[] = [];
  const reviews = new ProjectReviews(
    "/unused",
    (id, value) => {
      updates.push({ id, ...value });
    },
    () => {
      const worker = new ControlledWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
  );
  try {
    reviews.read(projects);
    expect(workers).toHaveLength(2);
    const [slow, fast] = workers;
    if (!slow || !fast) throw new Error("Missing summary workers");
    fast.complete(1);
    expect(fast.requests.at(-1)?.id).toBe(projects[2]?.id);
    fast.complete(2);
    fast.complete(3);
    expect(updates.map((value) => value.count)).toEqual([1, 2, 3]);
    reviews.invalidate(projects[0]?.id);
    slow.complete(99);
    expect(updates).toHaveLength(3);
    expect(slow.requests).toHaveLength(2);
    slow.emit("exit", 1);
    const counts = reviews.read(projects);
    expect(counts.get(projects[0]?.id ?? "")?.problem).toContain("exited");
    expect(counts.get(projects[1]?.id ?? "")).toMatchObject({ count: 1 });
    expect(counts.get(projects[1]?.id ?? "")?.problem).toBeUndefined();
    reviews.read([]);
    expect(fast.terminate).toHaveBeenCalledOnce();
    expect(reviews.read([]).size).toBe(0);
    const root = fixtures.project();
    const project = { id: "e".repeat(24), path: root };
    const index = new WorkspaceIndex(new WorkspaceCollector(root).collect());
    reviews.read([project]);
    const summary = workers.at(-1);
    expect(summary?.requests.at(-1)?.id).toBe(project.id);
    reviews.observe(project, index);
    expect(summary?.terminate).toHaveBeenCalledOnce();
    expect(reviews.read([project]).get(project.id)?.count).toBe(0);
    const directory = join(root, "workbench/tasks");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "TSK-00.md"),
      "---\nstatus: Planned\ndepends_on: [demo:TSK-1]\n---\n\n# TSK-0: Missing input\n",
    );
    const broken = new WorkspaceCollector(root).collect();
    expect(broken.tasks.problem).toContain("TSK-1");
    await expect(new ReviewInventory(root).collect()).rejects.toThrow(/TSK-1/);
    reviews.observe(project, new WorkspaceIndex(broken));
    expect(reviews.read([project]).get(project.id)).toMatchObject({ count: 0, problem: broken.tasks.problem });
    const started = workers.length;
    reviews.observe(project);
    // The last monitor observation is still fresh, but delegation has ended.
    reviews.read([project]);
    expect(workers).toHaveLength(started + 1);
  } finally {
    await reviews.close();
  }
});

test("summary sweeps reuse stamps through a quiet minute, notice edits immediately and periodically reconcile", async () => {
  const root = fixtures.project(),
    observations = summaryObservations(),
    reader = new ReviewInventory(root, observations);
  const clock = vi.spyOn(Date, "now");
  let now = Date.now();
  clock.mockImplementation(() => now);
  const reports: string[] = [];
  const read = () =>
    reader.collect(undefined, (event) => {
      reports.push(event);
    });
  try {
    const first = await read();
    now += 61_000;
    expect(await read()).toBe(first);
    const path = join(root, "workbench/decisions/ADR-00.md");
    writeFileSync(path, readFileSync(path, "utf8") + "\nReview this.\n");
    expect((await read()).count).toBe(1);
    now += 601_000;
    expect((await read()).count).toBe(1);
    observations.retain(new Set());
    expect((await read()).count).toBe(1);
    expect(reports).toEqual(["cold", "hit", "changed", "reconcile", "cold"]);
  } finally {
    clock.mockRestore();
  }
});

test("two stuck inventory readers yield to later roots and a progressing scan stays alive", async () => {
  vi.useFakeTimers();
  const pool: ControlledWorker[] = [];
  const changes: string[] = [];
  const reviews = new ProjectReviews(
    "unused",
    (_id, value) => {
      if (value.count !== undefined) changes.push(String(value.count));
    },
    () => {
      const worker = new ControlledWorker();
      pool.push(worker);
      return worker as unknown as Worker;
    },
  );
  try {
    reviews.read(projects);
    await vi.advanceTimersByTimeAsync(60001);
    expect(pool).toHaveLength(4);
    const [old, , slow, fast] = pool;
    if (!old || !slow || !fast) throw new Error("Missing replacements");
    old.complete(99);
    fast.complete(3);
    await vi.advanceTimersByTimeAsync(50000);
    slow.emit("message", { ...slow.requests[0], progress: true });
    await vi.advanceTimersByTimeAsync(20000);
    slow.complete(4);
    expect(changes).toEqual(["3", "4"]);
    expect(slow.terminate).not.toHaveBeenCalled();
  } finally {
    await reviews.close();
    vi.useRealTimers();
  }
});

test("idle summaries back off only on hits and explicit refresh bypasses the delay", async () => {
  let now = 100_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const worker = new ControlledWorker();
  const summaries = new ProjectReviews("test", vi.fn(), () => worker as unknown as Worker);
  try {
    const selected = projects.slice(0, 1);
    const publish = () => worker.emit("message", { ...worker.requests.at(-1), count: 2, observation: "hit" });
    summaries.read(selected);
    publish();
    now += 15_000;
    summaries.read(selected);
    publish();
    now += 15_000;
    summaries.read(selected);
    expect(worker.requests).toHaveLength(2);
    summaries.read(selected, true);
    expect(worker.requests).toHaveLength(3);
    publish();
    summaries.invalidate();
    expect(worker.requests).toHaveLength(4);
  } finally {
    clock.mockRestore();
    await summaries.close();
  }
});

import { ReviewInventory } from "../../../src/server/projects/review-inventory.ts";
import * as queue from "../../../src/core/tasks/task-queue.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { webServers, readReconciledWebPage, postWebForm } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { parseDOM } from "../../fixtures/dom.mjs";
import { changeExperimentStatus, readExperiment } from "../../../src/core/experiments/experiment-workflow.ts";
import {
  approvedExperiments as queueExperiments,
  discardExperimentDraft,
  approveExperimentProtocol,
  approvedProtocol,
  createExperimentDraft,
  readExperimentProtocol,
  saveExperimentDraft,
} from "../../../src/core/experiments/experiment-plans.ts";
import { taskQueuePath, readTaskQueue } from "../../../src/core/tasks/task-queue.ts";
import { taskDigest } from "../../../src/core/tasks/task-model.ts";
import { requiredExperimentProtocol } from "../../../src/core/records/record-content.ts";
import { reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";
import { checkReview } from "../../../src/core/review/review-check.js";
import { syncMaps } from "../../../src/core/records/maps.ts";

const servers = webServers();
let root: string, path: string;
beforeEach(() => {
  root = servers.project();
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, ".git/local-state"));
  mkdirSync(join(root, "workbench/experiments"));
  path = join(root, "workbench/experiments/EXP-00.md");
  writeFileSync(
    path,
    "---\nstatus: Planned\nenvironment: null\n---\n\n# EXP-0: Compare parsers\n\n" +
      requiredExperimentProtocol.map((heading) => `## ${heading}\n\nDeclared protocol.\n`).join("\n"),
  );
});
const evidence =
  "\n## Execution provenance\n\nLocal synthetic fixture.\n\n## Evidence\n\nNo conclusive difference.\n\n## Decision\n\nInconclusive; retain the baseline.\n";
const changes = (source: ReviewSource = ReviewSource.Working) =>
  reviewStatus(root, source).changes.filter((change) => change.path.includes("/experiments/"));
const approve = () => approveExperimentProtocol(root, "demo:EXP-0", readExperimentProtocol(root, "demo:EXP-0").digest);

test("approved experiments keep queue order through execution and reapproval, then leave Work for outcome review", async () => {
  const web = await servers.start(root);
  const work = async () => parseDOM((await readReconciledWebPage(web, "/work")).html).window.document;
  expect((await work()).querySelector(".task-queue-row")).toBeNull();
  approve();
  const other = await createExperimentDraft(root, "A second experiment", undefined, readFileSync(path, "utf8"));
  approveExperimentProtocol(root, other, readExperimentProtocol(root, other).digest);
  const order = () => queue.inspectTaskQueue(root, queueExperiments(root)).entries.map((item) => item.reference);
  expect(order()).toEqual(["demo:EXP-0", "demo:EXP-1"]);
  queue.changeTaskQueue(root, { action: "move", reference: "demo:EXP-0", after: "demo:EXP-1" });
  expect(order()).toEqual(["demo:EXP-1", "demo:EXP-0"]);
  const first = await work();
  const row = first.querySelector('[data-task-node="demo:EXP-0"]');
  expect(row?.textContent).toContain("Protocol approved");
  expect(row?.querySelector("a")?.getAttribute("href")).toContain("/records/demo:EXP-0?workflow=1");
  const submitted = readTaskQueue(root);
  expect(submitted.entries.map((entry) => entry.reference)).toEqual(order());
  expect(first.querySelector(".task-queue-row")?.getAttribute("data-task-node")).toBe("demo:EXP-1");
  writeFileSync(path, readFileSync(path, "utf8").replace("Declared protocol.", "Changed protocol."));
  expect(order()).toEqual(["demo:EXP-1"]);
  expect((await work()).querySelector('[data-task-node="demo:EXP-0"]')).toBeNull();
  expect((await readReconciledWebPage(web, "/reviews")).html).toContain("Compare parsers");
  approve();
  expect(readTaskQueue(root)).toEqual(submitted);
  changeExperimentStatus(root, "EXP-0", "Running");
  expect((await work()).querySelector('[data-task-node="demo:EXP-0"]')?.textContent).toContain("Running");
  writeFileSync(path, readFileSync(path, "utf8") + evidence);
  changeExperimentStatus(root, "EXP-0", "Inconclusive");
  expect((await work()).querySelector('[data-task-node="demo:EXP-0"]')).toBeNull();
  expect(order()).toEqual(["demo:EXP-1"]);
}, 30000);

test("older protocol approvals reconstruct only a digest-matched plan", () => {
  approve();
  const { digest } = readExperimentProtocol(root, "demo:EXP-0");
  const original = readFileSync(path, "utf8");
  const queuePath = taskQueuePath(root);
  if (!queuePath) throw new Error("Missing experiment queue");
  const snapshot = join(dirname(queuePath), "experiment-protocols", digest + ".json");
  unlinkSync(snapshot);
  const completed = original.replace("status: Planned", "status: Accepted") + evidence;
  expect(approvedProtocol(root, "demo:EXP-0", completed)).toContain("Declared protocol.");
  expect(
    approvedProtocol(root, "demo:EXP-0", completed.replace("Declared protocol.", "Revised protocol.")),
  ).toBeUndefined();
});

test("completed evidence opens against the approved protocol without a Git baseline", async () => {
  approve();
  writeFileSync(path, readFileSync(path, "utf8").replace("status: Planned", "status: Accepted") + evidence);
  const web = await servers.start(root);
  const page = await readReconciledWebPage(web, "/review?path=workbench/experiments/EXP-00.md");
  expect(page.html).toContain("Compared with the approved experiment plan");
  expect(page.html).toContain("Inconclusive");
  expect(page.html).toContain("Document differences");
});

test("protocol approval and review of completed evidence are separate decisions", () => {
  const queue = readTaskQueue(root);
  const support = join(root, "workbench/experiments/EXP-00/measurements.json");
  mkdirSync(join(root, "workbench/experiments/EXP-00"));
  writeFileSync(support, '{"samples":[1,2,3]}\n');
  syncMaps(root);
  expect(changes()).toEqual([]);
  expect(() => {
    changeExperimentStatus(root, "EXP-0", "Running");
  }).toThrow(/Approve the current experiment protocol/);
  approve();
  changeExperimentStatus(root, "EXP-0", "Running");
  expect(syncMaps(root, true)).toEqual([]);
  expect(readFileSync(join(root, "workbench/experiment-map.md"), "utf8")).toContain("(Running)");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace("Declared protocol.", "Evaluate a more representative design."),
  );
  expect(() => {
    changeExperimentStatus(root, "EXP-0", "Inconclusive");
  }).toThrow(/Approve the current experiment protocol/);
  changeExperimentStatus(root, "EXP-0", "Planned");
  approve();
  changeExperimentStatus(root, "EXP-0", "Running");
  expect(() => {
    changeExperimentStatus(root, "EXP-0", "Inconclusive");
  }).toThrow(/Execution provenance/);
  git(root, "add", ".");
  expect(changes(ReviewSource.Staged)).toEqual([]);
  expect(() => {
    checkReview(root);
  }).not.toThrow();
  writeFileSync(path, readFileSync(path, "utf8") + evidence);
  changeExperimentStatus(root, "EXP-0", "Inconclusive");
  expect(readExperiment(root, "EXP-0").metadata.status).toBe("Inconclusive");
  expect(syncMaps(root, true)).toEqual([]);
  expect(readFileSync(join(root, "workbench/experiment-map.md"), "utf8")).toContain("(Inconclusive)");
  expect(
    changes()
      .map((change) => change.path)
      .sort(),
  ).toEqual(["workbench/experiments/EXP-00.md", "workbench/experiments/EXP-00/measurements.json"]);
  git(root, "add", ".");
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
  expect(readTaskQueue(root).entries).toEqual(queue.entries);
});

test("execution validates protocol completeness and stale requests cannot overwrite a newer record", () => {
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original.replace("## Hypothesis\n\nDeclared protocol.", "## Hypothesis\n"));
  expect(() => {
    changeExperimentStatus(root, "EXP-0", "Running");
  }).toThrow(/protocol sections: Hypothesis/);
  expect(readExperiment(root, "EXP-0").metadata.status).toBe("Planned");
  writeFileSync(path, original);
  approve();
  const planned = readExperiment(root, "EXP-0");
  changeExperimentStatus(root, "EXP-0", "Running", planned.digest);
  const current = readFileSync(path, "utf8");
  changeExperimentStatus(root, "EXP-0", "Running", readExperiment(root, "EXP-0").digest);
  expect(readFileSync(path, "utf8")).toBe(current);
  expect(() => {
    changeExperimentStatus(root, "EXP-0", "Planned", planned.digest);
  }).toThrow(/changed/);
  expect(readFileSync(path, "utf8")).toBe(current);
});

test("the browser approves a numbered protocol and reviews the completed outcome independently", async () => {
  const web = await servers.start(root);
  const initial = parseDOM((await readReconciledWebPage(web, "/records?type=EXP")).html).window.document;
  expect(initial.querySelector("main")?.textContent).toContain("Compare parsers");
  expect(
    parseDOM((await readReconciledWebPage(web, "/plans")).html).window.document.querySelector("main")?.textContent,
  ).not.toContain("Compare parsers");
  const page = parseDOM((await readReconciledWebPage(web, "/records/demo:EXP-0")).html).window.document;
  expect(page.querySelector('form[action$="/actions/task-state"]')).toBeNull();
  const protocolURL = [...page.querySelectorAll("a")]
    .find((link) => link.textContent === "Review protocol")
    ?.getAttribute("href");
  if (!protocolURL) throw new Error("Missing protocol review link");
  const protocolPage = parseDOM((await readReconciledWebPage(web, protocolURL)).html).window.document;
  expect(
    protocolPage.querySelector(".record-pane-content > .panel > .panel-body [data-reading-content] .document"),
  ).toBeTruthy();
  const protocol = protocolPage.querySelector<HTMLFormElement>('form[action$="/actions/plan-approve"]');
  if (!protocol) throw new Error("Missing protocol approval");
  const fieldsFor = (form: HTMLFormElement) =>
    Object.fromEntries(
      [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
    );
  const comments = protocolPage.querySelector<HTMLFormElement>("form[data-reading-form]");
  if (!comments) throw new Error("Missing protocol review");
  expect(protocolPage.querySelector("[data-reading-content] .document")?.textContent).toContain("Declared protocol.");
  expect(
    (await postWebForm(web, comments.getAttribute("action") ?? "", { ...fieldsFor(comments), operation: "start" }))
      .status,
  ).toBe(200);
  const draft = parseDOM((await readReconciledWebPage(web, protocolURL)).html).window.document;
  expect(draft.querySelector('[hidden] form[action$="/actions/plan-approve"]')).not.toBeNull();
  const draftForm = draft.querySelector<HTMLFormElement>("form[data-reading-form]");
  if (!draftForm) throw new Error("Missing active protocol review");
  const submission = await postWebForm(web, draftForm.getAttribute("action") ?? "", {
    ...fieldsFor(draftForm),
    operation: "submit",
    comment: "Measure parser allocations as well.",
  });
  expect(submission.status).toBe(200);
  expect(await submission.json()).toMatchObject({ redirect: "/reviews?scope=demo" });
  expect(readExperimentProtocol(root, "demo:EXP-0").approved).toBe(false);
  expect((await postWebForm(web, protocol.getAttribute("action") ?? "", fieldsFor(protocol))).status).toBe(200);
  changeExperimentStatus(root, "EXP-0", "Running", readExperiment(root, "EXP-0").digest);
  expect(readExperiment(root, "EXP-0").metadata.status).toBe("Running");
  writeFileSync(path, readFileSync(path, "utf8") + evidence);
  changeExperimentStatus(root, "EXP-0", "Inconclusive");
  const outcomes = parseDOM((await readReconciledWebPage(web, "/reviews")).html).window.document;
  expect(outcomes.querySelector("[data-review-source]")?.textContent).toContain("Compare parsers");
  const completedPage = parseDOM((await readReconciledWebPage(web, "/records/demo:EXP-0")).html).window.document;
  expect(completedPage.querySelector('form[action$="/actions/task-state"]')).toBeNull();
  const reviewURL = [...completedPage.querySelectorAll("a")]
    .find((link) => link.textContent === "Review outcome")
    ?.getAttribute("href");
  if (!reviewURL) throw new Error("Missing outcome review link");
  const review = parseDOM((await readReconciledWebPage(web, reviewURL)).html).window.document;
  expect(review.querySelector("form[data-reading-form]")).not.toBeNull();
  const approval = review.querySelector<HTMLFormElement>("form[data-review]");
  if (!approval) throw new Error("Missing outcome review");
  const fields = fieldsFor(approval);
  const completed = readExperiment(root, "EXP-0");
  const transition = await postWebForm(web, "/actions/task-state", {
    csrf: fields.csrf ?? "",
    reference: "demo:EXP-0",
    expected: completed.digest,
    state: "Planned",
  });
  expect(transition.status).toBe(400);
  expect(await transition.text()).toContain("Expected a task reference");
  expect(readFileSync(path, "utf8")).toBe(completed.contents);
  expect((await postWebForm(web, approval.getAttribute("action") ?? "", fields)).status).toBe(200);
  const accepted = parseDOM((await readReconciledWebPage(web, "/reviews")).html).window.document;
  expect(accepted.querySelector('[data-record-id="demo:EXP-0"]')).toBeNull();
  expect(readExperiment(root, "EXP-0").metadata.status).toBe("Inconclusive");
  const reviewedPage = parseDOM((await readReconciledWebPage(web, "/records/demo:EXP-0")).html).window.document;
  expect([...reviewedPage.querySelectorAll("a")].some((link) => link.textContent === "Review outcome")).toBe(false);
  writeFileSync(path, readFileSync(path, "utf8") + "\nAdditional measurement evidence.\n");
  expect(changes()).toHaveLength(1);
});

test("reopening a committed conclusion preserves its evidence and cannot remove the review requirement", () => {
  approve();
  changeExperimentStatus(root, "EXP-0", "Running");
  writeFileSync(path, readFileSync(path, "utf8") + evidence);
  changeExperimentStatus(root, "EXP-0", "Rejected");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Record a completed comparison");
  changeExperimentStatus(root, "EXP-0", "Running");
  expect(readFileSync(path, "utf8")).toContain("No conclusive difference.");
  git(root, "add", ".");
  expect(changes(ReviewSource.Staged)).toHaveLength(1);
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
});

test("a named draft enters Reviews when complete and receives an ID only after the inspected protocol is approved", async () => {
  const reference = await createExperimentDraft(root, "Compare schedulers");
  const web = await servers.start(root);
  const main = async (url: string) =>
    parseDOM((await readReconciledWebPage(web, url)).html).window.document.querySelector("main");
  expect((await main("/plans"))?.textContent).toContain("Compare schedulers");
  expect((await main("/reviews"))?.textContent).not.toContain("Compare schedulers");
  const draft = readExperimentProtocol(root, reference);
  expect(
    (await main("/plans/" + encodeURIComponent(reference)))?.querySelector(".panel [data-reading-content] .document"),
  ).not.toBeNull();
  expect(() => approveExperimentProtocol(root, reference, draft.digest)).toThrow(/Complete the experiment protocol/);
  const numberedPath = join(root, "workbench/experiments/EXP-01.md");
  expect(existsSync(numberedPath)).toBe(false);

  await expect(
    saveExperimentDraft(root, reference, readExperiment(root, "EXP-0").digest, draft.contents),
  ).rejects.toThrow(/draft changed/);
  const parts = readFileSync(path, "utf8").replace("Compare parsers", "Compare schedulers");
  await saveExperimentDraft(root, reference, taskDigest(draft.contents), parts);
  expect((await main("/reviews"))?.textContent).toContain("Compare schedulers");
  expect((await main("/plans"))?.textContent).not.toContain("Compare schedulers");
  expect(() => approveExperimentProtocol(root, reference, draft.digest)).toThrow(/protocol changed/);
  expect(existsSync(numberedPath)).toBe(false);

  const current = readExperimentProtocol(root, reference);
  expect(approveExperimentProtocol(root, reference, current.digest)).toBe("demo:EXP-1");
  expect(() => readExperimentProtocol(root, reference)).toThrow(/not found/);
  changeExperimentStatus(root, "EXP-1", "Running");
  expect(readExperiment(root, "EXP-1").metadata.status).toBe("Running");
});

test("protocol counts track incomplete records, drafts and interrupted publication", async () => {
  const reader = new ReviewInventory(root);
  const original = readFileSync(path, "utf8");
  const count = (await reader.collect()).count;
  expect(count).toBeGreaterThan(0);
  writeFileSync(path, original.replace("Declared protocol.", ""));
  expect((await reader.collect()).count).toBe(count - 1);
  const reference = await createExperimentDraft(root, "Second protocol", undefined, original);
  expect((await reader.collect()).count).toBe(count);
  const draft = readExperimentProtocol(root, reference);
  const interrupt = vi.spyOn(queue, "publishTaskTransition").mockImplementationOnce(() => {
    throw new Error("Publication interrupted");
  });
  try {
    expect(() => approveExperimentProtocol(root, reference, draft.digest)).toThrow("Publication interrupted");
  } finally {
    interrupt.mockRestore();
  }
  expect(() => {
    discardExperimentDraft(root, reference, taskDigest(draft.contents));
  }).toThrow(/interrupted/);
  expect(approveExperimentProtocol(root, reference, draft.digest)).toBe("demo:EXP-1");
  expect(readExperimentProtocol(root, "demo:EXP-1").approved).toBe(true);
  expect((await reader.collect()).count).toBe(count - 1);
});

test("a draft cannot lose evidence, ambiguous sections or a concurrent edit", async () => {
  const original = readFileSync(path, "utf8");
  for (const [suffix, error] of [
    [evidence, /evidence/],
    ["## Workload\n\nChanged.", /Duplicate/],
    [evidence + "\n## Extra assumptions\n", /before/],
  ] as const)
    await expect(createExperimentDraft(root, "New draft", undefined, original + suffix)).rejects.toThrow(error);
  const ref = await createExperimentDraft(root, "New draft");
  const digest = taskDigest(readExperimentProtocol(root, ref).contents);
  await saveExperimentDraft(root, ref, digest, original);
  expect(() => {
    discardExperimentDraft(root, ref, digest);
  }).toThrow(/changed/);
  discardExperimentDraft(root, ref, taskDigest(readExperimentProtocol(root, ref).contents));
  expect(() => readExperimentProtocol(root, ref)).toThrow(/not found/);
});

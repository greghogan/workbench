import { readProjectRecordFile, projectArchive } from "../records/archive-store.js";
import { relative } from "node:path";
import { parseDocument } from "yaml";
import {
  recordDocument,
  splitFrontmatter,
  experimentStatuses,
  type ExperimentStatus,
} from "../records/record-document.js";
import { parseReference } from "../records/record-files.js";
import { selectProject } from "../projects/project-configuration.js";
import { taskDigest } from "../tasks/task-model.js";
import { ProjectEdits } from "../projects/project-edits.js";
import { orderExperiment } from "../tasks/task-queue-state.js";
import { withTaskLock, readTaskQueue, publishTaskTransition } from "../tasks/task-queue.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { experimentEvidenceSections, section } from "../records/record-content.js";
import { requireExperimentProtocolApproval } from "./experiment-plans.js";

export const experimentResults = ["Accepted", "Rejected", "Inconclusive"] as const;
export type ExperimentResult = (typeof experimentResults)[number];

export function experimentReference(root: string, value: string, project?: string): string {
  const scoped = value.includes(":")
    ? value
    : `${selectProject(root, project).id}:${value.includes("-") ? value : `EXP-${value}`}`;
  const parsed = parseReference(root, scoped);
  if (parsed.kind !== "EXP") throw new InvalidInput("Expected an experiment reference");
  if (project && selectProject(root, project).id !== parsed.project.id)
    throw new InvalidInput(`Experiment ${value} conflicts with --project ${project}`);
  return `${parsed.project.id}:EXP-${parsed.number}`;
}
export function readExperiment(root: string, value: string, project?: string) {
  const reference = experimentReference(root, value, project),
    parsed = parseReference(root, reference);
  const contents = readProjectRecordFile(root, parsed.path).toString("utf8");
  return {
    reference,
    path: parsed.path,
    archived: projectArchive(root)?.files.has(relative(root, parsed.path).replaceAll("\\", "/")) === true,
    contents,
    digest: taskDigest(contents),
    ...recordDocument("EXP", contents, parsed.path),
  };
}
export function experimentIsResult(status: string): status is ExperimentResult {
  return experimentResults.some((result) => result === status);
}

/** Starting or resuming uses the approved protocol; the completed outcome receives ordinary record review. */
export function changeExperimentStatus(root: string, value: string, status: ExperimentStatus, expected?: string): void {
  withTaskLock(root, () => {
    if (!experimentStatuses.includes(status)) throw new InvalidInput("Unknown experiment transition");
    const experiment = readExperiment(root, value);
    if (experiment.archived) throw new InvalidInput("Restore archived records before changing their workflow state");
    if (expected !== undefined && expected !== experiment.digest)
      throw new StateConflict("Experiment changed; refresh its current contents");
    if (status === "Running" || experimentIsResult(status))
      requireExperimentProtocolApproval(root, experiment.reference, experiment.contents);
    if (experiment.metadata.status === status) return;
    if (experimentIsResult(status) && experiment.metadata.status !== "Running")
      throw new StateConflict("Start the experiment before recording its conclusion");
    if (experimentIsResult(status))
      for (const heading of experimentEvidenceSections)
        if (!section(experiment.body, heading)) throw new InvalidInput(`Completed experiment requires ## ${heading}`);
    const parts = splitFrontmatter(experiment.contents);
    if (!parts) throw new InvalidInput("Experiment frontmatter is missing");
    const header = parseDocument(parts.yaml);
    header.set("status", status);
    const ending = experiment.contents.includes("\r\n") ? "\r\n" : "\n";
    const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(experiment.contents);
    if (!match) throw new InvalidInput("Experiment frontmatter is incomplete");
    const contents = `---${ending}${header.toString().replaceAll("\n", ending)}---${ending}${experiment.contents.slice(match[0].length)}`;
    const edits = new ProjectEdits(root);
    const path = relative(root, experiment.path).replaceAll("\\", "/");
    edits.replace(path, Buffer.from(experiment.contents), contents);
    // Reuse durable workflow publication so record changes and derived maps recover together, without task decisions.
    const queue = readTaskQueue(root);
    const next =
      status === "Planned"
        ? queue
        : orderExperiment(queue, experiment.reference, new Date().toISOString(), experimentIsResult(status));
    publishTaskTransition(root, edits, queue, next);
  });
}

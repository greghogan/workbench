import { dirname, join, relative } from "node:path";
import { readConfig, selectProject } from "../projects/project-configuration.js";
import { ProjectEdits } from "../projects/project-edits.js";
import { rootOf } from "../projects/project-context.js";
import { projectArchive, projectRecordFileExists, readProjectRecordFile } from "../records/archive-store.js";
import { formatDocument } from "../records/formatting.js";
import {
  experimentEvidenceSections,
  experimentSections,
  requiredExperimentProtocol,
} from "../records/record-content.js";
import {
  editRecordMetadata,
  recordDocument,
  recordTitle,
  renderProseRecord,
  splitFrontmatter,
} from "../records/record-document.js";
import { parseReference } from "../records/record-files.js";
import { relativeRecordPath } from "../records/record-identity.js";
import { reserveRecordNumber } from "../records/record-sequences.js";

import { InvalidInput, MissingResource, StateConflict } from "../runtime/input-errors.js";
import { required } from "../runtime/invariants.js";
import { isRecord } from "../runtime/values.mjs";
import { BoundedState } from "../storage/bounded-state.js";
import { taskDigest } from "../tasks/task-model.js";
import { isExperimentEntry, orderExperiment } from "../tasks/task-queue-state.js";
import {
  publishTaskTransition,
  readTaskQueue,
  writeTaskQueue,
  taskQueuePath,
  withTaskLock,
} from "../tasks/task-queue.js";

const namedExperiment = /^([a-z][a-z0-9_-]*):experiment\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;

const digestPattern = /^[a-f0-9]{64}$/;
const stateLimit = 4 * 1024 * 1024;
export const isExperimentProtocolReference = (reference: string): boolean =>
  namedExperiment.test(reference) || isExperimentEntry(reference);

interface Draft {
  contents: string;
  reserved?: string;
}
interface ExperimentPlans {
  version: 1;
  drafts: Record<string, Draft>;
  approvals: Record<string, string>;
}
export interface ExperimentProtocolSummary {
  reference: string;
  scope: string;
  title: string;
  digest: string;
  draft: boolean;
  ready: boolean;
  approved: boolean;
  running?: true;
}

function decode(value: unknown): ExperimentPlans {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.drafts) || !isRecord(value.approvals))
    throw new InvalidInput("Invalid experiment plan state");
  const drafts: ExperimentPlans["drafts"] = {};
  const approvals: ExperimentPlans["approvals"] = {};
  for (const [reference, draft] of Object.entries(value.drafts)) {
    if (!namedExperiment.test(reference) || !isRecord(draft) || typeof draft.contents !== "string")
      throw new InvalidInput("Invalid experiment draft");
    if (draft.reserved !== undefined && (typeof draft.reserved !== "string" || !/^[0-9A-Z]+$/.test(draft.reserved)))
      throw new InvalidInput("Invalid reserved experiment number");
    drafts[reference] = {
      contents: draft.contents,
      ...(typeof draft.reserved === "string" ? { reserved: draft.reserved } : {}),
    };
  }
  for (const [reference, digest] of Object.entries(value.approvals)) {
    if (!isExperimentEntry(reference) || typeof digest !== "string" || !digestPattern.test(digest))
      throw new InvalidInput("Invalid experiment protocol approval");
    approvals[reference] = digest;
  }
  return { version: 1, drafts, approvals };
}

function planStore(root: string, observe?: (path: string) => void) {
  const queue = taskQueuePath(root);
  const path = queue && join(dirname(queue), "experiment-plans.json");
  const empty = (): ExperimentPlans => ({ version: 1, drafts: {}, approvals: {} });
  if (!path)
    return {
      read: empty,
      write: (): never => {
        throw new InvalidInput("Initialize local task state before saving an experiment plan");
      },
    };
  observe?.(path);
  return new BoundedState<ExperimentPlans>(() => path, stateLimit, decode, empty);
}

function environmentAvailable(root: string, reference: string, observe?: (path: string) => void): boolean {
  let path: string;
  try {
    ({ path } = parseReference(root, reference));
  } catch {
    return false;
  }
  observe?.(path);
  return projectRecordFileExists(root, path);
}

function protocol(
  root: string,
  reference: string,
  contents: string,
  approved?: string,
  observe?: (path: string) => void,
) {
  const match = namedExperiment.exec(reference);
  const scope = reference.split(":")[0] ?? "";
  const { body, metadata } = recordDocument("EXP", contents, reference);
  const { protocol: protocolBody, missing, hasEvidence } = experimentSections(body.replaceAll("\r\n", "\n"));
  const title = match
    ? /^# ([^\r\n]+)/.exec(body)?.[1]?.trim()
    : recordTitle("EXP", reference.slice(scope.length + 5), contents);
  if (!title) throw new InvalidInput("An experiment draft needs a title");
  const fields = {
    environment: metadata.environment,
    ...(metadata.extensions ? { extensions: metadata.extensions } : {}),
  };
  const presented = renderProseRecord(fields, protocolBody);
  const digest = taskDigest(presented);
  if (match && hasEvidence) throw new InvalidInput("Record experiment evidence only after protocol approval");
  const environmentMissing =
    metadata.environment && !environmentAvailable(root, metadata.environment, observe)
      ? metadata.environment
      : undefined;
  return {
    reference,
    scope,
    title,
    digest,
    draft: !!match,
    ready: missing.length === 0 && !environmentMissing,
    approved: approved === digest && !environmentMissing && !missing.length,
    status: metadata.status,
    protocolBody,
    contents,
    presented,
    missing,
    environmentMissing,
  };
}

function draftMarkdown(title: string, input?: string): string {
  const source =
    input === undefined
      ? renderProseRecord(
          { status: "Planned", environment: null },
          requiredExperimentProtocol.map((heading) => `## ${heading}\n`).join("\n"),
        )
      : editRecordMetadata(input, { status: "Planned" });
  recordDocument("EXP", source, title);
  const { yaml, body } = required(splitFrontmatter(source), "Experiment draft frontmatter");
  return `---\n${yaml}---\n\n# ${title}\n\n${body.replace(/^# [^\r\n]+\r?\n+/, "")}`;
}

export async function createExperimentDraft(
  root: string,
  title: string,
  scope?: string,
  input?: string,
): Promise<string> {
  title = title.trim();
  if (!title || /[\r\n]/.test(title)) throw new InvalidInput("An experiment title must be one nonempty line");
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const name = slug.length > 128 || !slug ? taskDigest(title).slice(0, 12) : slug;
  const reference = `${selectProject(root, scope).id}:experiment/${name}`;
  const contents = await formatDocument(
    draftMarkdown(title, input),
    "experiment.md",
    readConfig(root).markdown?.wrap_width ?? 120,
  );
  protocol(root, reference, contents);
  withTaskLock(root, () => {
    const store = planStore(root),
      state = store.read();
    if (state.drafts[reference]) throw new StateConflict(`${reference} already exists`);
    state.drafts[reference] = { contents };
    store.write(state);
  });
  return reference;
}

function readProtocol(root: string, reference: string, state: ExperimentPlans) {
  if (namedExperiment.test(reference)) {
    const draft = state.drafts[reference];
    if (!draft) throw new MissingResource(`Experiment draft not found: ${reference}`);
    return protocol(root, reference, draft.contents);
  }
  if (!isExperimentEntry(reference)) throw new InvalidInput("Select a scoped experiment or named experiment draft");
  const { path, number, project } = parseReference(root, reference);
  if (projectArchive(root)?.files.has(relative(root, path).replaceAll("\\", "/")))
    throw new InvalidInput("Restore the experiment before changing its protocol approval");
  const id = `${project.id}:EXP-${number}`;
  return protocol(root, id, readProjectRecordFile(root, path).toString("utf8"), state.approvals[id]);
}

export function readExperimentProtocol(root: string, reference: string) {
  return readProtocol(root, reference, planStore(root).read());
}

function requireCompleteProtocol(view: ReturnType<typeof protocol>): void {
  if (view.environmentMissing) throw new InvalidInput(`Environment record not found: ${view.environmentMissing}`);
  if (view.missing.length)
    throw new InvalidInput(`Complete the experiment protocol sections: ${view.missing.join(", ")}`);
}

export async function saveExperimentDraft(
  root: string,
  reference: string,
  expected: string,
  contents: string,
): Promise<void> {
  if (!namedExperiment.test(reference)) throw new InvalidInput("Select a named experiment draft");
  const title = readExperimentProtocol(root, reference).title;
  const formatted = await formatDocument(
    draftMarkdown(title, contents),
    "experiment.md",
    readConfig(root).markdown?.wrap_width ?? 120,
  );
  protocol(root, reference, formatted);
  withTaskLock(root, () => {
    const store = planStore(root),
      state = store.read();
    const draft = state.drafts[reference];
    if (!draft) throw new MissingResource(`Experiment draft not found: ${reference}`);
    if (draft.reserved || taskDigest(draft.contents) !== expected)
      throw new StateConflict("The experiment draft changed. Refresh it before editing.");
    state.drafts[reference] = { contents: formatted };
    store.write(state);
  });
}

// Keep snapshots separate from the bounded plan queue. An old experiment
// must never consume the space needed to approve the next draft.
function protocolSnapshot(root: string, digest: string) {
  const queue = required(taskQueuePath(root), "Missing experiment approval store");
  return new BoundedState<string | undefined>(
    () => join(dirname(queue), "experiment-protocols", digest + ".json"),
    stateLimit,
    (value) => {
      if (typeof value !== "string" || taskDigest(value) !== digest)
        throw new InvalidInput("Invalid approved experiment protocol");
      return value;
    },
    () => undefined,
  );
}

// The CLI has no workspace snapshot. Inspect only locally approved records, including
// approvals saved before experiments had a persistent queue position.
export function approvedExperiments(root: string) {
  const state = planStore(root).read();
  const result: ExperimentProtocolSummary[] = [];
  for (const reference of Object.keys(state.approvals)) {
    try {
      const view = readProtocol(root, reference, state);
      if (view.approved && (view.status === "Planned" || view.status === "Running")) result.push(summarize(view));
    } catch {
      // A record can be archived, removed or unreadable in this checkout.
    }
  }
  return result;
}

export function approveExperimentProtocol(root: string, reference: string, expected: string): string {
  return withTaskLock(root, () => {
    const store = planStore(root),
      state = store.read(),
      view = readProtocol(root, reference, state);
    if (view.digest !== expected)
      throw new StateConflict("The experiment protocol changed. Review the current version.");
    requireCompleteProtocol(view);
    if (!view.draft) {
      if (view.status !== "Planned")
        throw new StateConflict("Return the experiment to planning before approving a protocol.");
      state.approvals[view.reference] = expected;
      protocolSnapshot(root, expected).write(view.presented);
      store.write(state);
      const before = readTaskQueue(root);
      const after = orderExperiment(before, view.reference, new Date().toISOString());
      if (after !== before) writeTaskQueue(root, after);
      return view.reference;
    }

    const draft = required(state.drafts[reference], "Experiment draft disappeared");
    const owner = selectProject(root, view.scope),
      directory = rootOf(root, owner);
    const number = draft.reserved ?? reserveRecordNumber(directory, "EXP", root);
    const numbered = `${owner.id}:EXP-${number}`;
    const { yaml } = required(splitFrontmatter(view.contents), "Experiment draft frontmatter");
    const approved =
      `---\n${yaml}---\n\n${view.protocolBody.replace(/^# /, `# EXP-${number}: `)}\n\n` +
      experimentEvidenceSections.map((heading) => `## ${heading}\n`).join("\n");
    // Keep the reservation and approval durable before publishing the record, so a retry uses the same number.
    draft.reserved = number;
    const numberedPlan = protocol(root, numbered, approved);
    state.approvals[numbered] = numberedPlan.digest;
    protocolSnapshot(root, numberedPlan.digest).write(numberedPlan.presented);
    store.write(state);
    const path = `${owner.path === "." ? "" : owner.path + "/"}workbench/${relativeRecordPath("EXP", number)}`;
    const edits = new ProjectEdits(root);
    const previous = edits.read(path);
    if (previous !== undefined && previous !== approved)
      throw new StateConflict(`${numbered} has changed during approval`);
    if (previous === undefined) {
      edits.write(path, approved);
    }
    const queue = readTaskQueue(root);
    publishTaskTransition(root, edits, queue, orderExperiment(queue, numbered, new Date().toISOString()));
    removeDraft(state, reference);
    store.write(state);
    return numbered;
  });
}

/** Older approvals retained only a digest. Reconstruct only an exact match. */
export function approvedProtocol(root: string, reference: string, contents: string) {
  const state = planStore(root).read();
  const expected = state.approvals[reference];
  if (!expected) return;
  const saved = protocolSnapshot(root, expected).read();
  if (saved) return saved;
  const current = protocol(root, reference, contents);
  return current.digest === expected ? current.presented : undefined;
}

export function requireExperimentProtocolApproval(root: string, reference: string, contents: string): void {
  const view = protocol(root, reference, contents, planStore(root).read().approvals[reference]);
  requireCompleteProtocol(view);
  if (!view.approved) throw new StateConflict("Approve the current experiment protocol in Reviews before running it.");
}

function removeDraft(state: ExperimentPlans, reference: string) {
  state.drafts = Object.fromEntries(Object.entries(state.drafts).filter(([id]) => id !== reference));
}

export function discardExperimentDraft(root: string, reference: string, expected: string): void {
  withTaskLock(root, () => {
    const store = planStore(root),
      state = store.read();
    const draft = state.drafts[reference];
    if (!namedExperiment.test(reference) || !draft) throw new MissingResource("Select a named experiment draft");
    if (draft.reserved) throw new StateConflict("Finish the interrupted protocol approval before removing this draft.");
    if (taskDigest(draft.contents) !== expected)
      throw new StateConflict("The experiment draft changed. Refresh before deleting it.");
    removeDraft(state, reference);
    store.write(state);
  });
}

export const ProtocolState = { Draft: "draft", AwaitingApproval: "pending", Approved: "approved" } as const;
export function protocolPhase(view: ExperimentProtocolSummary) {
  return !view.ready ? ProtocolState.Draft : view.approved ? ProtocolState.Approved : ProtocolState.AwaitingApproval;
}
export function approvedWork(view: ExperimentProtocolSummary) {
  return protocolPhase(view) === ProtocolState.Approved;
}
export function workForExperiment(view: ExperimentProtocolSummary) {
  return view.running
    ? { status: "Running", nextAction: "Record the outcome", active: true }
    : { status: "Planned", nextAction: "Run the approved experiment", active: false };
}
const protocolLabels = { draft: "Draft", pending: "Awaiting approval", approved: "Approved" };
export function protocolState(view: ExperimentProtocolSummary) {
  return protocolLabels[protocolPhase(view)];
}

function summarize({
  reference,
  scope,
  title,
  digest,
  draft,
  ready,
  approved,
  status,
}: ReturnType<typeof protocol>): ExperimentProtocolSummary {
  return {
    reference,
    scope,
    title,
    digest,
    draft,
    ready,
    approved,
    ...(status === "Running" ? { running: true as const } : {}),
  };
}

export function experimentProtocolSummaries(
  root: string,
  records: readonly { id: string; read: () => string }[],
  observe?: (path: string) => void,
): ExperimentProtocolSummary[] {
  const state = planStore(root, observe).read();
  const views: ExperimentProtocolSummary[] = [];
  const published = new Set(records.map((record) => record.id));
  for (const [reference, draft] of Object.entries(state.drafts)) {
    const view = protocol(root, reference, draft.contents, undefined, observe);
    if (!draft.reserved || !published.has(view.scope + ":EXP-" + draft.reserved)) views.push(summarize(view));
  }
  for (const record of records) {
    try {
      const view = protocol(root, record.id, record.read(), state.approvals[record.id], observe);
      if (view.status === "Planned" || view.status === "Running") views.push(summarize(view));
    } catch {
      // A malformed record has its own diagnostic in Records. Keep other protocols reviewable.
    }
  }
  return views;
}

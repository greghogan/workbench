import type { BrowserRecord } from "../../records/record-service.js";
import { markdownExcerpt } from "../../records/markdown-excerpt.js";
import type { TaskStatus } from "../../records/record-document.js";
import { planningPaths, planPrefix } from "./plan-model.js";
import { readPlans, type PlanView } from "./planning-store.js";
import { planClaims, type PlanClaim, type StoredPlanOperation } from "./plan-operation-store.js";
import { checkoutOwnerLocation } from "../../projects/checkout-owner.js";

export interface PlanningRecord {
  reference: string;
  scope: string;
  name: string;
  title: string;
  summary: string;
  contents: string;
  digest: string;
  status: TaskStatus;
  addedAt?: string;
  instance?: string;
  parent?: string;
  dependencies: string[];
  problem?: string;
  draft: boolean;
  conflict: boolean;
  implementation?: { task: string; checkout: string; pending: boolean };
  approval?: { at: string; contents: string; current: boolean; files: PlanningRecord["files"] };
  files: { name: string; executable: boolean; oid: string }[];
  changedFiles: { name: string; change: "added" | "changed" | "removed" }[];
}
export function planningRecord(view: PlanView, claim?: PlanClaim): PlanningRecord {
  const supportingFiles = (entries: PlanView["entries"]) =>
    [...entries]
      .filter(([path]) => path.startsWith(planningPaths.files))
      .map(([path, entry]) => ({
        name: path.slice(planningPaths.files.length),
        executable: entry.mode === "100755",
        oid: entry.oid,
      }));
  const files = supportingFiles(view.entries);
  const instance = view.entries.get(planningPaths.instance)?.oid;
  const approvedFiles = view.approval ? supportingFiles(view.approval.entries) : [];
  const previous = new Map(approvedFiles.map((file) => [file.name, file]));
  const current = new Map(files.map((file) => [file.name, file]));
  const changedFiles = [...new Set([...previous.keys(), ...current.keys()])]
    .sort()
    .flatMap((name): PlanningRecord["changedFiles"] => {
      const before = previous.get(name),
        after = current.get(name);
      if (!before) return [{ name, change: "added" }];
      if (!after) return [{ name, change: "removed" }];
      return before.oid !== after.oid || before.executable !== after.executable ? [{ name, change: "changed" }] : [];
    });
  return {
    ...(claim
      ? {
          implementation: {
            task: claim.task,
            checkout: checkoutOwnerLocation(claim.operation.operation),
            pending: !claim.operation.operation.completed,
          },
        }
      : {}),
    reference: view.reference,
    scope: view.scope,
    name: view.name,
    title: view.document?.title ?? view.name,
    summary: markdownExcerpt(view.document?.body ?? "", ["Overview", "Review summary"]),
    contents: view.contents,
    digest: view.digest,
    ...(instance ? { instance } : {}),
    status: view.document?.metadata.status ?? "Planned",
    ...(view.document?.metadata.added_at ? { addedAt: view.document.metadata.added_at } : {}),
    ...(view.document?.metadata.parent ? { parent: view.document.metadata.parent } : {}),
    dependencies: view.document?.metadata.depends_on ?? [],
    ...(view.problem ? { problem: view.problem } : {}),
    draft: view.draft,
    conflict: view.conflict,
    ...(view.approval
      ? {
          approval: {
            at: view.approval.at,
            contents: view.approval.contents,
            current: view.approval.current,
            files: approvedFiles,
          },
        }
      : {}),
    files,
    changedFiles,
  };
}

export function readPlanningRecords(
  root: string,
  operations?: readonly StoredPlanOperation[],
  views = readPlans(root),
): PlanningRecord[] {
  const claims = new Map(planClaims(root, operations).map((claim) => [claim.reference, claim]));
  return views.map((view) => planningRecord(view, claims.get(view.reference)));
}

export function planningBrowserRecord(root: string, plan: PlanningRecord, status = plan.status): BrowserRecord {
  return {
    id: plan.reference,
    type: "TSK",
    scope: plan.scope,
    title: plan.title,
    summary: plan.summary,
    status,
    path: planPrefix(plan) + planningPaths.document,
    ...(plan.addedAt ? { addedAt: plan.addedAt } : {}),
    directory: root,
    editable: true,
    local: false,
    collection: false,
    ...(plan.problem ? { previewError: plan.problem } : {}),
  };
}

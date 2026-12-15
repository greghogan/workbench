import { lstatSync } from "node:fs";
import { ownedPath } from "../../runtime/paths.js";
import { taskFileChanges, type SupportingFileChange } from "../supporting-file-changes.js";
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
  implementation?: { task: string; checkout: string; pending: boolean; missing?: boolean };
  approval?: { at: string; contents: string; current: boolean; files: PlanningRecord["files"] };
  files: { name: string; executable: boolean; oid: string }[];
  changedFiles: SupportingFileChange[];
}
// Transfers survive branch switches and history rewrites. An unavailable
// checkout cannot tell us whether the numbered record was removed.
function missingDestination(checkout: string, path: string) {
  try {
    return (
      !!lstatSync(ownedPath(checkout, "workbench"), { throwIfNoEntry: false })?.isDirectory() &&
      !lstatSync(ownedPath(checkout, path), { throwIfNoEntry: false })
    );
  } catch {
    return false;
  }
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
  const checkout = claim && checkoutOwnerLocation(claim.operation.operation);
  const changedFiles = taskFileChanges(approvedFiles, files, (file) => file.oid);
  return {
    ...(claim
      ? {
          implementation: {
            task: claim.task,
            checkout: checkout ?? claim.operation.operation.checkout,
            ...(checkout &&
            claim.destination &&
            claim.operation.operation.completed &&
            missingDestination(checkout, claim.destination)
              ? { missing: true }
              : {}),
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

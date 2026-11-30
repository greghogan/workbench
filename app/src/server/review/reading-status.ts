import { resolve } from "node:path";
import { reviewHash } from "../../core/review/document-reviews.js";
import type { WorkspaceView } from "../workspace/workspace-service.js";
import { InvalidInput } from "../../core/runtime/input-errors.js";

export function readingStatuses(context: WorkspaceView, input: string) {
  let targets: unknown;
  try {
    targets = JSON.parse(input);
  } catch {
    throw new InvalidInput("Invalid document status selection");
  }
  if (!Array.isArray(targets) || targets.length > 16) throw new InvalidInput("Select up to 16 documents");
  return (targets as unknown[]).map((target) => {
    if (!Array.isArray(target) || (target.length !== 2 && target.length !== 3))
      throw new InvalidInput("Invalid document status selection");
    const values: unknown[] = target;
    const [storage, path, baseline] = values;
    if (
      baseline !== undefined &&
      (storage !== "working" || typeof baseline !== "string" || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(baseline))
    )
      throw new InvalidInput("Invalid document comparison");
    if ((storage !== "plan" && storage !== "working") || typeof path !== "string" || !path)
      throw new InvalidInput("Invalid document status selection");
    const digest = liveReadingDigest(context, storage, path, baseline);
    const change = digest && storage === "working" ? context.index.reviewChange(path) : undefined;
    return { digest, ...(change ? { decision: { digest: change.digest, approved: change.approved } } : {}) };
  });
}

export function liveReadingDigest(
  context: WorkspaceView,
  storage: "plan" | "working",
  target: string,
  baseline?: string,
): string | undefined {
  if (baseline && !context.workingDecision(target, baseline)) return;
  if (storage === "plan") {
    const protocol = context.experimentProtocols.find(({ reference }) => target === reference);
    if (protocol) return reviewHash(protocol.digest);
    const plan = context.index.snapshot.tasks.plans.find(
      ({ reference }) => target === reference || target.startsWith(reference + "/"),
    );
    if (!plan || !context.includesWorkflow(plan.scope)) return;
    const identity =
      target === plan.reference
        ? plan.digest
        : plan.files.find(({ name }) => name === target.slice(plan.reference.length + 1))?.oid;
    return identity && reviewHash(identity);
  }
  const group = context.index.reviews.byOwner.get(context.index.reviewOwnerPath(target));
  if (group && !context.includesReview(group)) return;
  const record =
    group?.record ?? context.index.recordAt(target) ?? context.index.references.owner(resolve(context.root, target));
  const document = record && context.index.snapshot.documents.get(record.id);
  const change = context.index.reviews.byPath.get(target);
  if (document && (group || context.includesWorkflow(record.scope, record.collection ? record.scope : ""))) {
    if (record.path === target) {
      const error = document.body.state === "unavailable" ? document.body.error : "";
      return reviewHash(JSON.stringify([document.digest, document.files, change?.after, error]));
    }
    const file = document.files.find(({ path }) => path === target);
    if (file) return reviewHash(JSON.stringify([file, change?.after]));
  }
  return change && group ? reviewHash(change.after) : undefined;
}

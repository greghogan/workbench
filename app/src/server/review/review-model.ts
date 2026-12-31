import { approvedProtocol } from "../../core/experiments/experiment-plans.js";
import { experimentChanges, experimentDigest, presentedReviewDigest } from "../../core/review/review-service.js";
import { reviewEntry } from "../../core/git/git-snapshot.js";
import { sourceURL } from "../routes/sources.js";
import { historyFiles, historyPreviewBlobs } from "../../core/git/history.js";
import { reviewFileLimit, reviewText } from "../../core/review/review-snapshot.js";
import { hasReviewBaseline } from "./comparison-result.js";
import { basename } from "node:path";
import { splitFrontmatter } from "../../core/records/record-document.js";
import { WebError } from "../http/errors.js";
import { type ReviewView } from "../routes/navigation-state.js";
import type { ViewContext } from "../workspace/view-context.js";
import { reviewLocation } from "./review-navigation.js";
import { Route, type RouteQuery } from "../routes/routes.js";

export function confirmationTitle(change: NonNullable<ReturnType<ViewContext["index"]["reviewChange"]>>) {
  const evidence = change.evidence;
  const source = evidence?.source === "confirmation" ? evidence.time : "Accepted history";
  return `${source} · ${change.digest.slice(0, 12)}`;
}

export function reviewHeading(contents: string, path: string): string {
  return (
    /^#\s+([^\r\n]+)(?:\r?\n|$)/.exec((splitFrontmatter(contents)?.body ?? contents).trimStart())?.[1] ?? basename(path)
  );
}

type ReviewPresentation =
  { kind: "diff" } | { kind: "markdown"; text: string } | { kind: "text"; text: string } | { kind: "binary" };

// A paired ADR compares against the selected delivery. Keep the working snapshot
// intact: its digest and contents are the only evidence used for confirmation.
function committedDecision(root: string, { commit, after }: { commit: string; after: string }) {
  if (after.startsWith("000000:")) return;
  const oid = reviewEntry(after).oid;
  // Most ADRs are text only. Defer the full tree until a historical link needs it.
  let inventory: ReturnType<typeof historyFiles>["logicalAfter"] | undefined;
  const files = () => {
    inventory ??= historyFiles(root, commit).logicalAfter;
    return inventory;
  };
  const bytes = historyPreviewBlobs(root, [oid], reviewFileLimit, reviewFileLimit, true).get(oid);
  if (!bytes || !reviewText(bytes)) throw new WebError(409, "The committed decision cannot be displayed as text");
  return {
    contents: bytes.toString("utf8"),
    history: {
      commit,
      get paths() {
        return files();
      },
      imageId: (file: string) => files().get(file)?.oid,
    },
  };
}

/** Resolve the exact selected version before any presentation work. */
export function reviewPageModel(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Review>,
  origin: NonNullable<ReturnType<typeof resolveReviewPage>>["origin"],
) {
  const path = parameters.path;
  if (!path) throw new WebError(400, "select a protected file");
  const change = context.index.reviewChange(path);
  if (!change) throw new WebError(404, "protected file version not found; refresh the queue");
  const document = context.reviewDocument(change);
  const before = document.before === null ? undefined : Buffer.from(document.before, "base64"),
    after = document.after === null ? undefined : Buffer.from(document.after, "base64"),
    record = context.index.recordAt(path),
    plan =
      record?.type === "EXP" && document.baseline.kind === "new" && after && reviewText(after)
        ? approvedProtocol(context.root, record.id, after.toString("utf8"))
        : undefined,
    previous =
      plan !== undefined
        ? Buffer.from(plan)
        : document.baselineContents === null
          ? before
          : Buffer.from(document.baselineContents);
  const readableBytes = (bytes: Buffer | undefined) => bytes !== undefined && path.endsWith(".md") && reviewText(bytes);
  const primary = context.index.reviewOwnerPath(path) === path;
  const readingTarget = {
    unit: context.workingReadingUnit,
    target: path,
    ...(origin ? { instance: origin.commit } : {}),
  };
  const readingState =
    (after && reviewText(after)) || (previous && reviewText(previous))
      ? context.readingReviews?.presentation(
          readingTarget,
          document.baseline.kind === "review" ? document.baseline.approvedAt : undefined,
        )
      : undefined;
  const pending = context.index.reviews.needsReview(change);
  const committed = origin && primary && readableBytes(after) ? committedDecision(context.root, origin) : undefined;
  const comparable =
    !!committed ||
    (primary &&
      readableBytes(after) &&
      (((plan !== undefined || hasReviewBaseline(document.baseline)) && readableBytes(previous)) ||
        readingState?.baseline !== undefined));
  const operation = after === undefined ? "deletion" : previous === undefined ? "addition" : "change";
  const confirmation = change.charter
    ? "Confirm authorship"
    : operation === "deletion"
      ? "Confirm deletion"
      : operation === "addition"
        ? "Confirm new file"
        : "Confirm changes";
  const choices: { value: ReviewView; label: string }[] = [
    ...(comparable ? [{ value: "diff" as const, label: "Diff" }] : []),
    ...(!comparable && (pending || !after) && readableBytes(previous)
      ? [{ value: "previous" as const, label: "Previous" }]
      : []),
    ...(!comparable && (after !== undefined || !readableBytes(previous))
      ? [{ value: "current" as const, label: "Current" }]
      : []),
  ];
  const requested =
    parameters.view ?? (comparable ? "diff" : after === undefined && readableBytes(previous) ? "previous" : "current");
  const view = choices.find((choice) => choice.value === requested)?.value;
  if (!view) throw new WebError(400, "unknown review view for this file");
  const contents = (view === "previous" ? previous : (after ?? previous)) ?? Buffer.alloc(0);
  const binary = !reviewText(contents),
    readable = path.endsWith(".md") && !binary,
    raw = contents.toString("utf8");
  const presentation: ReviewPresentation = comparable
    ? { kind: "diff" }
    : binary
      ? { kind: "binary" }
      : readable
        ? { kind: "markdown", text: raw }
        : { kind: "text", text: raw };
  const heading = reviewHeading((after ?? previous ?? Buffer.alloc(0)).toString("utf8"), path);
  return {
    path,
    change,
    document,
    before,
    after,
    contents,
    readingState,
    readingTarget,
    origin,
    committed,
    presentation,
    downloadBefore: presentation.kind === "binary" || presentation.kind === "text",
    plan,
    operation,
    confirmation,
    heading,
    choices,
    view,
    base: reviewLocation(context, { path, fromCommit: origin?.commit }),
    canApprove: pending && (view !== "previous" || after === undefined),
    beforeMode: change.before.split(":")[0] ?? "unknown",
    afterMode: change.after.split(":")[0] ?? "unknown",
    record: context.index.recordAt(path) ?? { directory: context.root, path },
  };
}

export function resolveReviewPage(context: ViewContext, parameters: RouteQuery<typeof Route.Review>) {
  if (parameters.id && parameters.path) throw new WebError(400, "select a record or a file, not both");
  const path = parameters.id ? context.index.reviews.byId.get(parameters.id)?.path : parameters.path;
  const origin = path ? context.workingDecision(path, parameters.fromCommit) : undefined;
  if (parameters.fromCommit && !origin)
    throw new WebError(409, "This decision is no longer paired with that commit. Reopen it from Reviews.", {
      recovery: { href: sourceURL(context, Route.Reviews), label: "Open Reviews" },
    });
  if (parameters.id && !path) throw new WebError(404, "protected record not found; refresh the queue");
  if (!path) return null;
  const owner = context.index.reviewOwnerPath(path);
  const group = context.index.reviews.byOwner.get(owner);
  if (!group) throw new WebError(404, "protected record not found; refresh the queue");
  if (path !== owner && !group.changes.some((change) => change.path === path))
    throw new WebError(404, "protected file not found; refresh the queue");
  if (!context.includesReview(group)) throw new WebError(404, "protected record is outside the selected source");
  if (!group.pending && !origin) return null;
  return {
    owner,
    group,
    origin,
    heading: group.record?.title ?? basename(owner),
  };
}

export function prepareReviewPage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Review>,
  target = resolveReviewPage(context, parameters),
) {
  if (!target) return null;
  const { owner, group } = target;
  const grouped =
    group.record?.type === "EXP" &&
    !target.origin &&
    (group.changes.some((change) => change.path !== owner) || context.document(group.record.id).files.length > 0);
  const path =
    !grouped && parameters.path && group.changes.some((change) => change.path === parameters.path)
      ? parameters.path
      : owner;
  const selected = context.index.reviewChange(path);
  const primaryParameters = { ...parameters, path };
  const primary =
    selected && (target.origin || context.index.reviews.needsReview(selected))
      ? reviewPageModel(context, primaryParameters, target.origin)
      : undefined;
  const supporting = group.changes.filter(
    (change) => change.path !== path && context.index.reviews.needsReview(change),
  );
  const unchanged = !primary && group.record ? context.document(group.record.id).contents : undefined;
  const heading = primary?.heading ?? (unchanged !== undefined ? reviewHeading(unchanged, owner) : basename(owner));
  const inventory = grouped ? experimentChanges(group.changes, owner) : [];
  const anchor = grouped ? inventory.find((change) => context.index.reviews.needsReview(change)) : undefined;
  const head = context.index.snapshot.review.head;
  const experiment = anchor ? experimentDigest(inventory, head) : undefined;
  const batch =
    anchor && experiment && (!primary || primary.canApprove)
      ? {
          change: anchor,
          document: { before: null, after: null, error: "" },
          experiment,
          digest: presentedReviewDigest(anchor, head, experiment),
        }
      : undefined;
  return {
    batch,
    grouped,
    files: inventory.filter((file) => file.path !== owner),
    primary,
    supporting,
    unchanged,
    heading,
    owner,
    path,
    presentations: batch ? [batch] : primary?.canApprove ? [primary] : [],
  };
}

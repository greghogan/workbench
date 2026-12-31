import { sample, type AttachmentSample } from "../../core/review/attachment-sample.js";
import { checkoutReviewUnits } from "../review/task-review-groups.js";
import { retainedDeliveries } from "./task-state.js";
import { workerFailure } from "../http/error-response.js";
import { reviewText } from "../../core/review/review-snapshot.js";
import { join, dirname } from "node:path";
import { citationDocumentSources } from "../../core/citations/citations.js";
import { contentDigest, previewLimit, supportingFiles } from "../../core/records/record-service.js";
import {
  reviewedBaselines,
  readReviewApprovals,
  reviewFileContents,
  ReviewSource,
  reviewStatus,
  reviewChangeStatus,
  presentedReviewDigest,
  workingReviewContents,
} from "../../core/review/review-service.js";
import { CollectionComparisons, type CollectionComparison } from "../review/collection-comparison.js";
import { acquireComparison, type ComparisonResult, type ReviewBaseline } from "../review/comparison-result.js";
import { isSvg, svgSize } from "../documents/document-image.js";
import { ownedFileBytes } from "../../core/collections/collection-files.js";
import { type RecordDocument, type ReviewDocument } from "./workspace-snapshot.js";
import type { AcquiredCatalog, Acquisition } from "./workspace-collector.js";

export interface ReviewHistory {
  key: string;
  at: number;
  baselines: ReturnType<typeof reviewedBaselines>;
  historical: ReturnType<typeof checkoutReviewUnits>;
  deliveries?: ReturnType<typeof retainedDeliveries>;
}

export function acquireReview(
  root: string,
  pass: Acquisition,
  catalog: AcquiredCatalog,
  comparisonsCache: CollectionComparisons,
  history: ReviewHistory | undefined,
) {
  const { previous, observe, observed, unchanged, fresh, gitInputs, metadata } = pass;
  const { indexPath: gitIndex, receiptPath } = gitInputs.layout;
  const { collections, git, oldDocument, captureBody, records, reuse } = catalog;
  const primaryReviewPaths = new Set(records.map((record) => record.path));
  const hashes = new Map<string, { algorithm: string; hash: string; sample?: AttachmentSample }>();
  // Share the review hash pass. Keep counts for every file, with a byte
  // budget across the checkout for preview text. Never cache confirmation.
  let remaining = 1024 * 1024;
  const evidence = new Set(
    records.filter((record) => record.type === "EXP").map((record) => join(root, record.path.slice(0, -3))),
  );

  // Supporting files discovered by Git may be outside the rendered catalog.
  if (reuse) for (const path of reuse.hashes.keys()) observe(path);
  const approvals = readReviewApprovals(receiptPath);
  const statusFor = reviewChangeStatus(root, receiptPath, approvals);
  const status = reuse
    ? {
        ...reuse.snapshot.review,
        ...statusFor(reuse.snapshot.review.changes),
      }
    : reviewStatus(
        root,
        ReviewSource.Working,
        git,
        (path, algorithm, read) => {
          observe(path);
          const old = previous?.hashes.get(path);
          const stable = old?.algorithm === algorithm && unchanged(path);
          const preview = !stable && evidence.has(dirname(path)) ? sample(16384) : undefined;
          const hash = stable ? old.hash : read(preview?.observe);
          let data = stable ? old.sample : preview?.finish();
          if (data?.preview) {
            const cost = Buffer.byteLength(data.preview);
            if (cost <= remaining) remaining -= cost;
            else data = { ...data, preview: undefined };
          }
          hashes.set(path, { algorithm, hash, ...(data ? { sample: data } : {}) });
          return hash;
        },
        statusFor,
      );
  const samples = new Map<string, AttachmentSample & { oid: string }>();
  for (const change of status.changes) {
    const entry = (reuse?.hashes ?? hashes).get(join(root, change.path));
    if (entry?.sample && change.after.endsWith(":" + entry.hash))
      samples.set(change.path, { ...entry.sample, oid: entry.hash });
  }
  const review = {
    ...status,
    samples,
    changes: status.changes.map((change) => ({ ...change, digest: presentedReviewDigest(change, status.head) })),
  };
  git.prefetch([
    ...review.changes
      .filter((change) => primaryReviewPaths.has(change.path))
      .flatMap((change) =>
        [change.before]
          .filter((identity) => !identity.startsWith("000000:"))
          .map((identity) => identity.split(":")[1] ?? ""),
      ),
  ]);
  const documents = new Map<string, RecordDocument>(),
    reviewDocuments = new Map<string, ReviewDocument>();
  const comparisons = new Map<string, CollectionComparison>();
  const removedReviews = new Map<string, ComparisonResult>();
  let retained = 0;
  const charge = (...values: (string | null | undefined)[]) => {
    for (const value of values) if (value) retained += Buffer.byteLength(value);
    if (retained > 64 * 1024 * 1024)
      throw new Error("workspace browser snapshot exceeds 64 MiB; use the CLI for this workspace");
  };
  const head = git.head;
  const historyKey = contentDigest(
    JSON.stringify([
      head,
      [...gitInputs.inputs]
        .filter((path) => path !== gitIndex && path !== receiptPath)
        .map((path) => [path, observed.get(path)]),
    ]),
  );
  const savedHistory = !fresh && history?.key === historyKey && Date.now() - history.at < 60_000 ? history : undefined;
  const receiptChanged = !unchanged(receiptPath);
  const baselines =
    !receiptChanged && savedHistory ? savedHistory.baselines : reviewedBaselines(root, head, undefined, approvals);
  // A receipt can change for an unrelated file. Compare only the reader's
  // saved baseline for this path, without decoding the original Git blob.
  const unchangedBaseline = (path: string) => {
    if (!savedHistory) return false;
    if (!receiptChanged) return true;
    const before = savedHistory.baselines.get(path);
    const after = baselines.get(path);
    return (
      before?.approvedAt === after?.approvedAt && before?.contents === after?.contents && before?.mode === after?.mode
    );
  };
  const baselineFor = (path: string): ReviewBaseline => {
    const saved = baselines.get(path);
    return saved
      ? { kind: "review", approvedAt: saved.approvedAt }
      : { kind: git.committed.has(path) ? "commit" : "new" };
  };
  const recordComparisons = new Map<string, { contents: string; comparison: ComparisonResult }>();
  const compareCurrent = (path: string, contents: string): ComparisonResult => {
    const existing = recordComparisons.get(path);
    if (existing?.contents === contents) return existing.comparison;
    const comparison = acquireComparison(() => ({
      before: baselines.get(path)?.contents ?? git.committedBytes(path)?.toString("utf8") ?? "",
      after: contents,
    }));
    recordComparisons.set(path, { contents, comparison });
    return comparison;
  };
  const currentModes = new Map(review.changes.map((change) => [change.path, change.after.split(":")[0]]));
  const supportInputs = new Map<string, ReadonlySet<string>>();
  const supportDigests = new Map<string, string>();
  for (const record of records) {
    if (!record.archive) observe(join(record.directory, record.path));
    const mayDefer =
      (record.archive !== undefined || record.type !== "TSK") &&
      !currentModes.has(record.path) &&
      !baselines.has(record.path);
    let lazy = false,
      object: string | undefined,
      contents = "",
      digest = "",
      error = "",
      reviewedComparison = acquireComparison(() => null),
      baseline: ReviewBaseline = { kind: "new" },
      files: RecordDocument["files"] = [];
    try {
      const old = oldDocument(record);
      if (
        mayDefer &&
        old?.body.state === "deferred" &&
        !fresh &&
        (record.archive || unchanged(join(record.directory, record.path)))
      ) {
        digest = old.digest;
        object = old.body.object;
        lazy = true;
      } else {
        ({ contents, digest, object } = captureBody(record));
        lazy = mayDefer && (record.archive !== undefined || object !== undefined);
      }
      const tracked = previous?.supportInputs.get(record.id);
      if (!fresh && old && tracked && [...tracked].every(unchanged)) {
        files = old.files;
        supportInputs.set(record.id, tracked);
        for (const path of tracked) observe(path);
      } else {
        const tracked = new Set<string>();
        files = supportingFiles(
          record,
          (path) => {
            observe(path);
            tracked.add(path);
          },
          metadata,
        );
        supportInputs.set(record.id, tracked);
      }
      // The browser previews bounded files. Compare their bytes when an input stamp changes.
      const previousFiles = new Map(old?.files.map((file) => [file.path, file]));
      files = files.map((file) => {
        if (record.archive || file.size > previewLimit) return file;
        const path = join(record.directory, file.path);
        const saved = unchanged(path) ? previousFiles.get(file.path) : undefined;
        if (saved?.digest) {
          supportDigests.set(path, saved.digest);
          return saved;
        }
        const contents = ownedFileBytes(record.directory, file.path, previewLimit);
        const digest = contentDigest(contents);
        const svg = isSvg(file.path) ? svgSize(contents) : undefined;
        supportDigests.set(path, digest);
        return { ...file, digest, ...(svg ? { svg } : {}) };
      });
    } catch (cause) {
      error = String(cause);
    }
    if (!error && record.type === "ADR" && !record.local) {
      baseline = baselineFor(record.path);
      reviewedComparison =
        baseline.kind === "commit" && !currentModes.has(record.path)
          ? lazy
            ? acquireComparison(() => null)
            : acquireComparison(() => ({ before: contents, after: contents }))
          : compareCurrent(record.path, contents);
    }
    const beforeMode = baselines.get(record.path)?.mode ?? git.committed.get(record.path)?.mode;
    const afterMode = currentModes.get(record.path) ?? git.committed.get(record.path)?.mode;
    const modeChange =
      beforeMode && afterMode && beforeMode !== afterMode && beforeMode !== "000000" && afterMode !== "000000"
        ? { before: beforeMode, after: afterMode }
        : undefined;
    let citation: RecordDocument["citation"];
    if (record.type === "CIT") {
      try {
        const sources = citationDocumentSources(root, record.id);
        for (const source of sources) {
          observe(source.path);
          observe(source.originalPath);
        }
        citation = { sources, error: "" };
        record.citationPresence = {
          present: sources.filter((source) => source.present).length,
          total: sources.length,
        };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        citation = { sources: [], error: message, failure: workerFailure(cause) };
        record.citationPresence = { error: message };
      }
    }
    charge(lazy ? undefined : contents, JSON.stringify(reviewedComparison), citation ? JSON.stringify(citation) : "");
    documents.set(record.id, {
      body: error
        ? { state: "unavailable", error }
        : lazy
          ? { state: "deferred", ...(object ? { object } : {}) }
          : { state: "loaded", contents, ...(object ? { object } : {}) },
      digest,
      reviewed: reviewedComparison,
      ...(modeChange ? { modeChange } : {}),
      baseline,
      files,
      ...(citation ? { citation } : {}),
    });
  }
  for (const collection of collections) {
    const comparison = comparisonsCache.compare(root, collection, records);
    comparisons.set(collection.pin.id, comparison);
    if (comparison.state === "compared")
      for (const decision of comparison.decisions) {
        charge(decision.before, decision.after);
        if (decision.status === "removed") {
          const path = `workbench/collections/${collection.pin.id}/${decision.path}`;
          const comparison = compareCurrent(path, "");
          removedReviews.set(decision.id, comparison);
          charge(JSON.stringify(comparison));
        }
      }
  }
  for (const change of review.changes) {
    observe(join(root, change.path));
    if (!primaryReviewPaths.has(change.path) || !change.path.endsWith(".md")) {
      reviewDocuments.set(change.digest, {
        before: null,
        after: null,
        lazy: true,
        reviewed: acquireComparison(() => null),
        baseline: baselineFor(change.path),
        baselineContents: change.path.endsWith(".md") ? (baselines.get(change.path)?.contents ?? null) : null,
        error: "",
      });
      continue;
    }
    try {
      const old = !fresh ? previous?.snapshot.reviewDocuments.get(change.digest) : undefined;
      // The change digest covers both file versions. The reader's baseline
      // can advance independently when a review is acknowledged.
      if (old && !old.lazy && !old.error && old.reviewed.state === "available" && unchangedBaseline(change.path)) {
        charge(old.before, old.after, old.baselineContents, JSON.stringify(old.reviewed));
        reviewDocuments.set(change.digest, old);
        continue;
      }
      const { before: prior, after: current } =
        old && !old.error && !old.lazy
          ? old
          : {
              before: reviewFileContents(root, change.before, git)?.toString("base64") ?? null,
              after: workingReviewContents(root, change)?.toString("base64") ?? null,
            };
      const before = prior === null ? undefined : Buffer.from(prior, "base64");
      const after = current === null ? undefined : Buffer.from(current, "base64");
      const readableMarkdown =
        (before === undefined || reviewText(before)) && (after === undefined || reviewText(after));
      const baseline = baselineFor(change.path);
      const baselineContents = baselines.get(change.path)?.contents ?? before?.toString("utf8") ?? null;
      const reviewed = readableMarkdown
        ? compareCurrent(change.path, after?.toString("utf8") ?? "")
        : acquireComparison(() => null);
      charge(prior, current, baselineContents, JSON.stringify(reviewed));
      reviewDocuments.set(change.digest, {
        before: prior,
        after: current,
        reviewed,
        baseline,
        baselineContents,
        error: "",
      });
    } catch (cause) {
      reviewDocuments.set(change.digest, {
        before: null,
        after: null,
        reviewed: acquireComparison(() => null),
        baseline: baselineFor(change.path),
        baselineContents: null,
        error: String(cause),
      });
    }
  }
  return {
    review,
    documents,
    reviewDocuments,
    comparisons,
    removedReviews,
    hashes: reuse?.hashes ?? hashes,
    supportInputs,
    supportDigests,
    historyKey,
    savedHistory,
    baselines,
    baselineFor,
    compareCurrent,
    statusFor,
    charge,
  };
}

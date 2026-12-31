import { readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { writeReviews } from "../../../src/cli/review-comments.ts";
import { expect, test } from "vitest";
import {
  DocumentReviewStore,
  DraftConflict,
  changeComments,
  commentListVersion,
  documentReviewKey,
  ensureDocumentReviewStatePath,
  readingVersion,
  reviewHash,
} from "../../../src/core/review/document-reviews.ts";
import { webServers } from "../../fixtures/web.mjs";

test("comment edits preserve earlier revisions, including comments without stored IDs", () => {
  const original = [{ text: "First", version: reviewHash("source") }];
  const id = "fedcba98-7654-4321-9876-123456789abc";
  const added = changeComments(original, { action: "add", comments: original }, () => id);
  const edited = changeComments(added, { action: "edit", comment: "legacy-0", text: "Updated" });
  expect(changeComments(edited, { action: "remove", comment: id })).toEqual([{ ...original[0], text: "Updated" }]);
  expect(edited).toHaveLength(2);
  expect(added[0]?.text).toBe("First");
  expect(original).toHaveLength(1);
});

const fixture = webServers();

test("migrates prior reviews and recovers a partially published submission", async () => {
  const root = fixture.project();
  const version = {
    unit: "working",
    target: "example",
    title: "An example",
    scope: "demo",
    collection: "",
    location: "/records/demo:ADR-0",
    contents: "The previous draft.",
    seen: 100,
  };
  const key = documentReviewKey(version);
  const id = "110e8400-e29b-41d4-a716-446655440000";
  const review = {
    id,
    version: { ...version, digest: reviewHash(version.contents) },
    submitted: "2026-01-01T00:00:00.000Z",
    comments: [{ text: "A retained comment.", version: reviewHash(version.contents) }],
  };
  const legacy = ensureDocumentReviewStatePath(root);
  mkdirSync(dirname(legacy), { recursive: true });
  writeFileSync(
    legacy,
    JSON.stringify({
      version: 1,
      drafts: { [key]: { id: "120e8400-e29b-41d4-a716-446655440000", version, comments: [] } },
      baselines: {},
      submitted: { [id]: review },
    }),
  );
  const store = new DocumentReviewStore(root);
  expect(store.open().map((item) => item.id)).toEqual([id]);
  const draft = store.begin(version);
  const baseline = { contents: version.contents, seen: version.seen, submitted: 101 };
  const pending = { key, state: { baseline }, review: { ...review, id: draft.id } };
  writeFileSync(join(legacy.slice(0, -5), "pending.json"), JSON.stringify(pending));

  const restored = new DocumentReviewStore(root);
  restored.validateStoredReviews();
  const journal = join(legacy.slice(0, -5), "pending.json");
  expect(JSON.parse(readFileSync(journal, "utf8"))).toEqual(pending);
  writeFileSync(journal, "{");
  expect(() => {
    restored.validateStoredReviews();
  }).toThrow();
  writeFileSync(journal, JSON.stringify(pending));
  expect(restored.get(draft.id)).toMatchObject({ comments: review.comments });
  expect(restored.presentation(key)).toEqual({ draft: undefined, baseline });
  expect(() =>
    restored.update(
      key,
      { id: draft.id, version: readingVersion(version), commentsVersion: commentListVersion([]) },
      { action: "submit", comments: [] },
    ),
  ).toThrow(/already used/);
  const directory = join(legacy.slice(0, -5), "open");
  const summary = join(directory, id + ".summary");
  writeFileSync(summary, "{broken");
  rmSync(join(directory, draft.id + ".summary"), { force: true });
  expect(restored.openSummaries().reviews).toHaveLength(2);
  expect(JSON.parse(readFileSync(summary, "utf8"))).toMatchObject({ id, count: 1 });
  const saved = JSON.parse(readFileSync(summary, "utf8")) as Record<string, unknown>;
  writeFileSync(summary, JSON.stringify({ ...saved, scope: "different" }));
  expect(new DocumentReviewStore(root).openSummaries().reviews.find((row) => row.id === id)?.scope).toBe("demo");
  restored.close(id);
  const open: string[] = [];
  restored.visit([id, draft.id], true, (review) => open.push(review.id));
  expect(open).toEqual([draft.id]);
  expect(restored.open().map((item) => item.id)).toEqual([draft.id]);
  expect([id, draft.id].map((key) => restored.get(key).id)).toEqual([id, draft.id]);

  const output: string[] = [];
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk: Buffer, _encoding, done) {
      setImmediate(() => {
        output.push(chunk.toString());
        done();
      });
    },
  });
  await writeReviews(restored, { all: {} }, sink);
  expect(JSON.parse(output.join(""))).toEqual([restored.get(draft.id)]);
  expect(sink.writableEnded).toBe(false);
  output.length = 0;
  const missing = "00000000-0000-4000-8000-000000000000";
  await expect(writeReviews(restored, { ids: [id, missing] }, sink)).rejects.toThrow(JSON.stringify(root));
  expect(output).toEqual([]);
  // Replay each durable boundary of a revision. Closing the superseded
  // request later must leave the replacement open.
  const replacement = {
    ...restored.get(draft.id),
    id: "bc212975-a05c-41c1-a368-114ac5d385b6",
    comments: review.comments,
  };
  const closed = { ...restored.get(draft.id), closed: new Date().toISOString(), supersededBy: replacement.id };
  for (const partial of [false, true, true]) {
    writeFileSync(journal, JSON.stringify({ closed, replacement }));
    if (partial) writeFileSync(join(directory, replacement.id + ".json"), JSON.stringify(replacement));
    const recovered = new DocumentReviewStore(root);
    expect(recovered.open().map((row) => row.id)).toEqual([replacement.id]);
    expect(recovered.get(draft.id).supersededBy).toBe(replacement.id);
    expect(() => recovered.editable(draft.id)).toThrow(replacement.id);
    recovered.close(draft.id);
    expect(recovered.get(replacement.id).comments).toEqual(replacement.comments);
  }
  const original = join(directory, replacement.id + ".json");
  writeFileSync(original, "incomplete");
  rmSync(join(directory, replacement.id + ".summary"));
  expect(() => new DocumentReviewStore(root).openSummaries()).toThrow(replacement.id);
  expect(readFileSync(original, "utf8")).toBe("incomplete");
  await expect(writeReviews(restored, { ids: [id, draft.id] }, sink)).rejects.toThrow();
  expect(output).toEqual([]);
  sink.end();
});

test("replays an interrupted draft move exactly once", () => {
  const root = fixture.project();
  const store = new DocumentReviewStore(root);
  const old = {
    unit: "plan",
    target: "demo:plan/old",
    title: "Draft plan",
    scope: "demo",
    collection: "",
    location: "/plans/demo%3Aplan%2Fold",
    contents: "Plan contents",
    seen: 100,
  };
  const next = { ...old, target: "demo:plan/new", location: "/plans/demo%3Aplan%2Fnew" };
  const from = documentReviewKey(old),
    key = documentReviewKey(next);
  const draft = store.begin(old);
  const directory = ensureDocumentReviewStatePath(root).slice(0, -5);
  const state = { draft: { ...draft, version: next } };
  writeFileSync(join(directory, "pending.json"), JSON.stringify({ from, key, state }));
  writeFileSync(join(directory, "documents", key + ".json"), JSON.stringify(state));

  const reopened = new DocumentReviewStore(root);
  reopened.rekeyAll([{ before: old, after: next }]);
  expect(reopened.draft(key)).toEqual(state.draft);
  expect(reopened.draft(from)).toBeUndefined();
  expect(reopened.begin(old).id).not.toBe(draft.id);
});

test("retries a lost draft reply only when the requested effect is already present", () => {
  const store = new DocumentReviewStore(fixture.project());
  const version = {
    unit: "working",
    target: "demo:ADR-0",
    title: "Decision",
    scope: "demo",
    collection: "",
    location: "/records/demo:ADR-0",
    contents: "A paragraph.",
    seen: 100,
  };
  const key = documentReviewKey(version);
  const { id } = store.begin(version);
  const current = () => ({
    id,
    version: readingVersion(version),
    commentsVersion: commentListVersion(store.draft(key)?.comments ?? []),
  });
  const original = current();
  const add = { action: "add", comments: [{ text: "Question", version: reviewHash(version.contents) }] } as const;
  const added = store.update(key, original, add);
  expect(store.update(key, original, add)).toEqual(added);
  const comment = store.draft(key)?.comments[0]?.id;
  if (!comment) throw new Error("Expected a permanent comment identity");
  const beforeEdit = current();
  const edit = { action: "edit", comment, text: "Revised" } as const;
  const edited = store.update(key, beforeEdit, edit);
  expect(store.update(key, beforeEdit, edit)).toEqual(edited);
  expect(() => store.update(key, beforeEdit, { ...edit, text: "Different" })).toThrow(DraftConflict);
  expect(store.draft(key)?.comments.map((entry) => entry.text)).toEqual(["Revised"]);
  const beforeRemove = current();
  const remove = { action: "remove", comment } as const;
  store.update(key, beforeRemove, remove);
  expect(store.update(key, beforeRemove, remove)).toEqual({ draftComments: [] });
  const beforeClear = current();
  store.update(key, beforeClear, { action: "clear" });
  store.update(key, beforeClear, { action: "clear" });
  const replacement = store.begin(version);
  expect(() => store.update(key, beforeClear, { action: "clear" })).toThrow("draft changed");
  expect(store.draft(key)).toEqual(replacement);
});

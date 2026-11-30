import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import {
  DocumentReviewStore,
  changeComments,
  commentListVersion,
  documentReviewKey,
  documentReviewStatePath,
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

test("migrates prior reviews and recovers a partially published submission", () => {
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
  const legacy = documentReviewStatePath(root, true);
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
  restored.close(id);
  expect(restored.open().map((item) => item.id)).toEqual([draft.id]);
  expect(restored.getMany([id, draft.id]).map((item) => item.id)).toEqual([id, draft.id]);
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
  const directory = documentReviewStatePath(root).slice(0, -5);
  const state = { draft: { ...draft, version: next } };
  writeFileSync(join(directory, "pending.json"), JSON.stringify({ from, key, state }));
  writeFileSync(join(directory, "documents", key + ".json"), JSON.stringify(state));

  const reopened = new DocumentReviewStore(root);
  reopened.rekeyAll([{ before: old, after: next }]);
  expect(reopened.draft(key)).toEqual(state.draft);
  expect(reopened.draft(from)).toBeUndefined();
  expect(reopened.begin(old).id).not.toBe(draft.id);
});

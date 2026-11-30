import { test, expect } from "vitest";
import { pendingDeliveries, deliveryQueue, isDecision } from "../../../src/server/review/task-review-groups.ts";

test("a working confirmation defers only the most recent matching delivery, even when history restores the same bytes", () => {
  const path = "workbench/decisions/ADR-00.md";
  const file = (before: string, after: string) => ({
    path,
    before,
    after,
    approved: false,
    charter: false,
    digest: before + after,
  });
  const working = { ...file("A", "Final"), approved: true };
  const unit = (revision: string, change: ReturnType<typeof file>) => ({
    revision,
    changes: [change],
    taskPaths: [],
    subject: "Edit",
  });
  const illustration = { ...file("old", "new"), path: "workbench/decisions/ADR-00/drawing.svg" };
  const prior = unit("first", file("Z", "A"));
  const repeated = unit("restored", file("B", "A"));
  repeated.changes.push(illustration);
  const history = { commits: [prior, unit("second", file("A", "B")), repeated], problems: [] };
  const queue = pendingDeliveries(history, [working]);
  expect(queue.map((unit) => unit.paths)).toEqual([[path], [path], [illustration.path]]);
  expect(queue[2]?.documents.size).toBe(0);
  expect(repeated.changes[0]?.approved).toBe(false);
  expect(pendingDeliveries(history, [{ ...working, approved: false }])[2]?.paths).toEqual([path, illustration.path]);
  expect(pendingDeliveries(history, [{ ...working, after: "000000:missing" }])[2]?.paths).toContain(path);
  expect(
    pendingDeliveries(history, [working], (changes) => ({
      changes: changes.map((change) => ({ ...change, approved: change.path === illustration.path })),
    }))[2]?.paths,
  ).toEqual([]);
});

test("a task delivers the primary decision once while a separate illustration and earlier delivery remain", () => {
  const path = "areas/decisions/site/workbench/decisions/ADR-00.md";
  expect(isDecision(path)).toBe(true);
  expect(isDecision(path.replace(".md", "/drawing.md"))).toBe(false);
  const unit = (revision: string) => ({ revision, documents: new Map([[path, revision]]) });

  const history = [unit("first"), unit("second")];
  const owner = (reference: string) => ({ reference });
  const owners = new Map([
    ["first", owner("app:TSK-1")],
    ["second", owner("app:TSK-2")],
  ]);
  const queue = deliveryQueue(history, owners, new Set(["app:TSK-2"]), new Set([path]));
  expect(queue.standalone.map((item) => item.revision)).toEqual(["first"]);
  expect(queue.pairs.get(path)).toEqual([
    { commit: "second", after: "second", task: "app:TSK-2" },
    { commit: "first", after: "first" },
  ]);
  expect(deliveryQueue(history, owners, new Set(), new Set()).pairs.size).toBe(0);
});

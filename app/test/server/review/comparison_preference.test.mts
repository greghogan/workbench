import { test, expect } from "vitest";
import { compareFileLines } from "../../../src/server/review/file-comparison.ts";
import { comparisonPreference, splitComparison } from "../../../src/server/review/comparison-preference.ts";
import { withProjectPaths } from "../../../src/server/routes/project-paths.ts";
const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => prefix + String(i) + "\n").join("");
test("Auto uses a single replacement meeting the threshold on each side", () => {
  const split = (a: string, b: string, limit = 6) =>
    withProjectPaths("", () => splitComparison(() => compareFileLines(a, b)), comparisonPreference(undefined, limit));
  const old = lines("old", 6),
    next = lines("new", 6);
  expect(split(old, next)).toBe(true);
  expect(split(old, next, 7)).toBe(false);
  expect(split(next, "")).toBe(false);
  expect(split("", old)).toBe(false);
  expect(split(old, lines("new", 5))).toBe(false);
  expect(split(old + "same\n" + old, next + "same\n" + next, 7)).toBe(false);
  expect(split(old, lines("new", 5), 5)).toBe(true);
});
test("session choices bypass the comparison and invalid cookies use Auto", () => {
  for (const mode of ["split", "unified"]) {
    const choice = comparisonPreference("a=b; workbench-layout=" + mode, 6);
    expect(
      withProjectPaths(
        "",
        () =>
          splitComparison(() => {
            throw new Error("unexpected second diff");
          }),
        choice,
      ),
    ).toBe(mode === "split");
  }
  expect(comparisonPreference("workbench-layout=splitter", 6).mode).toBe("auto");
});
